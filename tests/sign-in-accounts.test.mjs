import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readAccounts, rememberAccount, rememberTokenAccount, removeAccount, signOutAccount } from '../utils/signInAccounts.js';

const storage = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };
const token = (payload, exp = Date.now() / 1000 + 3600) => `h.${Buffer.from(JSON.stringify({ ...payload, exp })).toString('base64url')}.s`;

test('several accounts stay signed in; signing out keeps the account listed', () => {
    const s = storage();
    const a = token({ userId: 'recA', email: 'a@x.test', name: 'Ann' });
    rememberAccount({ id: 'recA', email: 'a@x.test', name: 'Ann', token: a }, s);
    rememberAccount({ id: 'recB', email: 'b@x.test', name: 'Bo', token: token({ userId: 'recB' }) }, s);
    assert.deepEqual(readAccounts(s).map(x => [x.id, !!x.token]), [['recB', true], ['recA', true]]);
    signOutAccount('recA', s);
    assert.deepEqual(readAccounts(s).map(x => [x.id, !!x.token]), [['recB', true], ['recA', false]]);
    removeAccount('recB', s);
    assert.deepEqual(readAccounts(s).map(x => x.id), ['recA']);
});

test('expired tokens read as signed out, and the existing session is picked up', () => {
    const s = storage();
    rememberAccount({ id: 'recA', email: 'a@x.test', token: token({ userId: 'recA' }, Date.now() / 1000 - 10) }, s);
    assert.equal(readAccounts(s)[0].token, null);
    rememberTokenAccount(token({ userId: 'recC', email: 'c@x.test', name: 'Cy' }), s);
    assert.equal(readAccounts(s).find(x => x.id === 'recC').name, 'Cy');
});
