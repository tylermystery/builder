// Finds payment emails in a connected mailbox. Each run does as much as its time allows and
// remembers its place, so a year of email can be read over several short runs.
import { paymentSearch, readPaymentEmail } from './payment-email-parser.mjs';

const PAGE_SIZE = 50;
const PARALLEL = 10;
const OVERLAP = 3 * 86400000; // re-read a few days each time, in case an email arrived late

const decode = value => Buffer.from(value, 'base64url').toString('utf8');

/** Every readable version of an email's body, plain text first. */
export function messageBodies(part, htmlToText) {
    const found = { plain: [], html: [] };
    const visit = current => {
        if (!current) return;
        if (current.body?.data && !current.filename) {
            if (current.mimeType === 'text/plain') found.plain.push(decode(current.body.data));
            else if (current.mimeType === 'text/html') found.html.push(htmlToText(decode(current.body.data)));
        }
        (current.parts || []).forEach(visit);
    };
    visit(part);
    return [...found.plain, ...found.html];
}

/** Run `work` unless the same job is already running somewhere else. */
export async function withTryLock(pool, key, work) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const { rows } = await client.query('SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked', [key]);
        const result = rows[0]?.locked ? { locked: true, value: await work() } : { locked: false };
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
}

async function savePayment(pool, mailbox, messageId, receivedAt, payment) {
    const { rowCount } = await pool.query(`INSERT INTO email_payments
        (store_id, mailbox_id, message_id, source, method, verified, payer, amount_cents, fee_cents, memo, reference,
         destination, subject, problem, received_on, received_at, status, ignored_reason)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
        ON CONFLICT DO NOTHING`, [mailbox.store_id, mailbox.id, messageId, payment.source, payment.method, payment.verified, payment.payer,
        payment.amountCents, payment.feeCents, payment.memo, payment.reference, payment.destination, payment.subject, payment.problem,
        payment.receivedOn, new Date(receivedAt).toISOString(), payment.ignoredReason ? 'ignored' : 'pending', payment.ignoredReason]);
    return rowCount || 0;
}

/**
 * `gmail` provides accessToken(mailbox), list(token, params) and get(token, id).
 * Returns { done, found }, with done false when there is more to read.
 */
export async function syncMailbox(mailboxId, { pool, gmail, htmlToText, deadline, now = () => Date.now() }) {
    const { locked, value } = await withTryLock(pool, `payment-mailbox:${mailboxId}`, () => scan(mailboxId, { pool, gmail, htmlToText, deadline, now }));
    return locked ? value : { done: false, found: 0, busy: true };
}

async function scan(mailboxId, { pool, gmail, htmlToText, deadline, now }) {
    const { rows: [mailbox] } = await pool.query('SELECT * FROM payment_mailboxes WHERE id = $1', [mailboxId]);
    if (mailbox?.status !== 'active') return { done: true, found: 0 };
    let found = 0;
    try {
        const token = await gmail.accessToken(mailbox);
        const startedAt = mailbox.scan_started_at ? new Date(mailbox.scan_started_at) : new Date(now());
        let pageToken = mailbox.page_token;
        const known = new Set();
        do {
            const params = new URLSearchParams({ q: `${paymentSearch} after:${Math.floor(new Date(mailbox.scan_from).getTime() / 1000)}`, maxResults: String(PAGE_SIZE) });
            if (pageToken) params.set('pageToken', pageToken);
            const page = await gmail.list(token, params);
            const ids = (page.messages || []).map(message => message.id);
            const { rows } = await pool.query('SELECT message_id FROM email_payments WHERE store_id = $1 AND message_id = ANY($2::text[])', [mailbox.store_id, ids]);
            rows.forEach(row => known.add(row.message_id));
            const unread = ids.filter(id => !known.has(id));
            for (let start = 0; start < unread.length; start += PARALLEL) {
                const counts = await Promise.all(unread.slice(start, start + PARALLEL).map(async id => {
                    const message = await gmail.get(token, id).catch(error => {
                        if (error.status === 404) return null; // deleted since the search
                        throw error;
                    });
                    if (!message) return 0;
                    const receivedAt = Number(message.internalDate) || now();
                    const payment = readPaymentEmail({
                        headers: message.payload?.headers || [], texts: messageBodies(message.payload, htmlToText), receivedAt, timeZone: mailbox.time_zone,
                    });
                    return payment ? savePayment(pool, mailbox, id, receivedAt, payment) : 0;
                }));
                found += counts.reduce((total, count) => total + count, 0);
            }
            pageToken = page.nextPageToken || null;
            if (pageToken) {
                await pool.query('UPDATE payment_mailboxes SET page_token = $2, scan_started_at = $3, last_checked_at = now(), last_error = NULL WHERE id = $1',
                    [mailbox.id, pageToken, startedAt.toISOString()]);
            }
        } while (pageToken && now() < deadline);
        if (pageToken) return { done: false, found };
        await pool.query(`UPDATE payment_mailboxes SET page_token = NULL, scan_started_at = NULL, scanned_through = $2, scan_from = $3,
            last_checked_at = now(), last_error = NULL WHERE id = $1`, [mailbox.id, startedAt.toISOString(), new Date(startedAt.getTime() - OVERLAP).toISOString()]);
        return { done: true, found };
    } catch (error) {
        const reconnect = Boolean(error.reconnect) || error.status === 401;
        const message = reconnect ? 'Google needs you to connect this mailbox again.' : 'Gmail could not be read. It will be tried again automatically.';
        // A search position Gmail no longer accepts would fail every time, so start that search over.
        await pool.query(`UPDATE payment_mailboxes SET status = $2, last_error = $3, last_checked_at = now(),
            page_token = CASE WHEN $4 THEN NULL ELSE page_token END WHERE id = $1`, [mailbox.id, reconnect ? 'reconnect' : 'active', message, error.status === 400]);
        console.warn('[email-payments] Mailbox check failed.', { mailboxId: mailbox.id, status: error.status || null, reconnect });
        return { done: true, found, error: message };
    }
}
