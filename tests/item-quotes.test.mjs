import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createItemQuotesHandler } from '../netlify/functions/item-quotes.mjs';
import { approvedQuotes, clientQuotes } from '../netlify/functions/utils/client-quotes.mjs';
import { orderQuotes, readQuoteChoice } from '../netlify/functions/utils/quote-choices.mjs';

const STORE = 'recStore111111111', ITEM = 'recItem1111111111';
const row = (id, extra = {}) => ({ id, item_id: ITEM, text: `Words ${id}`, permission: 'not_asked', client_name: 'Pat Lee', client_email: 'pat@gmail.com', ...extra });
const pool = { query: async sql => ({ rows: /kind = 'faq'/.test(sql) ? [] : [row('a'), row('b'), row('c'), row('g', { item_id: null })] }) };
const letters = quotes => quotes.map(({ id }) => id).join('');

test('quotes follow the choice, and ones approved later come after', () => {
    const quotes = ['a', 'b', 'c', 'd'].map(id => ({ id }));
    assert.equal(letters(orderQuotes(quotes, { order: ['c', 'gone', 'a'], hidden: ['a'] })), 'cabd');
    assert.deepEqual(orderQuotes(quotes, { order: ['c', 'a'], hidden: ['a'] }).filter(quote => quote.hidden), [{ id: 'a', hidden: true }]);
    assert.equal(letters(orderQuotes(quotes, null)), 'abcd');
});

test('visitors see the leading quote first and never a hidden one, or its id', async () => {
    const ask = async choice => (await (await clientQuotes(new Request(`https://x.test/?itemId=${ITEM}&stores=${STORE}`), pool, undefined, async () => choice)).json()).quotes;
    assert.deepEqual((await ask({ order: ['g', 'c', 'a'], hidden: ['a'] })).map(({ text }) => text), ['Words g', 'Words c', 'Words b']);
    assert.deepEqual(Object.keys((await ask(null))[0]), ['text', 'credit', 'general']);
    assert.equal((await ask(null)).length, 4);
});

test('quotes still show when the order can’t be read', async () => {
    assert.equal(await readQuoteChoice(ITEM, () => { throw new Error('down'); }), null);
});

function setup({ stores = [STORE] } = {}) {
    const world = { user: { userId: 'recUser1111111111' }, publisher: true, choice: null };
    const handler = createItemQuotesHandler({
        authenticate: () => world.user, loadItem: async () => ({ fields: { Stores: stores } }), sync: async () => { throw new Error('busy'); },
        loadStore: async () => { if (!world.publisher) throw Object.assign(new Error('no'), { status: 403 }); },
        quotesOf: (...about) => approvedQuotes(pool, ...about), read: async () => world.choice, write: async (_, choice) => { world.choice = choice; },
    });
    const answer = async request => { const response = await handler(request); return { status: response.status, ...await response.json() }; };
    return {
        world,
        get: () => answer(new Request(`https://x.test/api/item-quotes?storeId=${STORE}&itemId=${ITEM}`)),
        post: body => answer(new Request('https://x.test/api/item-quotes', { method: 'POST', body: JSON.stringify({ storeId: STORE, itemId: ITEM, order: ['b', 'a'], hidden: ['a', 'x'], ...body }) })),
    };
}

test('a publisher arranges quotes and sees the hidden ones too', async () => {
    const { world, get, post } = setup();
    assert.equal(letters((await get()).quotes), 'abcg');
    assert.equal((await post()).status, 200);
    assert.deepEqual([world.choice.order, world.choice.hidden], [['b', 'a'], ['a']]);
    const { quotes } = await get();
    assert.equal(letters(quotes), 'bacg');
    assert.equal(quotes[1].hidden, true);
    assert.ok(!JSON.stringify(quotes).includes('Pat'), 'only what visitors may see');
});

test('others can’t read or change the order', async () => {
    const { world, get, post } = setup();
    for (const order of ['a', [1], ['bad id!'], Array(501).fill('a')]) assert.equal((await post({ order })).status, 400);
    assert.equal((await post({ itemId: 'nope' })).status, 400);
    world.publisher = false;
    assert.deepEqual([(await get()).status, (await post()).status], [403, 403]);
    world.user = null;
    assert.deepEqual([(await get()).status, (await post()).status], [401, 401]);
    assert.equal(world.choice, null);
    assert.equal((await setup({ stores: ['recOther111111111'] }).post()).status, 403);
});
