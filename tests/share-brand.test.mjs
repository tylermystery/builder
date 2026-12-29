import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import brandList from '../netlify/functions/utils/brands.js';
import { renderSitemap } from '../netlify/functions/sitemap.mjs';
import { fillVisitSource, rememberVisitSource } from '../tools/brand-sites/visit-source.mjs';
import { SHARE_BRANDS, WTFUN, brandDescription, priceLabel, shareBrand, shareCardUrl } from '../utils/shareBrand.mjs';

const [tyler] = SHARE_BRANDS;
const PHOTO = 'https://res.cloudinary.com/x/image/upload/c_fill,w_10/v1/a.jpg';

test('the brands match the ones the server uses', () => {
    assert.deepEqual(SHARE_BRANDS.map(({ storeId, name, siteUrl }) => [storeId, name, siteUrl]), brandList.BRANDS.map(b => [b.storeId, b.name, `https://${b.host}`]));
});

test('a shared item is the brand\'s only when it is an activity', () => {
    assert.equal(shareBrand([tyler.storeId]), tyler);
    assert.equal(shareBrand([tyler.storeId, 'recOther'], 'Competitive, Activities'), tyler);
    assert.equal(shareBrand([tyler.storeId, 'recOther'], ['Venues']), WTFUN);
    assert.equal(shareBrand(['recOther'], ['Activities']), WTFUN);
    assert.equal(shareBrand(undefined, undefined), WTFUN);
});

test('prices read naturally', () => {
    assert.equal(priceLabel(91, 'per guest'), 'from $91 per guest');
    assert.equal(priceLabel(24.2, 'est. per guest'), 'from $24.20 per guest');
    assert.equal(priceLabel(1200, 'starting price'), 'from $1,200');
    for (const none of [0, -960]) assert.equal(priceLabel(none, 'per guest'), '');
});

test('descriptions drop catalog shorthand and end cleanly', () => {
    const item = { name: 'Murder Mystery', price: 91, pricingType: 'per guest' };
    assert.equal(brandDescription(tyler, { ...item, description: '(social, fun) - A **puzzle** with actors' }), 'A puzzle with actors. From $91 per guest.');
    assert.match(brandDescription(tyler, { ...item, description: 'word, '.repeat(60) }), /word… From \$91 per guest\.$/);
    const first = `Teams build ${'forts '.repeat(8)}together.`;
    assert.equal(brandDescription(tyler, { ...item, price: 0, description: `${first} ${'word '.repeat(40)}` }), first);
    for (const description of ['', 'Pardon our dust. Coming soon']) assert.match(brandDescription(tyler, { ...item, price: 0, description }), /^Murder Mystery with Tyler's Mystery Tours: .*Area\.$/);
});

test('share cards show the name, price and brand', () => {
    const url = shareCardUrl(PHOTO, { name: 'Salt, Pepper / 50% 🎉', price: 1200, pricingType: 'per band' }, tyler);
    assert.ok(url.includes(':Salt%252C%20Pepper%20%252F%2050,'), url);
    assert.ok(url.includes(':from%20%241%252C200%20per%20band,') && url.includes(":Tyler's%20Mystery%20Tours,"), url);
    assert.ok(url.endsWith('/v1/a.jpg') && !url.includes('w_10/'));
    assert.ok(!shareCardUrl(PHOTO, { name: 'Free?', price: 0 }, WTFUN).includes('from'));
    assert.equal(shareCardUrl('https://x.test/a.png', { name: 'A', price: 1 }, tyler), 'https://x.test/a.png');
});

test('each item is in exactly one sitemap', () => {
    const index = { shops: [], items: [{ url: 'https://whatthefun.wtf/item/a-rec1', brand: tyler }, { url: 'https://whatthefun.wtf/item/b-rec2', brand: WTFUN }] };
    const own = renderSitemap(index, tyler.storeId);
    assert.ok(own.includes('<loc>https://www.tylersmysterytours.com/item/a-rec1</loc>') && !own.includes('rec2') && !own.includes('whatthefun'));
    const main = renderSitemap(index);
    assert.ok(main.includes('b-rec2') && !main.includes('rec1'));
});

test('the source of a visit is kept until a new one is known', () => {
    const store = new Map();
    const localStorage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
    const visit = (address, referrer = '') => {
        vm.runInNewContext(`(${rememberVisitSource})()`, { location: new URL(address), document: { referrer }, localStorage, URL, URLSearchParams, Date });
        const elements = { source: {}, campaign: {}, first_page: {} };
        vm.runInNewContext(`(${fillVisitSource})(form)`, { localStorage, form: { elements } });
        return [elements.source.value, elements.campaign.value, elements.first_page.value];
    };
    const site = tyler.siteUrl;
    assert.deepEqual(visit(`${site}/about`), ['direct or unknown', '', '/about']);
    assert.deepEqual(visit(`${site}/item/fort?token=secret`, 'https://www.google.com/'), ['google', '', '/item/fort']);
    for (const [address, referrer] of [['/contact', `${site}/item/fort`], ['/shop', 'https://accounts.google.com/'], ['/shop', 'https://checkout.stripe.com/x'], ['/', '']]) assert.deepEqual(visit(site + address, referrer), ['google', '', '/item/fort']);
    assert.deepEqual(visit(`${site}/?utm_source=instagram&utm_medium=social&utm_campaign=fort`, 'https://l.instagram.com/'), ['instagram / social', 'fort', '/']);
    assert.equal(visit(`${site}/`, 'android-app://com.linkedin.android/')[0], 'linkedin');
    assert.equal(visit(`${site}/`, 'https://mail.google.com/')[0], 'email');
    assert.equal(visit(`${site}/`, 'https://www.sfgate.com/x')[0], 'sfgate.com');
    store.set('visitSource', JSON.stringify({ source: 'yelp', page: '/', at: Date.now() - 91 * 864e5 }));
    assert.equal(visit(`${site}/about`)[0], 'direct or unknown');
});
