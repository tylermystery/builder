import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { groupByShop, isPlaceholderName, itemSlug, loadPublicIndex, plainText } from '../netlify/functions/utils/public-index.mjs';
import { renderSitemap } from '../netlify/functions/sitemap.mjs';
import { renderLlmsText, renderSiteIndex } from '../netlify/functions/site-index.mjs';
import businessPage, { listBusinesses } from '../netlify/functions/business-pages.mjs';
import { fillHomeDirectory } from '../tools/home-directory.mjs';
import { isCrawler } from '../utils/crawler.js';

const url = new URL('https://whatthefun.wtf/sitemap.xml');
const shops = [{ id: 'recShop1', slug: 'glass-shop', name: 'Glass & Co' }, { id: 'recShop2', slug: 'fly-guide', name: 'Fly Guide' }];
const load = overrides => loadPublicIndex(url, {
    loadShops: async () => shops,
    loadItems: async () => [
        { id: 'recItem1', fields: { Name: 'Pendants <script>', Description: '**Hand made** [glass](https://x.test)', Stores: ['recShop1'], AI_Profile: '{"Tags":["Craft"]}' } },
        { id: 'recItem2', fields: { Name: 'Untitled Event' } },
        { id: 'recItem3', fields: { Name: 'Orphan' } },
        { id: 'recItem4', fields: {} },
    ],
    loadPublished: async id => id === 'recShop2' ? [{ id: 7, name: 'Fly tying', description: 'Old', currentVariationId: 2, variations: [{ id: 2, name: 'Fly tying class', description: 'New' }] }] : [],
    ...overrides,
});

test('the index lists shop items and shop-published items, without placeholders', async () => {
    const index = await load();
    assert.deepEqual(index.items.map(item => item.name), ['Fly tying class', 'Orphan', 'Pendants <script>']);
    assert.equal(index.items[0].url, 'https://whatthefun.wtf/item/fly-tying-class-public-7?openItem=public-7');
    assert.equal(index.items[2].url, 'https://whatthefun.wtf/item/pendants-script-craft-recItem1');
    assert.equal(index.items[2].description, 'Hand made glass');
    const { groups, other } = groupByShop(index);
    assert.deepEqual(groups.map(group => group.items.length), [1, 1]);
    assert.deepEqual(other.map(item => item.name), ['Orphan']);
});

test('one shop failing keeps the rest; the main catalog failing is reported', async () => {
    const index = await load({ loadPublished: async () => { throw new Error('down'); } });
    assert.equal(index.items.length, 2);
    await assert.rejects(load({ loadItems: async () => { throw new Error('down'); } }));
});

test('sitemap, page and text output are complete and escaped', async () => {
    const index = await load();
    const xml = renderSitemap(index);
    for (const entry of [...index.items, ...index.shops]) assert.ok(xml.includes(`<loc>${entry.url || ''}</loc>`));
    assert.ok(!xml.includes('lastmod'));
    const html = renderSiteIndex(index);
    assert.ok(!html.includes('Pendants <script>'));
    assert.ok(html.includes('Pendants &lt;script&gt;') && html.includes('Glass &amp; Co'));
    JSON.parse(html.match(/ld\+json">(.*?)<\/script>/s)[1]);
    const text = renderLlmsText(index);
    assert.ok(text.startsWith('# WTFun\n\n> '));
    assert.ok(text.includes('## Offered by Fly Guide'));
});

test('slugs match the ones the app generates', () => {
    const source = readFileSync(new URL('../utils.js', import.meta.url), 'utf8');
    const body = source.match(/export (function generateSlug[\s\S]*?\n\})/)[1];
    const appSlug = new Function(`${body}; return generateSlug;`)();
    for (const args of [['Party On!', 'rec1', ['Celebration', 'Party On']], ['A'.repeat(80), 'rec2', []], ["Kid's Bday", 'rec3', ['', '!!', 'Fun']]]) {
        assert.equal(itemSlug(...args), appSlug(...args));
    }
});

test('text helpers', () => {
    assert.ok(isPlaceholderName(' Untitled Event') && !isPlaceholderName('The Untitled Gallery'));
    assert.ok(plainText('word '.repeat(100)).length <= 221);
});

test('featured shops have one address and the other spelling redirects to it', async t => {
    const response = await businessPage(new Request('https://whatthefun.wtf/shops/tyler-s-mystery-tours/?a=1'));
    assert.equal(response.status, 301);
    assert.equal(response.headers.get('location'), '/shops/tylers-mystery-tours/?a=1');

    const realFetch = globalThis.fetch;
    const realEnv = process.env;
    t.after(() => { globalThis.fetch = realFetch; process.env = realEnv; });
    process.env = { ...realEnv, AIRTABLE_PAT: 'test', BASE_ID: 'test' };
    globalThis.fetch = async target => String(target).includes('airtable')
        ? Response.json({ records: [{ id: 'recA', fields: { Name: "Tyler's Mystery Tours" } }] })
        : Response.json({ statuses: {}, links: [] });
    assert.deepEqual((await listBusinesses(new URL('https://preview.test/'))).map(shop => shop.slug), ['tylers-mystery-tours']);
});

test('crawlers are recognised and ordinary browsers are not', () => {
    for (const ua of [
        'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
        'Mozilla/5.0 (compatible; bingbot/2.0; +x)',
        'Mozilla/5.0 (Macintosh) Safari/605 (Applebot/0.1; +x)',
    ]) assert.ok(isCrawler(ua), ua);
    for (const ua of [
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1',
        'Mozilla/5.0 (Linux; Android 13; CUBOT X70) Chrome/130.0 Mobile Safari/537.36',
        '',
    ]) assert.ok(!isCrawler(ua), ua);
});

test('the homepage names every shop and item, and refuses to publish an empty list', async () => {
    const index = await load();
    const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    const once = fillHomeDirectory(page, index);
    for (const entry of [...index.shops, ...index.items]) assert.ok(once.includes(`href="${entry.url.replace('https://whatthefun.wtf', '')}"`), entry.name);
    assert.ok(once.includes('Pendants &lt;script&gt;'));
    assert.equal(fillHomeDirectory(once, index), once);
    assert.throws(() => fillHomeDirectory(page, { shops: [], items: [] }));
    assert.throws(() => fillHomeDirectory('<body></body>', index));
});
