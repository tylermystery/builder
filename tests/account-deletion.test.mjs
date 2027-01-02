import test from 'node:test';
import assert from 'node:assert/strict';
import { createAccountDeletionHandler } from '../netlify/functions/account-deletion.mjs';
import { createDeletions, eraseAccount } from '../netlify/functions/utils/account-deletion.mjs';
import { buildAccountEmails } from '../netlify/functions/utils/account-email.mjs';
import { sharedRecords } from '../netlify/functions/utils/shared-record.mjs';
import { memoryBlobs } from './helpers/memory-blobs.mjs';

const ANA = 'recAnaAnaAnaAnaA1', BOSS = 'recBossBossBossB1';

function setup({ live = true, fields = {} } = {}) {
    const blobs = memoryBlobs(), records = sharedRecords('x', blobs), told = [], erased = [];
    const clock = { now: Date.parse('2027-01-02T12:00:00Z'), broken: false };
    const users = { [ANA]: { Name: 'Ana Ruiz', Email: 'ana@x.test', 'Associated Sessions': ['a', 'b'], ...fields }, [BOSS]: { Name: 'Boss', Email: 'boss@x.test' } };
    const handler = createAccountDeletionHandler({
        desk: (_, isPublisher) => createDeletions({ records, live, isPublisher, readUser: async id => ({ fields: users[id] }), now: () => clock.now,
            erase: async id => { if (clock.broken) throw new Error('down'); erased.push(id); }, tell: async (kind, details) => { told.push([kind, details.email || details.name, details.note]); } }),
        authenticate: request => { const userId = request.headers.get('x-user'); return userId ? { userId, name: users[userId].Name, email: users[userId].Email } : null; },
        isPublisher: async user => user.email === 'boss@x.test'
    });
    const ask = async (user, body, view = '') => {
        const response = await handler(new Request(`https://site.test/api/account-deletion${view && `?view=${view}`}`, { headers: user ? { 'x-user': user } : {}, ...(body && { method: 'POST', body: JSON.stringify(body) }) }));
        return { status: response.status, ...await response.json() };
    };
    return { ask, told, erased, clock };
}

test('asking deletes nothing; it waits for a publisher, and can be taken back', async () => {
    const { ask, told, erased, clock } = setup();
    assert.equal((await ask(null)).status, 401);
    assert.equal((await ask(ANA)).request, null);
    assert.equal((await ask(ANA, { action: 'ask', reason: ' Bye ' })).request.status, 'waiting');
    await ask(ANA, { action: 'ask' });
    const { waiting } = await ask(BOSS, null, 'waiting');
    assert.deepEqual(waiting.map(({ id, email, plans, shop, reason }) => [id, email, plans, shop, reason]), [[ANA, 'ana@x.test', 2, false, 'Bye']]);
    assert.equal((await ask(ANA, { action: 'cancel' })).request, null);
    await ask(ANA, { action: 'ask' });
    assert.equal(told.length, 1, 'asking again and again is one email');
    clock.now += 90000000;
    await ask(ANA, { action: 'cancel' });
    await ask(ANA, { action: 'ask' });
    assert.equal(told.length, 2);
    assert.deepEqual(erased, []);
});

test('only platform publishers see and decide; each request is decided once', async () => {
    const { ask, told, erased, clock } = setup();
    await ask(ANA, { action: 'ask' });
    for (const body of [{ action: 'approve', id: ANA }, { action: 'decline', id: ANA }]) assert.equal((await ask(ANA, body)).status, 403);
    assert.equal((await ask(ANA, null, 'waiting')).status, 403);
    clock.broken = true;
    assert.equal((await ask(BOSS, { action: 'approve', id: ANA })).status, 503);
    assert.equal((await ask(ANA)).request.status, 'waiting', 'it can be tried again');
    clock.broken = false;
    assert.deepEqual((await ask(BOSS, { action: 'approve', id: ANA })).waiting, []);
    assert.deepEqual([erased, told.at(-1)[0], told.at(-1)[1]], [[ANA], 'deleted', 'ana@x.test']);
    assert.equal((await ask(BOSS, { action: 'approve', id: ANA })).status, 409);
});

test('a declined request says why and can be made again', async () => {
    const { ask, told, erased } = setup();
    await ask(ANA, { action: 'ask' });
    await ask(BOSS, { action: 'decline', id: ANA, note: 'Pay first' });
    assert.deepEqual([(await ask(ANA)).request.note, told.at(-1), erased], ['Pay first', ['declined', 'ana@x.test', 'Pay first'], []]);
    assert.equal((await ask(ANA, { action: 'ask' })).request.status, 'waiting');
});

test('not from a preview, and not while someone owns a shop or is a platform publisher', async () => {
    for (const [options, who, status] of [[{ live: false }, ANA, 403], [{ fields: { OwnedStore: ['recS'] } }, ANA, 409], [{}, BOSS, 409]]) {
        const { ask, erased, told } = setup(options);
        await ask(who, { action: 'ask' });
        assert.equal((await ask(BOSS, { action: 'approve', id: who })).status, status);
        assert.deepEqual(erased, []);
        if (options.live === false) assert.deepEqual(told, [], 'previews send no email');
    }
});

test('deleting empties only what the record has, and the name and email go last', async () => {
    const done = [];
    const at = async (path, options) => { if (!options) return { fields: { Name: 'Ana', Email: 'a@x.test', Phone: '1', OwnedStore: [] } }; done.push([options.method, path, options.body && JSON.parse(options.body).fields]); return {}; };
    await eraseAccount(ANA, { at, list: async (table, formula) => { assert.ok(formula.includes(ANA)); return [{ id: 'recKey' }]; }, removeTexts: async () => done.push(['texts']), removeNumber: async () => done.push(['sign-in number']), removePhoto: async () => done.push(['photo']) });
    assert.deepEqual(done, [['photo'], ['texts'], ['sign-in number'], ['DELETE', 'Passkeys/recKey', undefined], ['PATCH', `Users/${ANA}`, { Email: null, Phone: null, Name: 'Deleted account' }]]);
});

test('emails are escaped and each goes to one person', () => {
    const mail = buildAccountEmails('asked', { name: '<b>Ana', reason: '<i>x', reviewers: ['a@x.test', 'b@x.test'] }, 'https://x.test');
    assert.deepEqual(mail.map(({ to }) => to), ['a@x.test', 'b@x.test']);
    assert.ok(!mail[0].html.includes('<b>Ana') && !mail[0].html.includes('<i>x') && mail[0].text.includes('https://x.test/?account=requests'));
});
