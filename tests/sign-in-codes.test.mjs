// Signing in with emojis or numbers, by email or text. Everything outside is a stand-in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import jwt from 'jsonwebtoken';
import { REACTION_SCORES } from '../config.js';
import { memoryBlobs } from './helpers/memory-blobs.mjs';
import { sharedRecords } from '../netlify/functions/utils/shared-record.mjs';
import { CODE_LENGTH, SHOWN, SIGN_IN_EMOJIS, makeEmojiCode } from '../netlify/functions/utils/sign-in-emojis.mjs';
import { LIMITS, createLimits } from '../netlify/functions/utils/sign-in-limits.mjs';
import { createSignInNumbers, maskPhone, proveNumber, readProof, signInPhone } from '../netlify/functions/utils/sign-in-numbers.mjs';
import { createSignInDetailsHandler } from '../netlify/functions/sign-in-details.mjs';
import signIn from '../netlify/functions/utils/email-sign-in.js';
import start from '../netlify/functions/utils/start-sign-in.js';
import { contactOf, readAccounts, rememberAccount } from '../utils/signInAccounts.js';

process.env.JWT_SECRET = 'test-secret';
process.env.TWILIO_ACCOUNT_SID = 'AC1';
process.env.TWILIO_AUTH_TOKEN = 't';
const PHONE = '+12065550123', DAY = 86400000;
const quiet = context => { for (const method of ['log', 'warn', 'error']) context.mock.method(console, method, () => {}); };
const store = name => sharedRecords(name, memoryBlobs());

function table() {
    const rows = [];
    return { rows, async query(sql, p) {
        const at = (key, value) => rows.filter(row => row[key] === value);
        if (sql.startsWith('INSERT')) { rows.push({ id: rows.length + 1, channel_id: p[0], email: p[1], token_hash: p[2], code_hash: p[3], poll_key_hash: p[4], expires_at: p[5], phone: p[6], code_kind: p[7], code_attempts: 0, confirmed_at: null, delivered_at: null }); return { rows: [] }; }
        if (sql.includes('FROM email_sign_in_requests WHERE channel_id')) return { rows: at('channel_id', p[0]) };
        const [row] = sql.includes('WHERE token_hash') ? at('token_hash', p[0]) : at('id', p[0]);
        if (!row || row.delivered_at) return { rows: [] };
        if (sql.includes('code_attempts + 1')) { if (row.code_attempts >= p[1]) return { rows: [] }; row.code_attempts++; } else if (sql.includes('SET delivered_at')) row.delivered_at = row.confirmed_at = new Date(); else row.confirmed_at = new Date();
        return { rows: [row] };
    } };
}
/** Twilio, with a campaign for sign-in codes or without. */
function twilio({ campaign = null, sendFails = false } = {}) {
    const texts = [], codes = [];
    return { texts, codes, async call(url, form) {
        const { host, pathname } = new URL(url), ok = data => ({ ok: true, status: 200, data });
        if (host === 'messaging.twilio.com') return ok(pathname.endsWith('Usa2p') ? { compliance: campaign ? [campaign] : [] } : pathname.endsWith('PhoneNumbers') ? { phone_numbers: [{ phone_number: '+12065550100' }] } : { services: [{ sid: 'MG1' }] });
        if (pathname.endsWith('/Verifications')) { codes.push(form.To); return ok({ status: 'pending' }); }
        if (pathname.endsWith('/VerificationCheck')) return ok({ status: form.Code === '123456' ? 'approved' : 'pending' });
        if (host === 'verify.twilio.com') return ok(form ? { sid: 'VA1' } : { services: [] });
        if (sendFails) return { ok: false, status: 400, data: { code: 30034 } };
        texts.push(form);
        return ok({ sid: 'SM1' });
    } };
}
const APPROVED = { campaign_status: 'VERIFIED', us_app_to_person_usecase: '2FA', has_embedded_links: true };

function world({ now = () => Date.now(), ...options } = {}) {
    const provider = twilio(options), pool = table(), sent = [];
    const limits = createLimits({ records: store('limits'), now });
    const numbers = createSignInNumbers({ records: store('numbers'), call: provider.call, verify: { send: async phone => { provider.codes.push(phone); return null; }, check: async (phone, code) => (code === '123456' ? null : 'That isn’t the code we sent.') }, now });
    const send = async message => { sent.push(message); };
    const ask = { origin: 'https://site.test', ip: '9.9.9.9', emojis: true };
    return { ...provider, pool, sent, limits, numbers, send,
        email: (email, more) => start.startByEmail({ ...ask, email, ...more }, { pool, limits, send }),
        text: (phone, more) => start.startByText({ ...ask, phone, ...more }, { pool, limits, numbers }),
        enter: ({ channelId, pollKey }, code, ip = '9.9.9.9') => signIn.verifyCode(channelId, pollKey, code, pool, { guessEmojis: ({ address }) => limits.guessEmojis({ address, ip }), checkText: numbers.checkNumbers }) };
}
const codeIn = message => message.subject.match(/^(.+) is your/)[1];
const wrongFor = (asked, code) => { const other = asked.emojis.map(each => each.emoji).filter(emoji => !code.includes(emoji)); return other.slice(0, 3).join(''); };

test('every emoji has a score and its own name, and a code is three of the twenty shown', () => {
    const list = Object.entries(SIGN_IN_EMOJIS);
    assert.equal(new Set(list.map(([, name]) => name)).size, list.length);
    for (const [emoji, name] of list) { assert.ok(Number.isFinite(REACTION_SCORES[emoji]), emoji); assert.ok(name.length <= 12, name); }
    const places = new Set();
    for (let i = 0; i < 300; i++) {
        const { code, picked, emojis } = makeEmojiCode();
        assert.equal(new Set(emojis.map(each => each.emoji)).size, SHOWN);
        assert.equal(picked.length, CODE_LENGTH);
        assert.equal(code, picked.map(each => each.emoji).join(''));
        for (const { emoji } of picked) places.add(emojis.findIndex(each => each.emoji === emoji));
    }
    assert.equal(places.size, SHOWN, 'where the right ones are shown gives nothing away');
});

test('an emailed emoji code signs in, in order only, and the tab is never told it', async context => {
    quiet(context);
    const w = world(), asked = await w.email('Pat@Example.test');
    assert.equal(asked.kind, 'emoji');
    assert.equal(asked.emojis.length, 20);
    const code = codeIn(w.sent[0]);
    assert.ok(!JSON.stringify(asked).includes(code) && !JSON.stringify(w.pool.rows).includes(code));
    const names = asked.emojis.filter(each => code.includes(each.emoji)).map(each => each.name);
    for (const name of names) assert.ok(w.sent[0].text.includes(name) && w.sent[0].html.includes(name), 'named for anyone who can’t tell them apart');
    assert.match(w.sent[0].text, /https:\/\/site\.test\/\.netlify\/functions\/auth-confirm\?token=[a-f0-9]{48}/);
    const split = [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(code)].map(each => each.segment);
    assert.deepEqual(await w.enter(asked, split.reverse().join('')), { status: 'wrong', attemptsLeft: 2 });
    assert.deepEqual(await w.enter(asked, code), { status: 'ok', email: 'pat@example.test' });
    assert.equal((await w.enter(asked, code)).status, 'used');
});

test('pages that can’t show emojis, and people who chose numbers, get six digits', async context => {
    quiet(context);
    const w = world(), asked = await w.email('pat@example.test', { emojis: false });
    assert.equal(asked.kind, 'digits');
    assert.match(codeIn(w.sent[0]), /^\d{6}$/);
    assert.equal((await w.enter(asked, codeIn(w.sent[0]))).status, 'ok');
});

test('three tries for an emoji code, six wrong a month for an address, then numbers; right ones don’t count', async context => {
    quiet(context);
    const time = { now: Date.now() }, w = world({ now: () => time.now });
    for (let i = 0; i < 8; i++) { const asked = await w.email('ok@example.test', { ip: `1.1.1.${i}` }); assert.equal((await w.enter(asked, codeIn(w.sent.at(-1)), `1.1.1.${i}`)).status, 'ok'); }
    const first = await w.email('pat@example.test'), code = codeIn(w.sent.at(-1)), wrong = wrongFor(first, code);
    assert.deepEqual([(await w.enter(first, wrong)).status, (await w.enter(first, wrong)).status, (await w.enter(first, wrong)).status], ['wrong', 'wrong', 'locked']);
    assert.equal((await w.enter(first, code)).status, 'locked', 'even the right one, by then');
    // Asked for before the limit was reached, and guessed at the same moment from elsewhere.
    const open = [await w.email('pat@example.test', { ip: null }), await w.email('pat@example.test', { ip: null })];
    assert.deepEqual(open.map(each => each.kind), ['emoji', 'emoji']);
    const guesses = await Promise.all(open.flatMap(asked => [1, 2, 3].map(n => w.enter(asked, '🚀🚀🚀', `2.2.2.${n}`))));
    assert.ok(guesses.every(each => each.status !== 'ok'));
    assert.ok(w.pool.rows.filter(row => row.email === 'pat@example.test').reduce((sum, row) => sum + row.code_attempts, 0) <= LIMITS.emojiAddress[0][0]);
    const next = await w.email('pat@example.test', { ip: null });
    assert.equal(next.kind, 'digits', 'not locked out: numbers from here');
    assert.equal((await w.enter(next, codeIn(w.sent.at(-1)))).status, 'ok');
    assert.equal((await w.email('sam@example.test', { ip: '3.3.3.3' })).kind, 'emoji', 'others still get emojis');
    time.now += 31 * DAY;
    assert.equal((await w.email('pat@example.test')).kind, 'emoji');
});

test('guessing at many addresses turns emojis off for that connection, then for the site', async context => {
    quiet(context);
    const limits = createLimits({ records: store('limits') });
    for (let i = 0; i < 10; i++) assert.ok(await limits.guessEmojis({ address: `a${i}@x.test`, ip: '5.5.5.5' }));
    assert.equal(await limits.guessEmojis({ address: 'new@x.test', ip: '5.5.5.5' }), null);
    assert.equal(await limits.emojisOk({ address: 'new@x.test', ip: '5.5.5.5' }), false);
    assert.equal(await limits.emojisOk({ address: 'new@x.test', ip: '6.6.6.6' }), true);
    for (let i = 0; i < 30; i++) await limits.guessEmojis({ address: `b${i}@x.test`, ip: `7.7.7.${i}` });
    assert.equal(await limits.emojisOk({ address: 'new@x.test', ip: '6.6.6.6' }), false);
});

test('codes can’t be asked for over and over, and email goes on when the limits are unreachable', async context => {
    quiet(context);
    const w = world();
    for (let i = 0; i < 10; i++) await w.email('pat@example.test', { ip: `1.1.2.${i}` });
    await assert.rejects(w.email('pat@example.test'), { status: 429 });
    for (let i = 0; i < 5; i++) await w.text('2065550123', { ip: `1.1.3.${i}` });
    await assert.rejects(w.text('2065550123', { ip: '1.1.3.9' }), { status: 429 });
    const broken = { mayAsk: async () => { throw new Error('down'); }, emojisOk: async () => { throw new Error('down'); } };
    const pool = table();
    assert.equal((await start.startByEmail({ email: 'pat@example.test', emojis: true, origin: 'https://site.test' }, { pool, limits: broken, send: w.send })).kind, 'digits');
    await assert.rejects(start.startByText({ phone: PHONE, origin: 'https://site.test' }, { pool, limits: broken, numbers: w.numbers }), /down/);
});

test('only US and Canadian mobile numbers that cost what a normal text costs', () => {
    assert.equal(signInPhone('(206) 555-0123'), PHONE);
    for (const bad of ['+44 20 7946 0958', '876-555-0123', '900-555-0123', '123', null]) assert.equal(signInPhone(bad), null);
    assert.equal(maskPhone(PHONE), '(•••)\u00a0•••-0123');
});

test('a text has numbers until a campaign for sign-in codes is approved, then emojis and a link', async context => {
    quiet(context);
    const now = world(), first = await now.text(PHONE);
    assert.deepEqual([first.kind, first.emojis, now.codes, now.texts], ['verify', undefined, [PHONE], []]);
    assert.ok(!JSON.stringify(first).includes(PHONE.slice(2, 8)), 'only the last digits come back');
    assert.deepEqual(await now.enter(first, '000000'), { status: 'wrong', attemptsLeft: 4, problem: 'That isn’t the code we sent.' });
    assert.deepEqual(await now.enter(first, '123456'), { status: 'ok', phone: PHONE });

    for (const [campaign, kind] of [[{ ...APPROVED, age_gated: true }, 'verify'], [{ ...APPROVED, campaign_status: 'IN_PROGRESS' }, 'verify'], [{ ...APPROVED, us_app_to_person_usecase: 'LOW_VOLUME', description: 'Chats about plans' }, 'verify'], [APPROVED, 'emoji']]) {
        assert.equal((await world({ campaign }).text(PHONE)).kind, kind);
    }
    const later = world({ campaign: APPROVED }), asked = await later.text(PHONE);
    assert.deepEqual([asked.linked, later.codes], [true, []]);
    const [, code] = later.texts[0].Body.match(/^(.+) is your WTFun sign-in code \(.+\)\. Or open https:\/\/site\.test\/\S+token=[a-f0-9]{48}$/);
    assert.deepEqual(await later.enter(asked, code), { status: 'ok', phone: PHONE });
    const plain = world({ campaign: { ...APPROVED, has_embedded_links: false } });
    await plain.text(PHONE);
    assert.doesNotMatch(plain.texts[0].Body, /http/);
    const failing = world({ campaign: APPROVED, sendFails: true });
    assert.deepEqual([(await failing.text(PHONE)).kind, failing.codes], ['verify', [PHONE]], 'numbers when it isn’t taken');
    assert.equal((await world({ campaign: APPROVED }).text(PHONE, { emojis: false })).kind, 'verify');
});

/** Accounts, as the handler uses them. */
function accounts(people) {
    return { ...signIn, loadUser: async id => people[id] || null, findUserByEmail: async email => Object.values(people).find(each => each.fields.Email === email) || null,
        saveUserEmail: async (id, email) => { people[id].fields.Email = email; return people[id]; },
        payloadFor: async record => ({ token: jwt.sign({ userId: record.id, name: record.fields.Name, email: record.fields.Email }, 'test-secret') }) };
}
const people = () => ({ recPat00000000001: { id: 'recPat00000000001', fields: { Name: 'Pat', Email: 'pat@example.test' } }, recSam00000000001: { id: 'recSam00000000001', fields: { Name: 'Sam' } } });
const [PAT, SAM] = Object.keys(people());
function details(w, list) {
    const handle = createSignInDetailsHandler({ getUser: request => (request.headers.get('x-user') ? { userId: request.headers.get('x-user') } : null), pool: () => w.pool, users: accounts(list), numbers: w.numbers, limits: w.limits, sendEmail: w.send });
    return async (user, body) => {
        const response = await handle(new Request('https://site.test/api/sign-in-details', { method: body ? 'POST' : 'GET', headers: { host: 'site.test', ...(user && { 'x-user': user }) }, body: body && JSON.stringify(body) }));
        return { status: response.status, ...await response.json() };
    };
}

test('a confirmed number signs in only to the account it was added to, and is asked about again when long unused', async context => {
    quiet(context);
    const time = { now: Date.now() }, w = world({ now: () => time.now }), list = people(), ask = details(w, list), load = async id => list[id] || null;
    assert.equal(await w.numbers.account(PHONE, load), null);
    assert.equal((await ask(null)).status, 401);
    assert.equal((await ask(PAT, { action: 'attach', proof: 'made.up.proof' })).status, 410);
    assert.equal((await ask(PAT, { action: 'attach', proof: jwt.sign({ phone: PHONE }, 'test-secret') })).status, 410, 'a token for something else is no proof');
    assert.equal(readProof(proveNumber(PHONE)), PHONE);
    assert.deepEqual(await ask(PAT, { action: 'attach', proof: proveNumber(PHONE) }), { status: 200, email: 'pat@example.test', phone: maskPhone(PHONE) });
    assert.equal((await w.numbers.account(PHONE, load)).id, PAT);
    time.now += 80 * DAY;
    assert.equal((await w.numbers.account(PHONE, load)).id, PAT, 'used, so the time starts again');
    time.now += 91 * DAY;
    assert.equal(await w.numbers.account(PHONE, load), null, 'the phone company may have given it to someone else');
    assert.equal((await ask(PAT, { action: 'remove-number' })).phone, null);
    assert.equal(await w.numbers.phoneOf(PAT), null);
});

test('an account without an email keeps its number, and can add an email nobody else has', async context => {
    quiet(context);
    const w = world(), list = people(), ask = details(w, list), load = async id => list[id] || null;
    await w.numbers.attach(SAM, PHONE, load);
    assert.equal((await ask(SAM, { action: 'remove-number' })).status, 409);
    assert.equal((await ask(PAT, { action: 'attach', proof: proveNumber(PHONE) })).status, 409, 'nobody takes their only way in');
    assert.equal((await ask(PAT, { action: 'send', email: 'other@example.test' })).status, 409, 'an email isn’t changed here');

    let asked = await ask(SAM, { action: 'send', email: 'pat@example.test', emojis: true });
    assert.equal(asked.status, 200);
    assert.doesNotMatch(w.sent[0].text + w.sent[0].html, /auth-confirm/, 'this code signs nobody in');
    const taken = await ask(SAM, { action: 'confirm', ...asked, code: codeIn(w.sent[0]) });
    assert.deepEqual([taken.status, taken.ended, list[SAM].fields.Email], [409, true, undefined]);

    asked = await ask(SAM, { action: 'send', email: 'sam@example.test', emojis: true });
    assert.equal((await ask(SAM, { action: 'confirm', ...asked, code: '🚀' })).status, 400);
    const done = await ask(SAM, { action: 'confirm', ...asked, code: codeIn(w.sent[1]) });
    assert.deepEqual([done.status, done.email, jwt.verify(done.token, 'test-secret').email], [200, 'sam@example.test', 'sam@example.test']);

    const other = await ask(SAM, { action: 'send', phone: '206-555-0199' });
    assert.equal((await ask(SAM, { action: 'confirm', ...other, code: '123456' })).phone, maskPhone('+12065550199'));
    assert.equal(await w.numbers.account(PHONE, load), null, 'one number each');
});

test('an account with only a number is listed on the device by its last digits', () => {
    const kept = new Map(), storage = { getItem: key => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value) };
    rememberAccount({ id: 'recSam', phone: maskPhone(PHONE), name: 'Sam' }, storage);
    rememberAccount({ id: 'recSam', name: 'Sam S' }, storage);
    assert.deepEqual(readAccounts(storage).map(each => [each.name, contactOf(each)]), [['Sam S', maskPhone(PHONE)]]);
});
