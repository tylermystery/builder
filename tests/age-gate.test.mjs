// 21+ listings: which they are, what others say about them, and where they are left out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { hideAlcohol, isAlcoholItem, isOldEnough, namesAlcohol, readBirthDate } from '../utils/ageGate.mjs';
import { loadPublicIndex } from '../netlify/functions/utils/public-index.mjs';
import { isForSale } from '../netlify/functions/merchant-feed.mjs';

const item = (Name, Description = '', more = {}) => ({ id: 'recItem1111111111', fields: { Name, Description, Price: 20, Status: 'Available', 'Item Type': 'Bookable Item', ...more } });

test('listings for alcohol are recognised, and look-alikes are not', () => {
    for (const name of ['Hosted Bar', 'Happy Hour', 'Brewery, Winery, or similar', 'Mixology', 'Wine tasting', 'Golden Gate Tap Room Bar & Arcade Grill']) assert.ok(isAlcoholItem(item(name)), name);
    assert.ok(isAlcoholItem(item('Team night', 'With a certified bartender')));
    for (const name of ['Nacho Bar', 'Taco Bar', 'Root beer floats', 'Sidecar UV reactive', 'Public art tour', 'Barn dance', 'Hydrating Beverages', 'No Food/Drink Needed']) assert.ok(!isAlcoholItem(item(name)), name);
    assert.ok(!isAlcoholItem(item('Group Classes', 'Classes in cafés and breweries')), 'a place mentioned in passing');
    assert.ok(!isAlcoholItem(item('Food & Drink', 'Catered Meals, Happy Hour, Hosted Bar', { 'Item Type': 'Grouping' })), 'a category stays, with its wording trimmed');
    assert.ok(!isAlcoholItem(null));
});

test('other listings keep their text, without naming what is held back', () => {
    assert.equal(hideAlcohol('Including Catered Meals, Happy Hour, Hosted Bar, Ice Cream'), 'Including Catered Meals, 21+ options, Ice Cream');
    assert.equal(hideAlcohol('Parks, Breweries, Wineries, Halls'), 'Parks, 21+ options, Halls');
    for (const same of ['Root beer and a taco bar', 'Barbecue & non-alcoholic cocktails', '', undefined]) assert.equal(hideAlcohol(same), same);
    assert.ok(namesAlcohol('Brewery, Winery, or similar') && !namesAlcohol('Yacht'));
});

test('a real, full date of birth is needed, and 21 starts on the birthday', () => {
    const now = new Date('2027-01-01T22:00:00Z');
    for (const bad of [{}, { year: '90', month: '4', day: '23' }, { year: 1990, month: 2, day: 30 }, { year: 1990, month: 13, day: 1 }, { year: 2030, month: 1, day: 1 }, { year: 1850, month: 1, day: 1 }, { year: 1990, month: '', day: 1 }]) assert.equal(readBirthDate(bad, now), null);
    assert.deepEqual(readBirthDate({ year: '1990', month: '04', day: '23' }, now), { year: 1990, month: 4, day: 23 });
    assert.equal(isOldEnough({ year: 2006, month: 1, day: 1 }, now), true);
    assert.equal(isOldEnough({ year: 2006, month: 1, day: 2 }, now), false);
});

test('the public index, sitemap and shopping feed leave 21+ listings out', async () => {
    const index = await loadPublicIndex(new URL('https://site.test/'), { loadItems: async () => [item('Hosted Bar'), { ...item('Venues', 'Halls, Wineries, Parks'), id: 'recVenues11111111' }], loadShops: async () => [{ id: 'recShop1111111111', slug: 'shop', name: 'Shop' }],
        loadPublished: async () => [{ id: 1, name: 'Wine night', description: '' }, { id: 2, name: 'Karaoke', description: 'Songs' }] });
    assert.deepEqual(index.items.map(({ name }) => name), ['Karaoke', 'Venues']);
    assert.equal(index.items[1].description, 'Halls, 21+ options, Parks');
    assert.deepEqual([isForSale(item('Happy Hour')), isForSale(item('Karaoke'))], [false, true]);
});

test('a 21+ listing’s page says nothing about it before the app asks, and search engines skip it', async context => {
    const { default: prerender } = await import('../netlify/edge-functions/seo-prerender.ts');
    const page = async fields => {
        context.mock.method(globalThis, 'fetch', async () => Response.json({ item: { id: 'recItem1111111111', price: 40, imageUrl: 'https://img.test/a.jpg', imageType: 'image/jpeg', categories: ['Food'], status: 'Available', itemType: 'Bookable Item', startDate: null, storeIds: [], pricingType: '', ...fields } }));
        const response = await prerender(new Request('https://site.test/item/thing-recItem1111111111'), { next: async () => new Response('<html><head><title>x</title></head><body><noscript id="page-summary">x</noscript></body></html>', { headers: { 'content-type': 'text/html' } }) });
        return response.text();
    };
    const held = await page({ name: 'Hosted Bar', description: 'Bartender to host a bar' });
    assert.doesNotMatch(held, /hosted bar|bartender|img\.test|\$40/i);
    assert.match(held, /21\+ listing[\s\S]*noindex/);
    const other = await page({ name: 'Venues', description: 'Halls, Wineries, Parks' });
    assert.match(other, /<h1>Venues<\/h1>[\s\S]*Halls, 21\+ options, Parks/);
    assert.match(other, /content="index, follow"/);
});

test('the patterns work on older iPhones, which cannot read lookbehind', () => {
    assert.doesNotMatch(fs.readFileSync('utils/ageGate.mjs', 'utf8'), /\(\?<[!=]/);
});
