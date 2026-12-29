import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createSharedPackageLinks } from '../netlify/functions/utils/shared-package-links.mjs';

const plan = number => `rec${String(number).padStart(14, '0')}`;
const parent = plan(1);

function blobs() {
    const keys = new Set();
    return { keys, set: async key => { keys.add(key); }, list: async ({ prefix = '' } = {}) => ({ blobs: [...keys].filter(key => key.startsWith(prefix)).map(key => ({ key })) }) };
}

/** One release's own database, with its links in step with the shared record. */
function release(store) {
    let rows = [];
    const pool = { query: async (sql, args = []) => {
        if (sql.startsWith('DELETE')) rows = rows.filter(row => !args[0].includes(row.id));
        else if (sql.startsWith('UPDATE')) Object.assign(rows.find(row => row.parent_plan_id === args[0] && row.child_plan_id === args[1]), { status: args[2], counts: args[3], status_at: new Date(args[4]) });
        else if (sql.startsWith('INSERT')) args[0].forEach((id, index) => {
            rows = rows.filter(row => row.parent_plan_id !== args[1][index] || row.child_plan_id !== args[2][index]);
            rows.push({ id, parent_plan_id: args[1][index], child_plan_id: args[2][index], created_at: new Date(args[3][index]) });
        });
        else if (sql.includes('WHERE')) return { rows: rows.filter(row => row.parent_plan_id === args[0] && row.id === args[1]) };
        return { rows: [...rows] };
    } };
    const shared = createSharedPackageLinks(() => store);
    return {
        sync: () => shared.sync(pool),
        link: (child, at) => rows.push({ id: randomUUID(), parent_plan_id: parent, child_plan_id: child, created_at: new Date(at) }),
        unlink: async child => {
            const { id } = rows.find(row => row.child_plan_id === child);
            await shared.remove(pool, parent, id);
            rows = rows.filter(row => row.id !== id);
        },
        setStatus: (child, status, counts, at) => Object.assign(rows.find(row => row.child_plan_id === child), { status, counts, status_at: new Date(at) }),
        statuses: () => rows.map(row => [row.status || 'confirmed', row.counts ?? true]),
        children: () => rows.map(row => row.child_plan_id).sort(),
        ids: () => rows.map(row => row.id)
    };
}

test('several plans linked in one release are all linked in the next, with the same ids', async () => {
    const store = blobs();
    const [first, next] = [release(store), release(store)];
    [2, 3, 4].forEach(number => first.link(plan(number), 1000));
    await first.sync();
    await next.sync();
    assert.deepEqual(next.children(), [2, 3, 4].map(plan));
    assert.deepEqual(next.ids().sort(), first.ids().sort());
});

test('an unlinked plan stays unlinked everywhere until it is linked again', async () => {
    const store = blobs();
    const [first, next] = [release(store), release(store)];
    first.link(plan(2), 1000);
    first.link(plan(3), 1000);
    await first.sync();
    await next.sync();
    await next.unlink(plan(2));
    await first.sync();
    await next.sync();
    assert.deepEqual(first.children(), [plan(3)]);
    assert.deepEqual(next.children(), [plan(3)]);
    first.link(plan(2), 2000);
    await first.sync();
    await next.sync();
    assert.deepEqual(next.children(), [plan(2), plan(3)]);
});

test('links already made separately in two releases are combined once', async () => {
    const store = blobs();
    const [first, next] = [release(store), release(store)];
    first.link(plan(2), 1000);
    next.link(plan(2), 1500);
    next.link(plan(3), 1500);
    for (const each of [first, next, first]) await each.sync();
    assert.deepEqual(first.children(), [plan(2), plan(3)]);
    assert.deepEqual(first.ids().sort(), next.ids().sort());
    await first.unlink(plan(2));
    await next.sync();
    assert.deepEqual(next.children(), [plan(3)]);
});

test('without the shared record a release keeps its own links, and unlinking fails instead of coming undone', async () => {
    const down = async () => { throw new Error('offline'); };
    const only = release({ list: down, set: down });
    only.link(plan(2), 1000);
    await only.sync();
    assert.deepEqual(only.children(), [plan(2)]);
    await assert.rejects(only.unlink(plan(2)));
    assert.deepEqual(only.children(), [plan(2)]);
});

test('the latest status of a linked plan reaches every release, and starts over when it is linked again', async () => {
    const store = blobs();
    const [first, next] = [release(store), release(store)];
    first.link(plan(2), 1000);
    await first.sync();
    await next.sync();
    first.setStatus(plan(2), 'idea', false, 2000);
    await first.sync();
    await next.sync();
    assert.deepEqual(next.statuses(), [['idea', false]]);
    next.setStatus(plan(2), 'archived', false, 3000);
    await next.sync();
    await first.sync();
    assert.deepEqual(first.statuses(), [['archived', false]]);
    await first.unlink(plan(2));
    first.link(plan(2), 4000);
    await first.sync();
    await first.sync();
    assert.deepEqual(first.statuses(), [['confirmed', true]]);
});
