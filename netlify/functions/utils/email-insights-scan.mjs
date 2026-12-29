// Searches a mailbox for client quotes and common questions. One background run does as much as
// its time allows; the scan's row keeps the place, so the next run carries on from there.
import { fingerprint, insightSearch, isRealQuote, readConversation } from './email-insights-text.mjs';
import { localOnly } from './shared-email-payments.mjs';
import { localInsights } from './shared-email-insights.mjs';

const PAGE = 100;
const CHUNK = 20; // conversations fetched and read between saves
const PER_REQUEST = 5; // conversations per AI request
const MAX_QUESTIONS = 300;
const MAX_FAILURES = 10;
const LEASE = "now() + interval '7 minutes'";

const chunks = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, index) => list.slice(index * size, (index + 1) * size));

async function saveFindings(pool, scan, conversation, found, items) {
    for (const quote of found.quotes) {
        const message = conversation.messages[quote.message];
        if (!isRealQuote(quote.text, message)) continue;
        const text = quote.text.replace(/\s+/g, ' ').trim();
        await pool.query(`INSERT INTO email_insights (store_id, mailbox_id, kind, fingerprint, thread_id, item_id, original_text, text, client_name, client_company, client_email, said_at)
            VALUES ($1, $2, 'quote', $3, $4, $5, $6, $6, $7, $8, $9, $10) ON CONFLICT DO NOTHING`,
        [scan.store_id, scan.mailbox_id, fingerprint(message.email, text), conversation.id, items[quote.activity]?.id || null, text, quote.name || message.name || null, quote.company, message.email, new Date(message.at).toISOString()]);
    }
    for (const row of found.questions) {
        if (!row.question.trim() || !row.answer.trim()) continue;
        await pool.query(`INSERT INTO email_insights (store_id, mailbox_id, kind, fingerprint, thread_id, item_id, text, answer, needs_check, said_at)
            VALUES ($1, $2, 'question', $3, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING`,
        [scan.store_id, scan.mailbox_id, fingerprint(conversation.id, row.question), conversation.id, items[row.activity]?.id || null, row.question.trim(), row.answer.trim(), row.outdated, new Date(conversation.messages.at(-1).at).toISOString()]);
    }
}

/** Replace the FAQ suggestions nobody has decided on yet with a fresh grouping of every question found. */
export async function regroupQuestions(pool, scan, { ai, items, storeName, insights = localInsights }) {
    const { rows } = await pool.query("SELECT id, thread_id, mailbox_id, item_id, text, answer, needs_check, said_at FROM email_insights WHERE store_id = $1 AND kind = 'question' ORDER BY said_at DESC LIMIT $2", [scan.store_id, MAX_QUESTIONS]);
    if (!rows.length) return;
    const { rows: settled } = await pool.query("SELECT text FROM email_insights WHERE store_id = $1 AND kind = 'faq' AND status <> 'suggested'", [scan.store_id]);
    const position = new Map(items.map((item, index) => [item.id, index]));
    const groups = await ai.combineQuestions(rows.map(row => ({ ...row, activity: position.get(row.item_id) ?? null })), { storeName, items, settled: settled.map(row => row.text) });
    await insights.change(pool, scan.store_id, async client => {
        await client.query("DELETE FROM email_insights WHERE store_id = $1 AND kind = 'faq' AND status = 'suggested'", [scan.store_id]);
        for (const group of groups) {
            const from = [...new Set(group.from)].map(index => rows[index]).filter(Boolean);
            if (!from.length || !group.question.trim() || !group.answer.trim()) continue;
            const threads = [...new Map(from.map(row => [row.thread_id, { threadId: row.thread_id, mailboxId: row.mailbox_id }])).values()];
            await client.query(`INSERT INTO email_insights (store_id, kind, fingerprint, item_id, original_text, text, answer, needs_check, said_at, times_asked, sources)
                VALUES ($1, 'faq', $2, $3, $4, $4, $5, $6, $7, $8, $9::jsonb) ON CONFLICT DO NOTHING`,
            [scan.store_id, fingerprint(group.question), items[group.activity]?.id || null, group.question.trim(), group.answer.trim(), group.check, from[0].said_at, threads.length, JSON.stringify(threads.slice(0, 5))]);
        }
    });
}

/** What to tell the publisher, and how many minutes to wait before trying again (0 when only they can fix it). */
export function problem(error, failures) {
    if (error.reconnect || (error.source === 'gmail' && error.status === 401)) return { wait: 0, reconnect: true, message: 'Google needs you to connect this mailbox again.' };
    if (error.source === 'gmail' && /accessNotConfigured|SERVICE_DISABLED|insufficientPermissions/i.test(error.reason || '')) return { wait: 0, message: 'Google isn’t letting this site read Gmail. Check that the Gmail API is on, then connect the mailbox again.' };
    if (error.source === 'ai' && error.code === 'free_tier') return { wait: 30, message: 'Billing is off for this site’s Google AI key. On the free plan Google may use what it is sent, so client emails wait until billing is on. Turn it on at aistudio.google.com, under API keys.' };
    if (error.source === 'ai' && error.code === 'out_of_credit') return { wait: 30, message: 'The site’s Google AI account is out of credit. Add credit at aistudio.google.com, under Billing.' };
    if (error.source === 'ai' && [401, 403].includes(error.status)) return { wait: 0, message: 'Google didn’t accept this site’s AI key.' };
    const wait = failures < MAX_FAILURES ? Math.min(2 ** failures, 30) : 0;
    const what = error.source === 'gmail' ? (/ratelimit/i.test(error.reason || '') || error.status === 429 ? 'Gmail is limiting how fast it can be read' : 'Gmail couldn’t be read just now') : error.source === 'ai' ? 'The AI service is busy or unavailable' : 'The search was interrupted';
    return { wait, message: wait ? `${what}.` : `${what}, and trying again several times didn’t help. Continue to try again.` };
}

/** Findings for each conversation. One the AI can't read is left out, so it can't hold up the whole search. */
async function readBatch(ai, batch, store) {
    try {
        return (await from('ai', ai.readConversations(batch, store))).filter(found => batch[found.conversation]).map(found => ({ found, conversation: batch[found.conversation] }));
    } catch (error) {
        if (!(error instanceof SyntaxError) && error.status !== 400) throw error;
        if (batch.length === 1) {
            console.warn('[email-insights] A conversation could not be read by the AI and was skipped.', { status: error.status || null, name: error.name });
            return [];
        }
        return (await Promise.all(batch.map(conversation => readBatch(ai, [conversation], store)))).flat();
    }
}

const from = (source, work) => work.catch(error => { throw Object.assign(error, { source }); });

/** Returns 'done', 'more' (call again), 'busy', 'waiting' (the schedule tries again), or 'stopped'. */
export async function runScan(scanId, { pool, gmail, ai, loadStore, deadline, now = Date.now, shared = localOnly, insights = localInsights }) {
    const { rows: [scan] } = await pool.query(`UPDATE email_insight_scans SET lease_until = ${LEASE}, last_error = NULL, updated_at = now()
        WHERE id = $1 AND status = 'running' AND (lease_until IS NULL OR lease_until < now()) RETURNING *`, [scanId]);
    if (!scan) return 'busy';
    let usedToken = null;
    const finish = async outcome => {
        await share(pool, scan.store_id, insights);
        return outcome;
    };
    try {
        const { rows: [mailbox] } = await pool.query("SELECT * FROM payment_mailboxes WHERE id = $1 AND status <> 'disconnected'", [scan.mailbox_id]);
        if (!mailbox?.encrypted_refresh_token) throw Object.assign(new Error('Mailbox disconnected'), { reconnect: true });
        usedToken = mailbox.encrypted_refresh_token;
        const { storeName, items } = await loadStore(scan.store_id);
        const token = await from('gmail', gmail.accessToken(mailbox));
        await insights.syncRead(pool, scan.store_id);
        let pageToken = scan.page_token;
        do {
            const params = new URLSearchParams({ maxResults: String(PAGE), q: insightSearch(scan.search_from, scan.search_to) });
            if (pageToken) params.set('pageToken', pageToken);
            const page = await from('gmail', gmail.listThreads(token, params));
            const listed = page.threads || [];
            const { rows: seen } = await pool.query('SELECT thread_id, history_id FROM email_insight_threads WHERE mailbox_id = $1 AND thread_id = ANY($2::text[])', [mailbox.id, listed.map(thread => thread.id)]);
            const read = new Map(seen.map(row => [row.thread_id, row.history_id]));
            for (const chunk of chunks(listed.filter(thread => read.get(thread.id) !== String(thread.historyId)), CHUNK)) {
                // One at a time: Gmail limits how many can be opened a minute, so asking for several gains nothing.
                const threads = [];
                for (const { id } of chunk) threads.push(await from('gmail', gmail.getThread(token, id).catch(error => {
                    if (error.status === 404) return null; // deleted since the search
                    throw error;
                })));
                await pool.query(`UPDATE email_insight_scans SET lease_until = ${LEASE} WHERE id = $1`, [scan.id]);
                const conversations = threads.filter(Boolean).map(thread => readConversation(thread, mailbox.email)).filter(Boolean);
                await Promise.all(chunks(conversations, PER_REQUEST).map(async batch => {
                    for (const { found, conversation } of await readBatch(ai, batch, { storeName, items })) await saveFindings(pool, scan, conversation, found, items);
                }));
                await pool.query(`INSERT INTO email_insight_threads (mailbox_id, thread_id, history_id) SELECT $1, * FROM unnest($2::text[], $3::text[])
                    ON CONFLICT (mailbox_id, thread_id) DO UPDATE SET history_id = excluded.history_id`, [mailbox.id, chunk.map(({ id }) => id), chunk.map(thread => String(thread.historyId))]);
                const reached = Math.min(...conversations.map(conversation => conversation.messages.at(-1).at).filter(Boolean));
                const { rows: running } = await pool.query(`UPDATE email_insight_scans SET conversations_read = conversations_read + $2, lease_until = ${LEASE}, last_error = NULL, failures = 0, updated_at = now(),
                    reached_at = LEAST(reached_at, $3::timestamptz) WHERE id = $1 AND status = 'running' RETURNING id`, [scan.id, chunk.length, Number.isFinite(reached) ? new Date(reached).toISOString() : null]);
                scan.failures = 0;
                await share(pool, scan.store_id, insights, { read: false });
                if (!running.length) return await finish(await release(pool, scan.id, 'stopped'));
                if (now() >= deadline) return await finish(await release(pool, scan.id));
            }
            pageToken = page.nextPageToken || null;
            if (pageToken) await pool.query('UPDATE email_insight_scans SET page_token = $2, updated_at = now() WHERE id = $1', [scan.id, pageToken]);
        } while (pageToken);
        await from('ai', regroupQuestions(pool, scan, { ai, items, storeName, insights }));
        await pool.query("UPDATE email_insight_scans SET status = 'done', page_token = NULL, lease_until = NULL, last_error = NULL, updated_at = now() WHERE id = $1 AND status = 'running'", [scan.id]);
        return await finish('done');
    } catch (error) {
        const failures = scan.failures + 1;
        const { wait, message, reconnect = false } = problem(error, failures);
        // A page Gmail no longer accepts would fail every time; conversations already read are skipped on the way back.
        await pool.query(`UPDATE email_insight_scans SET status = CASE WHEN $4::int > 0 THEN 'running' ELSE 'paused' END, lease_until = CASE WHEN $4::int > 0 THEN now() + $4::int * interval '1 minute' END,
            failures = $5, last_error = $2, page_token = CASE WHEN $3 THEN NULL ELSE page_token END, updated_at = now() WHERE id = $1 AND status = 'running'`,
        [scan.id, message, error.source === 'gmail' && error.status === 400, wait, failures]);
        if (reconnect) {
            await shared.change(pool, scan.store_id, client => client.query("UPDATE payment_mailboxes SET status = 'reconnect', last_error = $2 WHERE id = $1 AND status = 'active' AND encrypted_refresh_token IS NOT DISTINCT FROM $3", [scan.mailbox_id, message, usedToken]))
                .catch(failure => console.error('[email-insights] A mailbox problem could not be shared.', { name: failure.name }));
        }
        // Never the message itself, which could repeat part of an email.
        console.error('[email-insights] The search stopped.', { scanId, source: error.source || null, status: error.status || null, reason: error.reason || error.code || null, name: error.name, failures, wait });
        return await finish(wait ? 'waiting' : 'stopped');
    }
}

/** Save the search's place, and what it has read, for every release. The search itself is already saved here. */
async function share(pool, storeId, insights, { read = true } = {}) {
    try {
        if (read) await insights.syncRead(pool, storeId);
        await insights.sync(pool, storeId);
    } catch (error) {
        console.error('[email-insights] The search could not be shared with other releases.', { name: error?.name });
    }
}

async function release(pool, scanId, outcome = 'more') {
    await pool.query('UPDATE email_insight_scans SET lease_until = NULL, updated_at = now() WHERE id = $1', [scanId]);
    return outcome;
}
