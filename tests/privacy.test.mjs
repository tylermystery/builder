// What the privacy promise rests on: ideas are private until shared, AI and marketing wait for a yes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { test } from 'node:test';
import jwt from 'jsonwebtoken';
import { getTableName } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { mayGetMarketing } from '../netlify/functions/utils/marketing-permission.mjs';
import { blocksMarketing, refuseWithoutAiPermission } from '../netlify/functions/utils/privacy-choices.mjs';
import { createPrivacyChoicesHandler } from '../netlify/functions/privacy-choices.mjs';

process.env.JWT_SECRET = 'test-secret';
delete process.env.CLOUDINARY_CLOUD_NAME;
const AUTHOR = 'recAuthor00000001', OTHER = 'recOther000000001', STORE = 'recStore000000001';
const token = userId => `Bearer ${jwt.sign({ userId, email: `${userId}@Example.test` }, process.env.JWT_SECRET)}`;
const memory = (data = new Map()) => ({ data, read: async key => data.get(key) ?? null, change: async (key, change) => { data.set(key, await change(data.get(key) ?? null)); return data.get(key); }, remove: async key => { data.delete(key); } });

// --- Ideas ---
const endpoint = new URL('../netlify/functions/public-catalog.ts', import.meta.url);
const dialect = new PgDialect();
const fake = { rows: {}, queries: [], writes: [] };
const key = Symbol.for('test.privacy.db');
const written = (kind, table) => values => { fake.writes.push({ kind, table: getTableName(table), values }); const done = { returning: async () => [{ ...fake.rows[getTableName(table)]?.[0], ...values }], where: () => done }; return done; };
globalThis[key] = {
    select: () => ({ from: table => ({ where: condition => { const name = getTableName(table); fake.queries.push({ name, ...dialect.sqlToQuery(condition) }); return Promise.resolve(fake.rows[name] ?? []); } }) }),
    insert: table => ({ values: written('insert', table) }), update: table => ({ set: written('update', table) }), delete: table => ({ where: async () => { fake.writes.push({ kind: 'delete', table: getTableName(table) }); } }),
};
const hooks = registerHooks({ resolve(specifier, context, next) {
    if (context.parentURL === endpoint.href) {
        if (specifier === '../../db/index.js') return { url: 'data:text/javascript,export const db = globalThis[Symbol.for("test.privacy.db")];', shortCircuit: true };
        if (specifier === './utils/shared-catalog.js') return { url: 'data:text/javascript,export const syncSharedStore = async () => {}; export const syncAllSharedStores = async () => {}; export const markSharedRecordRemoved = async () => {}; export const readSharedItemEdits = async () => [];', shortCircuit: true };
        if (specifier === '../../db/schema.js') return next('../../db/schema.ts', context);
    }
    return next(specifier, context);
} });
const { default: catalog } = await import(endpoint.href);
hooks.deregister();
const send = (path, body, user = OTHER, method = 'POST') => catalog(new Request(`https://whatthefun.wtf/api/public-catalog/${path}`, { method, headers: { authorization: token(user), 'content-type': 'application/json' }, body: JSON.stringify(body) }));
const start = (row, publisher) => context => {
    Object.assign(fake, { queries: [], writes: [], rows: { public_items: row ? [row] : [] } });
    Object.assign(process.env, { AIRTABLE_PAT: 'x', BASE_ID: 'y' });
    context.mock.method(globalThis, 'fetch', async () => Response.json({ fields: { PublishPermission: publisher ? [publisher] : [] } }));
};
const idea = (catalogStatus, store = STORE) => ({ id: 7, storeId: store, authorId: AUTHOR, catalogItemId: null, catalogStatus, name: 'Secret picnic', description: '', data: null });

test('to everyone but its author, a private idea is not there', async context => {
    start(idea('private', 'recStorePrivate01'), OTHER)(context); // OTHER even publishes for this store
    for (const [path, body] of [['reactions', { publicItemId: 7, emoji: '🔥' }], ['comments', { publicItemId: 7, body: 'Hi' }], ['variations', { publicItemId: 7, name: 'x' }],
        ['suggest', { publicItemId: 7 }], ['publish', { publicItemId: 7 }], ['unshare', { publicItemId: 7 }], ['item-review', { publicItemId: 7, decision: 'recommend' }], ['current-variation', { publicItemId: 7 }],
        ['item-image', { publicItemId: 7, imageUrl: 'https://res.cloudinary.com/x/image/upload/ai_generated_1.png' }]]) {
        const response = await send(path, body);
        assert.equal(response.status, 404, path);
        assert.doesNotMatch(await response.text(), /picnic/, path);
    }
    const byOrigin = await send('publish', { storeId: 'recStorePrivate01', originSessionId: 's', originItemId: 'manual-add-1', name: 'x' });
    assert.equal(byOrigin.status, 403, 'nor can a publisher add it to the catalog from the plan');
    assert.deepEqual(fake.writes, []);
});

test('a store’s publishers are not shown private ideas either', async context => {
    start(null, OTHER)(context);
    await catalog(new Request(`https://whatthefun.wtf/api/public-catalog?storeId=recStoreReading01`, { headers: { authorization: token(OTHER) } }));
    const { sql, params } = fake.queries.find(({ name }) => name === 'public_items');
    assert.match(sql, /"catalog_status" <> \$\d+\) or \("public_items"."author_id" = /);
    assert.ok(params.includes('private') && params.includes(OTHER));
});

test('its author shares it, and takes it back until a store has it in its catalog', async context => {
    start(idea('private'))(context);
    assert.equal((await send('suggest', { publicItemId: 7 }, AUTHOR)).status, 200);
    assert.equal(fake.writes.at(-1).values.catalogStatus, 'pending', 'the store sees it first');
    fake.rows.public_items = [idea('recommended')];
    assert.equal((await send('unshare', { publicItemId: 7 }, OTHER)).status, 403);
    assert.equal((await send('unshare', { publicItemId: 7 }, AUTHOR)).status, 200);
    assert.equal(fake.writes.at(-1).values.catalogStatus, 'private');
    fake.rows.public_items = [idea('published')];
    assert.equal((await send('unshare', { publicItemId: 7 }, AUTHOR)).status, 409);
});

test('someone else’s idea from a plan can’t be shared, and pages opened before this change share nothing', async context => {
    start(null)(context);
    const sent = { storeId: STORE, name: 'Picnic', data: { addedById: AUTHOR } };
    assert.equal((await send('suggest', sent, OTHER)).status, 403);
    assert.deepEqual(fake.writes, []);
    assert.equal((await send('suggest', sent, AUTHOR)).status, 201);
    assert.equal((await send('items', sent, AUTHOR)).status, 201);
    assert.equal(fake.writes.at(-1).values.catalogStatus, 'private');
});

test('adding to a plan sends nothing to the store, and nothing can publish old plans', () => {
    for (const file of ['events.js', 'components/presentation/searchModal.js', 'components/publicCatalog.js', 'api.js'])
        assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /publishItemToPublicLayer|createPublicItem/, file);
    assert.equal(fs.existsSync('netlify/functions/backfill-public-items.ts'), false);
});

// --- AI ---
test('AI needs a yes, and a no saved with the account counts on every device', async () => {
    const records = memory();
    const ask = (headers = {}) => refuseWithoutAiPermission(new Request('https://site.test/api/ai/x', { headers }), records);
    assert.equal((await ask())?.status, 428);
    assert.equal(await ask({ 'x-ai-permission': 'yes' }), null);
    const me = { 'x-ai-permission': 'yes', authorization: token(AUTHOR) };
    assert.equal(await ask(me), null);
    await createPrivacyChoicesHandler({ records })(new Request('https://site.test/api/privacy-choices', { method: 'PUT', headers: { authorization: token(AUTHOR) }, body: '{"ai":"no"}' }));
    assert.equal((await ask(me)).status, 428);
});

test('every AI request from the pages goes through the question', () => {
    for (const file of ['api.js', 'events.js', 'crm.js', 'components/modal.js', 'components/refinementHandler.js', 'components/presentation/planFocus.js', 'components/presentation/mergeSystem.js', 'components/presentation/searchModal.js'])
        assert.doesNotMatch(fs.readFileSync(file, 'utf8').replace(/fetchWithClientRetry\('\/api\/ai\/[a-z-]+'[\s\S]*?\}, 1, aiFetch\)/g, ''), /(?<!ai)[fF]etch\w*\(['"`]\/api\/(ai\/|generate-ai-image)/, file);
});

test('what people typed never goes to Google’s free plan or into the logs', async context => {
    const require = createRequire(import.meta.url);
    const before = { ...process.env };
    context.after(() => { for (const name of ['GEMINI_API_KEY', 'OPENAI_API_KEY']) if (before[name] === undefined) delete process.env[name]; else process.env[name] = before[name]; });
    Object.assign(process.env, { GEMINI_API_KEY: 'gemini-key-123', OPENAI_API_KEY: 'openai-key-123' });
    const logs = [], sent = [];
    for (const name of ['log', 'warn', 'error']) context.mock.method(console, name, (...args) => logs.push(JSON.stringify(args)));
    context.mock.method(globalThis, 'fetch', async (url, init) => {
        const body = String(init?.body);
        sent.push({ url: String(url), body });
        if (/pro-preview/.test(url)) return Response.json({ error: { message: 'generate_content_free_tier_requests' } }, { status: 429 });
        if (/openai/.test(url)) return Response.json({ choices: [{ message: { content: '{"ok":true}' } }] });
        return Response.json({ candidates: [{ content: { parts: [{ text: 'from gemini' }] } }] });
    });
    delete require.cache[require.resolve('../netlify/functions/utils/ai-provider.js')];
    const ai = require('../netlify/functions/utils/ai-provider.js');
    const answer = await ai.generateText('SECRET birthday', { caller: 'test' });
    assert.equal(answer.provider, 'openai');
    assert.deepEqual(sent.filter(({ url, body }) => /google/.test(url) && /SECRET/.test(body)), []);
    assert.equal((await ai.generateText('Our public kayaks', { caller: 'test', publicContent: true })).provider, 'gemini');
    assert.doesNotMatch(logs.join('\n'), /SECRET|key-123/);
});

// --- Marketing ---
test('marketing needs a yes to that shop, and one switch blocks it all', async () => {
    const contact = marketingPermission => ({ relationshipState: 'substantiated_relationship', marketingPermission });
    assert.equal(mayGetMarketing(contact('explicit_opt_in')), true);
    for (const permission of ['unconfirmed_relationship', 'transactional_only', 'opted_out']) assert.equal(mayGetMarketing(contact(permission)), false, permission);
    assert.equal(mayGetMarketing({ ...contact('explicit_opt_in'), relationshipState: 'candidate' }), false);

    const records = memory();
    const handler = createPrivacyChoicesHandler({ records });
    const call = (method, body, user = AUTHOR) => handler(new Request('https://site.test/api/privacy-choices', { method, headers: user ? { authorization: token(user) } : {}, ...(body && { body: JSON.stringify(body) }) }));
    assert.equal((await call('GET', null, null)).status, 401);
    assert.deepEqual(await (await call('GET')).json(), { ai: null, marketing: null });
    assert.equal((await call('PUT', { ai: 'maybe' })).status, 400);
    assert.equal((await call('PUT', {})).status, 400);
    assert.deepEqual(await (await call('PUT', { marketing: 'no' })).json(), { ai: null, marketing: 'no' });
    assert.equal(await blocksMarketing(` ${AUTHOR}@example.TEST `, records), true);
    assert.doesNotMatch([...records.data.keys()].join(), /@/, 'the address itself is not kept');
    await call('PUT', { marketing: 'yes' });
    assert.equal(await blocksMarketing(`${AUTHOR}@example.test`, records), false);
});
