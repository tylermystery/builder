// The publisher API behind "Quotes & questions from email" on the store dashboard. Everything
// found is private to the store's publishers. An approved quote also appears on the site (client-quotes.mjs).
import manual from './manual-payments.js';
import { isRecordId } from './plan-packages.mjs';
import { isShortened } from './email-insights-text.mjs';
import { localOnly } from './shared-email-payments.mjs';
import { localInsights } from './shared-email-insights.mjs';
import { withoutClient } from '../../../utils/quoteIdentity.mjs';

const { fail, PaymentRequestError } = manual;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_YEARS = 20;
const UNDO_DAYS = 7;
const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });

const scanColumns = `id, mailbox_id, search_from, search_to, status, conversations_read, reached_at, last_error, lease_until, updated_at,
    status = 'running' AND (lease_until IS NULL OR lease_until < now()) AND updated_at < now() - interval '30 seconds' AS stalled`;

export function createEmailInsightsHandler({ authenticate, pool: getPool, load, loadItems, google, run, shared = localOnly, insights = localInsights, earlier = null }) {
    async function latestScans(store, pool) {
        const { rows } = await pool.query(`SELECT ${scanColumns} FROM email_insight_scans WHERE store_id = $1 ORDER BY created_at DESC LIMIT 10`, [store.id]);
        return rows;
    }

    async function overview(store, pool) {
        // A rejected quote can be brought back for a week; then the client's words and details are erased.
        await insights.change(pool, store.id, client => client.query(`UPDATE email_insights SET original_text = NULL, text = NULL, client_name = NULL, client_company = NULL, client_email = NULL, credit = NULL, public_label = NULL
            WHERE store_id = $1 AND kind = 'quote' AND status = 'rejected' AND text IS NOT NULL AND resolved_at < now() - interval '${UNDO_DAYS} days'`, [store.id]));
        const [mailboxes, scans, found, items] = await Promise.all([
            pool.query("SELECT id, email, status, find_payments FROM payment_mailboxes WHERE store_id = $1 AND status <> 'disconnected' ORDER BY created_at", [store.id]),
            latestScans(store, pool),
            pool.query(`SELECT id, mailbox_id, kind, thread_id, item_id, original_text, text, answer, needs_check, client_name, client_company, client_email, said_at, times_asked, sources, status, permission, credit, public_label
                FROM email_insights WHERE store_id = $1 AND kind <> 'question' AND text IS NOT NULL ORDER BY kind, times_asked DESC, said_at DESC NULLS LAST, id`, [store.id]),
            loadItems(store.id),
        ]);
        return {
            configured: google.isConfigured(), callbackUrl: google.isConfigured() ? undefined : google.redirectUri,
            mailboxes: mailboxes.rows, scans, items, insights: found.rows,
        };
    }

    const startRun = async (scanId, pool) => {
        try {
            await run(scanId);
        } catch (error) {
            console.error('[email-insights] A search could not be started.', { name: error?.name });
            await pool.query("UPDATE email_insight_scans SET last_error = 'The search could not be started.', lease_until = now() + interval '2 minutes' WHERE id = $1 AND status = 'running'", [scanId]);
        }
    };

    async function scan(data, store, actorId, pool) {
        if (!uuid.test(data.mailboxId || '')) fail(400, 'Choose a mailbox.');
        const { rows: [mailbox] } = await pool.query("SELECT id FROM payment_mailboxes WHERE id = $1 AND store_id = $2 AND status = 'active'", [data.mailboxId, store.id]);
        if (!mailbox) fail(404, 'Connect that mailbox again first.');
        const from = readDay(data.from);
        const to = new Date(Math.min(readDay(data.to).getTime() + 86400000, Date.now())); // through the end of that day
        if (from >= to) fail(400, 'The first date must be before the last date.');
        const { rows: [created] } = await pool.query(`INSERT INTO email_insight_scans (store_id, mailbox_id, search_from, search_to, started_by) VALUES ($1, $2, $3, $4, $5)
            ON CONFLICT DO NOTHING RETURNING id`, [store.id, mailbox.id, from.toISOString(), to.toISOString(), actorId]);
        if (!created) fail(409, 'A search is already running.');
        await insights.sync(pool, store.id);
        await startRun(created.id, pool);
    }

    async function changeScan(data, store, pool) {
        if (!uuid.test(data.scanId || '')) fail(400, 'Choose a search.');
        const stop = data.action === 'stop';
        const { rows: [found] } = await pool.query(`UPDATE email_insight_scans SET status = $3, failures = 0, last_error = NULL, updated_at = now(),
            lease_until = CASE WHEN last_error IS NULL THEN lease_until END WHERE id = $1 AND store_id = $2 AND status IN ('running', 'paused')
            AND NOT EXISTS (SELECT 1 FROM email_insight_scans other WHERE other.store_id = $2 AND other.id <> $1 AND other.status = 'running') RETURNING id`, [data.scanId, store.id, stop ? 'paused' : 'running']);
        if (!found) fail(409, 'That search already finished, or another one is running.');
        await insights.sync(pool, store.id);
        if (!stop) await startRun(found.id, pool);
    }

    async function disconnect(data, store, pool) {
        const { rows: [mailbox] } = uuid.test(data.mailboxId || '') ? await pool.query("SELECT * FROM payment_mailboxes WHERE id = $1 AND store_id = $2 AND status <> 'disconnected'", [data.mailboxId, store.id]) : { rows: [] };
        if (!mailbox) fail(404, 'That mailbox is no longer connected.');
        if (mailbox.find_payments) fail(409, 'This mailbox also finds payments. Disconnect it under Payments from Email.');
        await google.revoke(mailbox, pool);
        await shared.change(pool, store.id, client => client.query("UPDATE payment_mailboxes SET status = 'disconnected', encrypted_refresh_token = NULL, token_iv = NULL, token_tag = NULL, updated_at = now() WHERE id = $1", [mailbox.id]));
        await pool.query("UPDATE email_insight_scans SET status = 'paused', updated_at = now() WHERE mailbox_id = $1 AND status = 'running'", [mailbox.id]);
        await insights.sync(pool, store.id);
    }

    const text = (value, max, message) => {
        const clean = typeof value === 'string' ? value.trim() : '';
        if (clean.length > max || (message && !clean)) fail(400, message || 'That text is too long.');
        return clean;
    };

    /** Save a decision or an edit. Only the fields that were sent change. */
    async function update(data, store, actorId, pool) {
        if (!uuid.test(data.insightId || '')) fail(400, 'Choose a quote or question.');
        const { rows: [row] } = await pool.query("SELECT * FROM email_insights WHERE id = $1 AND store_id = $2 AND kind <> 'question'", [data.insightId, store.id]);
        if (!row || row.text === null) fail(404, 'That suggestion is no longer here.');
        const next = {};
        if ('text' in data) {
            next.text = text(data.text, 600, row.kind === 'quote' ? 'A quote can’t be empty.' : 'Write the question.');
            if (row.kind === 'quote' && !isShortened(next.text, row.original_text)) fail(400, 'A quote can only be shortened, using the client’s own words. Mark a gap with “…”, or replace a name like [our host].');
        }
        if ('answer' in data && row.kind === 'faq') {
            next.answer = text(data.answer, 1500, 'Write an answer.');
            next.needs_check = null;
        }
        if ('itemId' in data) {
            if (data.itemId && !(await loadItems(store.id)).some(item => item.id === data.itemId)) fail(400, 'Choose one of this store’s activities.');
            next.item_id = data.itemId || null;
        }
        if ('status' in data) {
            if (!['suggested', 'approved', 'rejected'].includes(data.status)) fail(400, 'Choose what to do with this suggestion.');
            Object.assign(next, { status: data.status, resolved_by: actorId, resolved_at: new Date().toISOString() });
        }
        if (row.kind === 'quote') {
            if ('permission' in data) {
                if (!['not_asked', 'asked', 'granted', 'declined'].includes(data.permission)) fail(400, 'Choose the client’s answer.');
                next.permission = data.permission;
            }
            if ('credit' in data) next.credit = text(data.credit, 120) || null;
            if ('label' in data) {
                next.public_label = text(data.label, 120) || null;
                if (next.public_label && withoutClient(next.public_label, row) !== next.public_label) fail(400, 'That names the client. Describe them generally, or record their permission to name them.');
            }
            // Agreement covers the words the client saw, so different words need asking again.
            if (next.text && next.text !== row.text && ['asked', 'granted'].includes(row.permission)) next.permission = 'not_asked';
            if ((next.permission ?? row.permission) === 'granted' && !(next.credit === undefined ? row.credit : next.credit)) fail(400, 'Add how the client wants to be named.');
        }
        const keys = Object.keys(next);
        if (!keys.length) fail(400, 'Nothing to save.');
        await pool.query(`UPDATE email_insights SET ${keys.map((key, index) => `${key} = $${index + 2}`).join(', ')} WHERE id = $1`, [row.id, ...keys.map(key => next[key])]);
    }

    return async request => {
        try {
            if (!['GET', 'POST'].includes(request.method)) return json(405, { error: 'Method not allowed.' });
            const actor = authenticate(request);
            if (!actor) fail(401, 'Sign in as a store publisher to see quotes and questions from email.');
            const data = request.method === 'GET' ? Object.fromEntries(new URL(request.url).searchParams) : await request.json().catch(() => null);
            if (!isRecordId(data?.storeId)) fail(400, 'Choose a store.');
            const store = await load(`Stores/${data.storeId}`);
            if (!store?.fields?.PublishPermission?.includes?.(actor.id)) fail(403, 'Only this store’s publishers can see quotes and questions from email.');
            const pool = getPool();
            // Mailboxes are shared with Payments from Email, and may have changed in another release.
            if ((request.method === 'GET' && !data.progress) || ['scan', 'disconnect'].includes(data.action)) await shared.sync(pool, store.id);
            if (request.method === 'GET' && !data.progress && earlier) {
                await insights.recover(pool, store.id, () => earlier(request, store.id))
                    .catch(error => console.error('[email-insights] Quotes from an earlier release could not be added.', { name: error?.name }));
            }
            if (['scan', 'stop', 'resume', 'disconnect'].includes(data.action)) await insights.sync(pool, store.id);
            if (request.method === 'GET') return json(200, data.progress ? { scans: await latestScans(store, pool) } : await overview(store, pool));
            if (data.action === 'connect') {
                if (!google.isConfigured()) fail(503, 'Gmail isn’t set up for this site yet.');
                return google.start({ storeId: store.id, actorId: actor.id, from: new Date().toISOString(), timeZone: 'America/Los_Angeles' });
            }
            if (data.action === 'scan') await scan(data, store, actor.id, pool);
            else if (['stop', 'resume'].includes(data.action)) await changeScan(data, store, pool);
            else if (data.action === 'disconnect') await disconnect(data, store, pool);
            else if (data.action === 'update') await insights.change(pool, store.id, client => update(data, store, actor.id, client));
            else fail(400, 'Choose an action.');
            return json(200, { ok: true });
        } catch (error) {
            if (error instanceof PaymentRequestError) return json(error.status, { error: error.message });
            console.error('[email-insights] Request failed.', { name: error?.name, code: typeof error?.code === 'string' ? error.code : null });
            return json(503, { error: 'Quotes and questions from email are temporarily unavailable. Try again shortly.' });
        }
    };
}

function readDay(value) {
    const date = new Date(`${value}T00:00:00Z`);
    if (!/^20\d\d-\d\d-\d\d$/.test(value || '') || !Number.isFinite(date.getTime()) || date > new Date()) fail(400, 'Choose dates in the past.');
    if (Date.now() - date.getTime() > MAX_YEARS * 366 * 86400000) fail(400, `Choose a start date within the last ${MAX_YEARS} years.`);
    return date;
}
