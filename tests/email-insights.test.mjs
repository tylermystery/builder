import { test } from 'node:test';
import assert from 'node:assert/strict';
import { insightSearch, isRealQuote, isShortened, ownWords, readConversation } from '../netlify/functions/utils/email-insights-text.mjs';
import { createEmailInsightsHandler } from '../netlify/functions/utils/email-insights-handler.mjs';
import { createPace, gmailCost } from '../netlify/functions/utils/gmail-pace.mjs';
import { clientQuotes } from '../netlify/functions/utils/client-quotes.mjs';
import { publicQuote, withoutClient } from '../utils/quoteIdentity.mjs';
import { problem, runScan } from '../netlify/functions/utils/email-insights-scan.mjs';
import { nextSearch, permissionEmail } from '../components/emailInsights.js';

const STORE = 'recStore0000000001';
const PUBLISHER = 'recPublisher000001';
const ID = '11111111-1111-4111-8111-111111111111';
const email = (from, text, extra = []) => ({ internalDate: '1700000000000', payload: { mimeType: 'text/plain', headers: [{ name: 'From', value: from }, { name: 'Subject', value: 'Our event' }, ...extra], body: { data: Buffer.from(text).toString('base64url') } } });

test('keeps only what the person wrote', () => {
    assert.equal(ownWords('We had a blast!\n\nOn Tue, Mar 3, 2025 at 9:14 AM Shop <shop@example.com> wrote:\n> How was it?'), 'We had a blast!');
    assert.equal(ownWords('Thanks!\n-- \nPat\n555-1234'), 'Thanks!');
});

test('reads client conversations and skips newsletters, internal mail and unanswered pitches', () => {
    const client = email('Pat Lee <pat@client.example>', 'We had a blast yesterday');
    const shop = email('Shop <hello@shop.example>', 'So glad to hear it');
    const read = (...messages) => readConversation({ id: 't', messages }, 'owner@shop.example');
    assert.deepEqual(read(client, shop).messages.map(({ name, fromStore }) => [name, fromStore]), [['Pat Lee', false], ['Shop', true]]);
    assert.equal(read(client), null);
    assert.equal(read(shop, shop), null);
    assert.equal(read(shop, email('News <news@other.example>', 'Amazing offers', [{ name: 'List-Unsubscribe', value: '<x>' }])), null);
});

test('accepts only the client’s own words as a quote', () => {
    const message = { fromStore: false, text: 'Hi! The team’s still talking about it.\nBest event we have ever done.' };
    assert.ok(isRealQuote("The team's still talking about it. Best event we have ever done.", message));
    assert.ok(!isRealQuote('The team loved it, the best event we have ever done.', message));
    assert.ok(!isRealQuote('Best event we have ever done.', { ...message, fromStore: true }));
    assert.ok(isShortened('The team’s still talking… Best event', message.text));
    assert.ok(!isShortened('Best event … The team', message.text));
    assert.ok(!isShortened('…', message.text));
    assert.ok(isShortened('[Our group] still talking about it', message.text));
});

test('offers five years first, then the five before that', () => {
    const now = new Date('2026-12-29T12:00:00Z');
    assert.deepEqual(nextSearch([], now), { from: '2021-12-29', to: '2026-12-29' });
    assert.deepEqual(nextSearch([{ status: 'done', search_from: '2021-12-29T00:00:00Z' }, { status: 'paused', search_from: '2010-01-01T00:00:00Z' }], now), { from: '2016-12-29', to: '2021-12-29' });
    assert.match(insightSearch('2021-12-29', '2026-12-29'), /^after:1640736000 before:1798502400 -from:me/);
    assert.match(permissionEmail({ client_name: 'Pat Lee', text: 'Loved it' }, 'Shop', 'Fort Battle').body, /^Hi Pat,[^]*Fort Battle[^]*“Loved it”/);
});

function handler({ row, actor = PUBLISHER } = {}) {
    const queries = [];
    const pool = { query: async (sql, args) => {
        queries.push([sql, args]);
        return { rows: sql.startsWith('SELECT * FROM email_insights') && row ? [row] : sql.startsWith('INSERT INTO email_insight_scans') || sql.includes('FROM payment_mailboxes WHERE id') ? [{ id: ID }] : [] };
    } };
    const started = [];
    const handle = createEmailInsightsHandler({
        authenticate: () => actor && { id: actor }, pool: () => pool, load: async () => ({ id: STORE, fields: { PublishPermission: [PUBLISHER] } }),
        loadItems: async () => [{ id: 'recItem00000000001', name: 'Fort Battle' }], google: { isConfigured: () => true }, run: async id => { started.push(id); },
    });
    const post = async body => {
        const response = await handle(new Request('https://example.test/api/email-insights', { method: 'POST', body: JSON.stringify({ storeId: STORE, ...body }) }));
        return [response.status, await response.json()];
    };
    return { post, queries, started };
}

test('only the store’s publishers can use it', async () => {
    assert.equal((await handler({ actor: null }).post({ action: 'scan' }))[0], 401);
    const other = handler({ actor: 'recSomeoneElse0001' });
    assert.equal((await other.post({ action: 'scan' }))[0], 403);
    assert.equal(other.queries.length, 0);
});

test('starts a search for valid past dates only', async () => {
    const { post, started } = handler();
    assert.equal((await post({ action: 'scan', mailboxId: ID, from: '2021-12-29', to: '2020-01-01' }))[0], 400);
    assert.equal((await post({ action: 'scan', mailboxId: ID, from: '2999-01-01', to: '2999-02-01' }))[0], 400);
    assert.deepEqual(started, []);
    assert.equal((await post({ action: 'scan', mailboxId: ID, from: '2021-12-29', to: '2024-01-01' }))[0], 200);
    assert.deepEqual(started, [ID]);
});

test('a quote can be shortened but not rewritten, and new words need permission again', async () => {
    const row = { id: ID, kind: 'quote', text: 'The team is still talking about it.', original_text: 'The team is still talking about it.', permission: 'granted', credit: 'Pat L.' };
    const { post, queries } = handler({ row });
    assert.equal((await post({ action: 'update', insightId: ID, text: 'The team loved every minute.' }))[0], 400);
    assert.ok(!queries.some(([sql]) => sql.startsWith('UPDATE')));
    assert.equal((await post({ action: 'update', insightId: ID, text: 'still talking about it' }))[0], 200);
    const [sql, args] = queries.at(-1);
    assert.match(sql, /SET text = \$2, permission = \$3 WHERE/);
    assert.deepEqual(args, [ID, 'still talking about it', 'not_asked']);
    const fresh = handler({ row: { ...row, permission: 'asked', credit: null } });
    assert.equal((await fresh.post({ action: 'update', insightId: ID, permission: 'granted', credit: '' }))[0], 400);
    assert.equal((await fresh.post({ action: 'update', insightId: ID, permission: 'granted', credit: 'Pat L.' }))[0], 200);
});

test('a search saves real quotes, drops invented ones, and stops cleanly when Google ends access', async context => {
    const saved = [];
    const statuses = [];
    const pool = { query: async (sql, args) => {
        if (sql.startsWith('INSERT INTO email_insights')) saved.push(args);
        if (/SET status = '(\w+)'/.test(sql)) statuses.push(RegExp.$1);
        if (sql.includes('failures = $5')) statuses.push(args[3] > 0 ? 'waiting' : 'paused');
        if (sql.includes('RETURNING *')) return { rows: [{ id: ID, failures: 0, store_id: STORE, mailbox_id: ID, search_from: '2021-01-01', search_to: '2026-01-01' }] };
        if (sql.includes('FROM payment_mailboxes')) return { rows: [{ id: ID, email: 'hello@shop.example', encrypted_refresh_token: 'x' }] };
        return { rows: sql.includes('RETURNING id') ? [{ id: ID }] : [] };
    } };
    const thread = { id: 't1', historyId: '5', messages: [email('Pat <pat@client.example>', 'Our whole team had a blast at the fort battle.'), email('hello@shop.example', 'Thank you!')] };
    const options = {
        pool, deadline: Infinity, loadStore: async () => ({ storeName: 'Shop', items: [{ id: 'recItem00000000001', name: 'Fort Battle' }] }),
        gmail: { accessToken: async () => 't', listThreads: async () => ({ threads: [{ id: 't1', historyId: '5' }] }), getThread: async () => thread },
        ai: { readConversations: async () => [{ conversation: 0, questions: [], quotes: [
            { message: 0, text: 'Our whole team had a blast at the fort battle.', activity: 0, name: null, company: null },
            { message: 0, text: 'The best team event we have ever been to!', activity: 0, name: null, company: null },
        ] }] },
    };
    assert.equal(await runScan(ID, options), 'done');
    assert.equal(saved.length, 1);
    assert.equal(saved[0][4], 'recItem00000000001');

    context.mock.method(console, 'error', () => {});
    options.gmail.listThreads = async () => { throw Object.assign(new Error('Gmail request failed'), { status: 401 }); };
    assert.equal(await runScan(ID, options), 'stopped');
    assert.deepEqual(statuses.slice(-2), ['paused', 'reconnect']);

    options.gmail.listThreads = async () => { throw Object.assign(new Error('Gmail request failed'), { status: 403, reason: 'rateLimitExceeded' }); };
    assert.equal(await runScan(ID, options), 'waiting');
    assert.equal(statuses.at(-1), 'waiting');
});

test('a conversation the AI can’t read is skipped instead of stopping the search', async context => {
    context.mock.method(console, 'warn', () => {});
    const saved = [];
    const pool = { query: async (sql, args) => {
        if (sql.startsWith('INSERT INTO email_insights')) saved.push(args[4]);
        if (sql.includes('RETURNING *')) return { rows: [{ id: ID, failures: 0, store_id: STORE, mailbox_id: ID, search_from: '2021-01-01', search_to: '2026-01-01' }] };
        if (sql.includes('FROM payment_mailboxes')) return { rows: [{ id: ID, email: 'hello@shop.example', encrypted_refresh_token: 'x' }] };
        return { rows: sql.includes('RETURNING id') ? [{ id: ID }] : [] };
    } };
    const words = { a: 'Our whole team had a blast at the event.', b: 'BROKEN words that the service refuses.' };
    const outcome = await runScan(ID, {
        pool, deadline: Infinity, loadStore: async () => ({ storeName: 'Shop', items: [] }),
        gmail: { accessToken: async () => 't', listThreads: async () => ({ threads: [{ id: 'a', historyId: '1' }, { id: 'b', historyId: '1' }] }), getThread: async (token, id) => ({ id, messages: [email('Pat <pat@client.example>', words[id]), email('hello@shop.example', 'Thanks')] }) },
        ai: { readConversations: async batch => {
            if (batch.some(({ id }) => id === 'b')) throw Object.assign(new Error('Bad request'), { status: 400 });
            return batch.map((row, conversation) => ({ conversation, questions: [], quotes: [{ message: 0, text: words[row.id], activity: null, name: null, company: null }] }));
        } },
    });
    assert.equal(outcome, 'done');
    assert.equal(saved.length, 1);
});

test('a search waits out passing problems and stops only for ones the publisher must fix', () => {
    const wait = (error, failures = 1) => problem(error, failures).wait;
    assert.equal(wait({ source: 'gmail', status: 403, reason: 'rateLimitExceeded' }), 2);
    assert.equal(wait({ source: 'gmail', status: 503 }, 9), 30);
    assert.equal(wait({ source: 'gmail', status: 503 }, 10), 0);
    assert.equal(wait({ source: 'gmail', status: 403, reason: 'accessNotConfigured' }), 0);
    assert.equal(wait({ source: 'ai', status: 429, code: 'rate_limit_exceeded' }), 2);
    const credit = problem({ source: 'ai', status: 429, code: 'out_of_credit' }, 40);
    assert.equal(credit.wait, 30);
    assert.match(credit.message, /out of credit/);
});

test('reading Gmail never spends more than its allowance in any minute, and waits out a refusal', async () => {
    let clock = 1e6;
    const spent = [];
    const paced = createPace({ now: () => clock, sleep: async ms => { clock += ms; } });
    for (let index = 0; index < 200; index++) await paced(gmailCost.thread, async () => {
        spent.push(clock);
        clock += index % 20 ? 200 : 9000; // the AI step between groups
    });
    const busiest = Math.max(...spent.map(start => spent.filter(at => at >= start && at < start + 60000).length * gmailCost.thread));
    assert.ok(busiest <= 6000, String(busiest));
    assert.ok(200 / ((clock - 1e6) / 60000) > 30, 'still reads at least 30 a minute');
    let refusals = 3;
    assert.equal(await paced(10, async () => { if (refusals-- > 0) throw Object.assign(new Error('x'), { status: 403, reason: 'userRateLimitExceeded' }); return 'read'; }), 'read');
    await assert.rejects(paced(10, async () => { throw Object.assign(new Error('x'), { status: 403, reason: 'accessNotConfigured' }); }));
});

test('an unnamed quote never shows the client’s name or company', () => {
    const row = { text: 'Dana here! Everyone at Acme Robotics loved it, and Acme will be back. Great events!', client_name: 'Dana Ruiz', client_company: 'Acme Robotics', client_email: 'dana@acme.example', permission: 'asked', credit: 'Dana Ruiz, Acme' };
    assert.deepEqual(publicQuote(row), { text: '[name] here! Everyone at [our company] loved it, and [our company] will be back. Great events!', credit: 'Company client' });
    assert.equal(publicQuote({ ...row, public_label: 'HR lead, tech company' }).credit, 'HR lead, tech company');
    assert.deepEqual(publicQuote({ ...row, permission: 'granted' }), { text: row.text, credit: 'Dana Ruiz, Acme' });
    assert.equal(withoutClient('Great events all round', { client_email: 'x@events.example' }), 'Great events all round');
    assert.equal(publicQuote({ text: 'We will be back', client_name: 'Will', client_email: 'will@gmail.com' }).credit, 'Past client');
});

test('the public list gives visitors only the words and a description', async () => {
    let asked;
    const pool = { query: async (sql, args) => { if (/kind = 'faq'/.test(sql)) { assert.match(sql, /status = 'approved'/); return { rows: [{ item_id: 'recItem00000000001', text: 'Indoors?', answer: 'Yes.' }] }; } asked = [sql, args]; return { rows: [{ item_id: null, text: 'Pat says it was the best day.', permission: 'not_asked', client_name: 'Pat Lee', client_email: 'pat@gmail.com' }] }; } };
    const get = query => clientQuotes(new Request(`https://example.test/api/client-quotes?${query}`), pool, undefined, async () => null);
    assert.equal((await get('itemId=recItem00000000001')).status, 400);
    assert.equal(asked, undefined);
    assert.deepEqual(await (await get(`itemId=recItem00000000001&stores=${STORE}`)).json(), { quotes: [{ text: '[name] says it was the best day.', credit: 'Past client', general: true }], faqs: [{ question: 'Indoors?', answer: 'Yes.', general: false }] });
    assert.match(asked[0], /status = 'approved' AND permission <> 'declined'/);
});

test('a general description can’t name the client', async () => {
    const { post } = handler({ row: { id: ID, kind: 'quote', text: 'Loved it all', original_text: 'Loved it all', permission: 'not_asked', client_name: 'Pat Lee', client_company: 'Acme' } });
    assert.equal((await post({ action: 'update', insightId: ID, label: 'Pat, HR lead' }))[0], 400);
    assert.equal((await post({ action: 'update', insightId: ID, label: 'HR lead, tech company' }))[0], 200);
});
