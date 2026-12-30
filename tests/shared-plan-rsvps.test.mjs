import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sharedRecords } from '../netlify/functions/utils/shared-record.mjs';
import { listAnswers, planRsvps } from '../netlify/functions/utils/shared-plan-rsvps.mjs';
import { memoryBlobs } from './helpers/memory-blobs.mjs';

const plan = 'recPlan1111111111';
const database = (settings = [], answers = []) => async () => ({ query: async sql => ({ rows: sql.includes('plan_rsvp_settings') ? settings : answers }) });
const row = (user_id, response, when, party_size = 1) => ({ user_id, name: user_id, response, party_size, created_at: new Date(when), updated_at: new Date(when) });

test('RSVPs turned on in one release are on in the next, with the answers', async () => {
    const records = sharedRecords('rsvps', memoryBlobs());
    const before = planRsvps({ records, getPool: database([{ open: true, updated_by: 'recHost', updated_at: new Date('2026-12-01T10:00:00Z') }], [row('recAnn', 'yes', '2026-12-02T10:00:00Z', 3)]) });
    assert.equal((await before.read(plan)).open, true, 'what the old release saved in its database counts');
    await before.answer(plan, 'recBob', { name: 'Bob', response: 'maybe' });
    // The next release starts with an empty database.
    const after = planRsvps({ records, getPool: database() });
    const record = await after.read(plan);
    assert.equal(record.open, true);
    assert.deepEqual(listAnswers(record).map(({ userId, response, partySize }) => [userId, response, partySize]), [['recAnn', 'yes', 3], ['recBob', 'maybe', 1]]);
});

test('an old copy of the database never undoes something newer', async () => {
    const records = sharedRecords('rsvps', memoryBlobs());
    const old = database([{ open: true, updated_at: new Date('2026-12-01T10:00:00Z') }], [row('recAnn', 'yes', '2026-12-02T10:00:00Z')]);
    const rsvps = planRsvps({ records, getPool: old });
    await rsvps.setOpen(plan, false, 'recHost');
    await rsvps.answer(plan, 'recAnn', { name: 'Ann', response: null });
    const record = await rsvps.read(plan);
    assert.equal(record.open, false);
    assert.deepEqual(listAnswers(record), []);
});

test('answers given at the same moment are all kept, and a database that is down is no problem', async () => {
    const down = async () => { throw new Error('down'); };
    const rsvps = planRsvps({ records: sharedRecords('rsvps', memoryBlobs()), getPool: down });
    await rsvps.setOpen(plan, true, 'recHost');
    await Promise.all(['recA', 'recB', 'recC', 'recD'].map(id => rsvps.answer(plan, id, { name: id, response: 'yes' })));
    assert.equal(listAnswers(await rsvps.read(plan)).length, 4);
});

test('a record whose version isn’t given when reading is still never saved over blindly', async () => {
    const open = memoryBlobs();
    const store = open();
    let interrupt = true;
    const untagged = { ...store, async getWithMetadata(key) { const found = await store.getWithMetadata(key); return found && { ...found, etag: undefined }; },
        list: async () => ({ blobs: [...open.entries].map(([key, { etag }]) => ({ key, etag })) }) };
    const records = sharedRecords('any', () => untagged);
    await records.change('k', () => ({ n: 1 }));
    await records.change('k', async ({ n }) => {
        if (interrupt) { interrupt = false; await store.setJSON('k', { n: 10 }); }
        return { n: n + 1 };
    });
    assert.deepEqual(await records.read('k'), { n: 11 });
});
