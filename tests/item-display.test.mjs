import test from 'node:test';
import assert from 'node:assert/strict';
import { createItemDisplayHandler, planPriceDisplay } from '../netlify/functions/item-display.mjs';
import { displayStore, itemDisplay, priceSpan, setDisplayChoice, storeDisplay } from '../utils/itemDisplay.mjs';
import { STORE_FIELDS } from '../utils/storeSettingsFields.mjs';

const ITEM = 'recItem1111111111', STORE = 'recStore111111111', OTHER = 'recStore222222222';
const store = (id, catalog) => ({ id, fields: { 'Store Details json': JSON.stringify({ catalog }) } });
const money = amount => '$' + amount;

test('an item follows its store until it has its own choice', () => {
    const stores = [store(STORE, { priceDisplay: 'from', similarOfferings: 'off' }), store(OTHER, {})];
    const record = { id: ITEM, fields: { Stores: [STORE, OTHER] } };
    assert.deepEqual(itemDisplay(record, stores, STORE), { price: 'from', similar: 'off' });
    assert.deepEqual(itemDisplay(record, stores, OTHER), { price: 'range', similar: 'expanded' });
    assert.equal(displayStore(record, stores, 'recElsewhere11111').id, STORE);
    setDisplayChoice(ITEM, { price: '', similar: 'collapsed' });
    assert.deepEqual(itemDisplay(record, stores, STORE), { price: 'from', similar: 'collapsed' });
    setDisplayChoice(ITEM, {});
    assert.deepEqual(itemDisplay(record, stores, STORE), { price: 'from', similar: 'off' });
    for (const odd of [null, { fields: {} }, store(STORE, { priceDisplay: 'constructor' })]) {
        assert.deepEqual(storeDisplay(odd), { price: 'range', similar: 'expanded' });
    }
});

test('every default a store can choose is understood', () => {
    for (const [key, part] of [['catalog.priceDisplay', 'price'], ['catalog.similarOfferings', 'similar']]) {
        const field = STORE_FIELDS.find(entry => entry.key === key);
        for (const choice of field.choices.filter(Boolean)) {
            assert.equal(storeDisplay(store(STORE, { [field.path[1]]: choice }))[part], choice);
        }
    }
});

test('prices read as a range, from the lowest, or as the one price', () => {
    assert.equal(priceSpan({ min: 50, max: 150 }, 'range', money), '$50 – $150');
    assert.equal(priceSpan({ min: 50, max: 150 }, 'from', money), 'From $50');
    assert.equal(priceSpan({ min: 0, max: 20 }, 'range', money), 'Free – $20');
    assert.equal(priceSpan({ min: 50, max: 50 }, 'from', money), '$50');
});

function setup({ user = { userId: 'recMe' }, where = 'live' } = {}) {
    let saved = { recOther: { price: 'from' } };
    const handler = createItemDisplayHandler({
        records: { read: async () => saved, change: async (_, change) => { saved = change(saved); } },
        authenticate: () => user, loadItem: async () => ({ fields: {} }), mayPublish: async id => id === 'recMe', access: () => where
    });
    const call = (method, body) => handler(new Request('https://site.test/api/item-display', { method, ...(body && { body: JSON.stringify(body) }) }));
    return { saved: () => saved, call };
}

test('a publisher’s choice is saved, read back and cleared', async () => {
    const { call, saved } = setup();
    assert.deepEqual(await (await call('POST', { itemId: ITEM, price: 'from', similar: '' })).json(), { display: { price: 'from' } });
    assert.deepEqual(await (await call('GET')).json(), { items: { recOther: { price: 'from' }, [ITEM]: { price: 'from' } } });
    await call('POST', { itemId: ITEM, price: '', similar: '' });
    assert.deepEqual(saved(), { recOther: { price: 'from' } });
});

test('nobody else can change it, nor from a preview', async () => {
    for (const [options, body, status] of [
        [{ user: null }, {}, 401], [{ user: { userId: 'recStranger' } }, {}, 403], [{ where: 'read-only' }, {}, 403],
        [{}, { itemId: 'nope' }, 400], [{}, { price: 'cheap' }, 400]
    ]) {
        const { call, saved } = setup(options);
        assert.equal((await call('POST', { itemId: ITEM, price: 'from', ...body })).status, status);
        assert.deepEqual(saved(), { recOther: { price: 'from' } });
    }
});

test('an invitation’s ticket prices follow the event, then its plan’s store', async () => {
    const plan = { fields: { LinkedItem: [ITEM], Stores: [STORE] } };
    const loadStore = async () => store(STORE, { priceDisplay: 'from' });
    assert.equal(await planPriceDisplay(plan, { records: { read: async () => ({ [ITEM]: { price: 'range' } }) }, loadStore }), 'range');
    assert.equal(await planPriceDisplay(plan, { records: { read: async () => null }, loadStore }), 'from');
    assert.equal(await planPriceDisplay(plan, { records: { read: async () => { throw new Error('down'); } }, loadStore }), 'range');
});
