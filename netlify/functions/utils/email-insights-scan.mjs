// Searches a mailbox for client quotes and common questions. One background run does as much as
// its time allows; the scan's row keeps the place, so the next run carries on from there.
import { fingerprint, insightSearch, isRealQuote, readConversation } from './email-insights-text.mjs';

const PAGE = 100;
const CHUNK = 20; // conversations fetched and read between saves
const PER_REQUEST = 5; // conversations per AI request
const MAX_QUESTIONS = 300;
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
export async function regroupQuestions(pool, scan, { ai, items, storeName }) {
    const { rows } = await pool.query("SELECT id, thread_id, mailbox_id, item_id, text, answer, needs_check, said_at FROM email_insights WHERE store_id = $1 AND kind = 'question' ORDER BY said_at DESC LIMIT $2", [scan.store_id, MAX_QUESTIONS]);
    if (!rows.length) return;
    const { rows: settled } = await pool.query("SELECT text FROM email_insights WHERE store_id = $1 AND kind = 'faq' AND status <> 'suggested'", [scan.store_id]);
    const position = new Map(items.map((item, index) => [item.id, index]));
    const groups = await ai.combineQuestions(rows.map(row => ({ ...row, activity: position.get(row.item_id) ?? null })), { storeName, items, settled: settled.map(row => row.text) });
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query("DELETE FROM email_insights WHERE store_id = $1 AND kind = 'faq' AND status = 'suggested'", [scan.store_id]);
        for (const group of groups) {
            const from = [...new Set(group.from)].map(index => rows[index]).filter(Boolean);
            if (!from.length || !group.question.trim() || !group.answer.trim()) continue;
            const threads = [...new Map(from.map(row => [row.thread_id, { threadId: row.thread_id, mailboxId: row.mailbox_id }])).values()];
            await client.query(`INSERT INTO email_insights (store_id, kind, fingerprint, item_id, original_text, text, answer, needs_check, said_at, times_asked, sources)
                VALUES ($1, 'faq', $2, $3, $4, $4, $5, $6, $7, $8, $9::jsonb) ON CONFLICT DO NOTHING`,
            [scan.store_id, fingerprint(group.question), items[group.activity]?.id || null, group.question.trim(), group.answer.trim(), group.check, from[0].said_at, threads.length, JSON.stringify(threads.slice(0, 5))]);
        }
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

/** What to tell the publisher when a search stops early. */
function problem(error) {
    if (error.reconnect || (error.source === 'gmail' && error.status === 401)) return 'Google needs you to connect this mailbox again.';
    if (error.source === 'gmail') return 'Gmail could not be read just now. Continue to try again.';
    if (error.source === 'ai') return error.status === 429 ? 'The AI service’s usage limit was reached. Check its billing or wait a while, then continue.' : 'The AI service could not be reached just now. Continue to try again.';
    return 'The search was interrupted. Continue to pick up where it stopped.';
}

const from = (source, work) => work.catch(error => { throw Object.assign(error, { source }); });

/** Returns 'done', 'more' (call again), 'busy', or 'stopped'. */
export async function runScan(scanId, { pool, gmail, ai, loadStore, deadline, now = Date.now }) {
    const { rows: [scan] } = await pool.query(`UPDATE email_insight_scans SET lease_until = ${LEASE}, updated_at = now()
        WHERE id = $1 AND status = 'running' AND (lease_until IS NULL OR lease_until < now()) RETURNING *`, [scanId]);
    if (!scan) return 'busy';
    try {
        const { rows: [mailbox] } = await pool.query("SELECT * FROM payment_mailboxes WHERE id = $1 AND status <> 'disconnected'", [scan.mailbox_id]);
        if (!mailbox?.encrypted_refresh_token) throw Object.assign(new Error('Mailbox disconnected'), { reconnect: true });
        const { storeName, items } = await loadStore(scan.store_id);
        const token = await from('gmail', gmail.accessToken(mailbox));
        let pageToken = scan.page_token;
        do {
            const params = new URLSearchParams({ maxResults: String(PAGE), q: insightSearch(scan.search_from, scan.search_to) });
            if (pageToken) params.set('pageToken', pageToken);
            const page = await from('gmail', gmail.listThreads(token, params));
            const listed = page.threads || [];
            const { rows: seen } = await pool.query('SELECT thread_id, history_id FROM email_insight_threads WHERE mailbox_id = $1 AND thread_id = ANY($2::text[])', [mailbox.id, listed.map(thread => thread.id)]);
            const read = new Map(seen.map(row => [row.thread_id, row.history_id]));
            for (const chunk of chunks(listed.filter(thread => read.get(thread.id) !== String(thread.historyId)), CHUNK)) {
                const threads = await from('gmail', Promise.all(chunk.map(({ id }) => gmail.getThread(token, id).catch(error => {
                    if (error.status === 404) return null; // deleted since the search
                    throw error;
                }))));
                const conversations = threads.filter(Boolean).map(thread => readConversation(thread, mailbox.email)).filter(Boolean);
                await Promise.all(chunks(conversations, PER_REQUEST).map(async batch => {
                    const results = await from('ai', ai.readConversations(batch, { storeName, items }));
                    for (const found of results) if (batch[found.conversation]) await saveFindings(pool, scan, batch[found.conversation], found, items);
                }));
                await pool.query(`INSERT INTO email_insight_threads (mailbox_id, thread_id, history_id) SELECT $1, * FROM unnest($2::text[], $3::text[])
                    ON CONFLICT (mailbox_id, thread_id) DO UPDATE SET history_id = excluded.history_id`, [mailbox.id, chunk.map(({ id }) => id), chunk.map(thread => String(thread.historyId))]);
                const reached = Math.min(...conversations.map(conversation => conversation.messages.at(-1).at).filter(Boolean));
                const { rows: running } = await pool.query(`UPDATE email_insight_scans SET conversations_read = conversations_read + $2, lease_until = ${LEASE}, last_error = NULL, updated_at = now(),
                    reached_at = LEAST(reached_at, $3::timestamptz) WHERE id = $1 AND status = 'running' RETURNING id`, [scan.id, chunk.length, Number.isFinite(reached) ? new Date(reached).toISOString() : null]);
                if (!running.length) return await release(pool, scan.id, 'stopped');
                if (now() >= deadline) return await release(pool, scan.id);
            }
            pageToken = page.nextPageToken || null;
            if (pageToken) await pool.query('UPDATE email_insight_scans SET page_token = $2 WHERE id = $1', [scan.id, pageToken]);
        } while (pageToken);
        await from('ai', regroupQuestions(pool, scan, { ai, items, storeName }));
        await pool.query("UPDATE email_insight_scans SET status = 'done', page_token = NULL, lease_until = NULL, last_error = NULL, updated_at = now() WHERE id = $1 AND status = 'running'", [scan.id]);
        return 'done';
    } catch (error) {
        const reconnect = Boolean(error.reconnect || (error.source === 'gmail' && error.status === 401));
        // A page Gmail no longer accepts would fail every time; conversations already read are skipped on the way back.
        await pool.query(`UPDATE email_insight_scans SET status = 'paused', lease_until = NULL, last_error = $2, page_token = CASE WHEN $3 THEN NULL ELSE page_token END, updated_at = now()
            WHERE id = $1 AND status = 'running'`, [scan.id, problem(error), error.source === 'gmail' && error.status === 400]);
        if (reconnect) await pool.query("UPDATE payment_mailboxes SET status = 'reconnect', last_error = $2 WHERE id = $1 AND status = 'active'", [scan.mailbox_id, problem(error)]);
        // Never the message itself, which could repeat part of an email.
        console.error('[email-insights] The search stopped.', { scanId, source: error.source || null, status: error.status || null, name: error.name, reconnect });
        return 'stopped';
    }
}

async function release(pool, scanId, outcome = 'more') {
    await pool.query('UPDATE email_insight_scans SET lease_until = NULL WHERE id = $1', [scanId]);
    return outcome;
}
