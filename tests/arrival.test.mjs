import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arrivesFromOutside } from '../utils/arrival.mjs';

const item = 'https://whatthefun.wtf/item/fort-battle-recrhajsxbtfXqEsz';
const brand = 'https://www.tylersmysterytours.com';

test('links, posts and search results open the full page', () => {
    assert.ok(arrivesFromOutside(item, { referrer: 'https://www.google.com/' }));
    assert.ok(arrivesFromOutside(`${item}?utm_source=linkedin&utm_medium=social`, { referrer: 'https://lnkd.in/' }));
    assert.ok(arrivesFromOutside(item, { referrer: '' }), 'opened from a message');
    assert.ok(arrivesFromOutside('https://whatthefun.wtf/?openItem=public-12&shopId=recA', {}));
});

test('cards in the shop, reloads and the Back button keep the usual window', () => {
    assert.ok(!arrivesFromOutside(item, { referrer: 'https://whatthefun.wtf/?category=Fun' }));
    assert.ok(!arrivesFromOutside(item, { navigation: 'reload' }));
    assert.ok(!arrivesFromOutside(item, { navigation: 'back_forward', referrer: 'https://www.google.com/' }));
    assert.ok(!arrivesFromOutside('https://whatthefun.wtf/?shopId=recA', {}), 'a shop isn’t an activity');
});

test('plans, invitations, checkouts and payments are left alone', () => {
    for (const query of ['session=recPlan', 'action=rapidpay&qty=8', 'invite_token=x', 'payment_intent=pi_1', 'view=present', 'full=1', 'full=0']) {
        assert.ok(!arrivesFromOutside(`${item}?${query}`, {}), query);
    }
});

test('on a brand’s domain, its website is outside the shop', () => {
    const visit = referrer => arrivesFromOutside(`${brand}/item/x-recA`, { referrer, appRoot: '/shop' });
    assert.ok(visit(`${brand}/about`));
    assert.ok(!visit(`${brand}/shop?category=Fun`));
    assert.ok(!visit(`${brand}/item/y-recB`));
});
