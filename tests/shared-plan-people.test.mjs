import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSharedRows, toIso, toMs } from '../netlify/functions/utils/shared-rows.mjs';
import { planPeopleKinds } from '../netlify/functions/utils/shared-plan-people.mjs';
import { createInviteRecovery, invitationsFrom, RECOVER_BEFORE } from '../netlify/functions/utils/recover-invites.mjs';
import { sharedRecords } from '../netlify/functions/utils/shared-record.mjs';
import { memoryBlobs } from './helpers/memory-blobs.mjs';

const plan = 'recPlan1111111111', host = 'recHost1111111111', ann = 'recAnn11111111111', bob = 'recBob11111111111';
const day = n => `2026-12-${String(n).padStart(2, '0')}T10:00:00.000Z`;

/** One release's database: a table with rows of { id, at, value }. */
function release(records, extra = {}) {
    const rows = new Map();
    const kind = {
        select: 'SELECT', id: row => row.id, entry: ({ at, value }) => ({ at, value }), at: entry => toMs(entry.at),
        join: (a, b) => (toMs(b.at) > toMs(a.at) ? b : a),
        save: (key, id, entry) => ['save', [id, entry]], drop: (key, id) => ['drop', [id]]
    };
    const pool = { async query(sql, [id, entry]) {
        if (sql === 'save') rows.set(id, { id, ...entry });
        else if (sql === 'drop') rows.delete(id);
        else return { rows: [{ people: rows.size ? [...rows.values()] : null }] };
        return { rows: [] };
    } };
    const shared = createSharedRows({ kinds: { people: kind }, records, ...extra });
    return { rows, pool, add: (id, at, value = id) => rows.set(id, { id, at, value }), ids: () => [...rows.keys()].sort(),
        sync: () => shared.sync(plan, pool, { fresh: true }), quickSync: () => shared.sync(plan, pool), remove: (...ids) => shared.remove(plan, 'people', ids, pool), shared };
}

test('people added in one release are there in the next, whose database starts empty', async () => {
    const records = sharedRecords('people', memoryBlobs());
    const first = release(records);
    first.add(ann, day(1));
    assert.equal(await first.sync(), true);
    const next = release(records);
    await next.sync();
    assert.deepEqual(next.ids(), [ann]);
    next.add(bob, day(2));
    await next.sync();
    await first.sync();
    assert.deepEqual(first.ids(), [ann, bob]);
});

test('someone removed in one release does not come back from another, and can be added again', async () => {
    const records = sharedRecords('people', memoryBlobs());
    const first = release(records), next = release(records);
    first.add(ann, day(1));
    await first.sync();
    await next.sync();
    await next.remove(ann);
    assert.deepEqual(next.ids(), []);
    await first.sync(); // still had its own copy
    assert.deepEqual(first.ids(), []);
    first.add(ann, day(3));
    await first.sync();
    await next.sync();
    assert.deepEqual(next.ids(), [ann]);
});

test('people added at the same moment in different releases are all kept', async () => {
    const records = sharedRecords('people', memoryBlobs());
    const releases = ['A', 'B', 'C', 'D'].map(id => { const one = release(records); one.add(id, day(1)); return one; });
    await Promise.all(releases.map(one => one.sync()));
    for (const one of releases) { await one.sync(); assert.deepEqual(one.ids(), ['A', 'B', 'C', 'D']); }
});

test('without the shared record a release keeps working on its own rows, and a removal is refused instead of undone later', async context => {
    context.mock.method(console, 'error', () => {});
    const down = release(sharedRecords('people', () => { throw new Error('down'); }));
    down.add(ann, day(1));
    assert.equal(await down.sync(), false);
    assert.deepEqual(down.ids(), [ann]);
    await assert.rejects(down.remove(ann));
    assert.deepEqual(down.ids(), [ann]);
});

test('nothing is saved for a plan without people, and repeated checks are done once', async () => {
    const open = memoryBlobs();
    const one = release(sharedRecords('people', open));
    await one.sync();
    assert.equal(open.entries.size, 0);
    let reads = 0;
    const query = one.pool.query;
    one.pool.query = (...args) => { reads += 1; return query(...args); };
    await Promise.all([one.sync(), one.quickSync(), one.quickSync()]);
    assert.equal(reads, 1);
});

test('what a later release keeps in the record is left alone by an earlier one', async () => {
    const records = sharedRecords('people', memoryBlobs());
    await records.change(plan, () => ({ people: {}, later: { kept: true } }));
    const one = release(records);
    one.add(ann, day(1));
    await one.sync();
    assert.deepEqual((await records.read(plan)).later, { kept: true });
});

test('an owner’s choice of guest is kept, and so is who joined when an invitation is sent again', () => {
    const { guests, invites } = planPeopleKinds;
    assert.deepEqual(guests.join({ addedAt: day(2), lockedAt: day(4) }, { addedAt: day(1), lockedAt: null }), { addedAt: day(1), lockedAt: day(4) });
    assert.equal(guests.at({ addedAt: day(1), lockedAt: day(4) }), toMs(day(4)));
    const joined = { id: 'a', role: 'viewer', sentAt: day(1), joinedId: ann, joinedName: 'Ann' };
    const again = { id: 'a', role: 'editor', sentAt: day(2), joinedId: null, joinedName: null };
    for (const [a, b] of [[joined, again], [again, joined]]) assert.deepEqual(invites.join(a, b), { ...again, joinedId: ann, joinedName: 'Ann' });
    assert.equal(toIso(null), null);
});

const token = (email, extra = {}) => ({ sessionId: plan, email, role: 'editor', invitedBy: host, createdAt: day(5), expiresAt: day(12), ...extra });
const plans = [{ id: plan, fields: { Collaborators: [host, ann, bob], 'Items with Variations': JSON.stringify({ planActivity: { createdBy: host } }) } }];
const users = [{ id: ann, fields: { Name: 'Ann', Email: 'Ann@example.test' } }, { id: bob, fields: { Name: 'Bob', Email: 'bob@example.test' } }];

test('lost invitations are rebuilt from their links: latest first, joined people recognised, viewers guests again', () => {
    const { [plan]: found } = invitationsFrom([
        token('ann@example.test '), token('bob@example.test', { role: 'editor', createdAt: day(1) }), token('bob@example.test', { role: 'viewer', createdAt: day(6) }),
        token('new@example.test'), token('fake@example.test', { invitedBy: 'recStranger111111' })
    ], plans, users);
    assert.deepEqual(Object.keys(found.invites).sort(), ['ann@example.test', 'bob@example.test', 'new@example.test']);
    assert.deepEqual([found.invites['ann@example.test'].joinedId, found.invites['new@example.test'].joinedId], [ann, null]);
    assert.equal(found.invites['bob@example.test'].role, 'viewer');
    assert.deepEqual(found.guests, { [bob]: { addedAt: day(6), lockedAt: null } });
    assert.deepEqual(found.inviteOwner, { owner: { userId: host } });
});

test('recovery runs once, ignores links made since, retries after a failure, and never brings back someone removed', async context => {
    context.mock.method(console, 'error', () => {});
    const records = sharedRecords('people', memoryBlobs());
    let asked = 0;
    const deps = { records, plans: async () => plans, users: async () => users,
        tokens: async () => { asked += 1; return [token('new@example.test'), token('late@example.test', { createdAt: RECOVER_BEFORE })]; } };
    const failing = createInviteRecovery({ ...deps, tokens: async () => { throw new Error('down'); } });
    assert.equal(await failing(plan), null);
    const [one, two] = [await createInviteRecovery(deps)(plan), await createInviteRecovery(deps)(plan)];
    assert.deepEqual([one, asked, Object.keys(one.invites)], [two, 1, ['new@example.test']]);

    const recover = async () => ({ people: { [ann]: { at: day(5), value: 'x' } } });
    const first = release(records, { recover });
    await first.sync();
    assert.deepEqual(first.ids(), [ann]);
    await first.remove(ann);
    const next = release(records, { recover });
    await next.sync();
    assert.deepEqual(next.ids(), []);
});
