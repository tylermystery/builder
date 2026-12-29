import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import sgMail from '@sendgrid/mail';
import { classes } from '@sendgrid/helpers';
import brandList from '../netlify/functions/utils/brands.js';
import emailConfig from '../netlify/functions/utils/email-config.js';
import inquiry, { inquiryEmail } from '../netlify/functions/brand-inquiry.mjs';
import { canEditCatalogFromPage, isLiveCatalogOrigin } from '../utils/catalogOrigin.mjs';
import { SITES, apiRules, brandRules, renderSite, shopPage, withBrandRules } from '../tools/build-brand-sites.mjs';

const { Mail } = classes;
const brand = brandList.BRANDS[0];
const site = SITES[brand.slug];
const files = renderSite(brand, site);

test('every brand has a site and every rule is limited to a brand domain', () => {
    for (const b of brandList.BRANDS) {
        const hosts = [b.host, ...b.otherHosts];
        assert.ok(!hosts.some(host => /whatthefun|netlify\.app/.test(host)));
        for (const rule of brandRules(b, SITES[b.slug])) assert.ok(hosts.some(host => rule.startsWith(`https://${host}/`)), rule);
    }
});

test('rebuilding replaces the brand rules and keeps the shortcut rules', () => {
    const shortcuts = '# Netlify redirects\n\n/cake /?shop=union-machine-works 302\n';
    const once = withBrandRules(shortcuts, ['https://a.test/* /x 200']);
    assert.ok(once.endsWith(shortcuts));
    assert.equal(withBrandRules(once, ['https://a.test/* /x 200']), once);
});

test('all of the old site\'s addresses still lead somewhere', () => {
    const old = ['', 'about', 'archery-tag', 'book-us', 'build', 'communications', 'contact', 'fort-battle-html-test', 'fort-battles', 'home', 'mrsf', 'murder-mystery', 'riddle-intro-page-1', 'riddle-intro-page-1-1', 'riddle-intro-page-1-2-1', 'riddle-intro-page-1-2-1-1', 'segway-polo', 'shipping-and-return-policy', 'test-album', 'test-gallery', 'the-brief'];
    const known = new Set([...site.pages.map(p => `/${p.path}`), ...site.redirects.map(([from]) => from)]);
    for (const path of old) assert.ok(known.has(`/${path}`), path);
});

test('the archived activity pages send visitors to the activities\' own pages', () => {
    const rules = brandRules(brand, site);
    const at = `https://${brand.host}`;
    const items = { '/fort-battles': 'recrhajsxbtfXqEsz', '/fort-battle-html-test': 'recrhajsxbtfXqEsz', '/murder-mystery': 'recCJn77KnfVTRyt4' };
    for (const [from, id] of Object.entries(items)) {
        const [rule, ...more] = rules.filter(line => line.startsWith(`${at}${from} `));
        assert.match(rule, new RegExp(`^${at}${from} ${at}/item/[a-z-]+-${id} 301!$`));
        assert.deepEqual(more, []);
        assert.ok(!files[`${from.slice(1)}.html`], from);
        assert.ok(!files['sitemap.xml'].includes(`${from}<`), from);
        assert.ok(!Object.values(files).some(html => html.includes(`href="${from.slice(1)}"`)), `${from} is still linked`);
    }
});

test('page links, images and styles resolve', () => {
    for (const [name, html] of Object.entries(files).filter(([name]) => name.endsWith('.html'))) {
        for (const [, link] of html.matchAll(/(?:href|src|srcset)="([^"]+)"/g)) {
            if (/^(https?:|tel:|sms:|#|\.\/$)/.test(link)) continue;
            if (link === '/theme.js') continue; // the app's files are served on the brand's domain too
            if (link.startsWith('/brands/')) assert.ok(fs.existsSync(new URL(`..${link}`, import.meta.url)), `${name}: ${link}`);
            else if (/^shop(\?|$)/.test(link)) continue; // built from index.html, below
            else assert.ok(files[`${link}.html`], `${name}: ${link}`);
        }
        assert.equal((html.match(/<h1/g) || []).length <= 1, true, name);
    }
    assert.match(files['about.html'], /rel="canonical" href="https:\/\/www\.tylersmysterytours\.com\/about"/);
    assert.match(files['the-brief.html'], /noindex/);
    assert.ok(!files['sitemap.xml'].includes('riddle') && !files['sitemap.xml'].includes('404'));
});

test('the shop page is the whole app under the brand\'s header', () => {
    const read = path => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
    const index = read('index.html');
    const html = shopPage(index, brand, site, read(`brands/${brand.slug}/site.css`));
    assert.match(html, new RegExp(`<html lang="en" data-app-root="/shop" data-home-store="${brand.storeId}">`));
    assert.match(html, /<body>\s*<div id="brand-bar"><template shadowrootmode="open">/);
    assert.match(html, /<a href="\/shop" aria-current="page"><span data-shop-label>Event Builder<\/span><\/a>/);
    assert.match(html, /rel="canonical" href="https:\/\/www\.tylersmysterytours\.com\/shop"/);
    assert.equal((html.match(/rel="canonical"/g) || []).length, 1);
    for (const id of ['main-header', 'event-plan-panel', 'detail-modal-overlay', 'payment-form']) assert.ok(html.includes(`id="${id}"`), id);
    // The scripts the app needs are all still there.
    const scripts = page => [...page.matchAll(/<script[^>]*src="([^"]+)"/g)].map(m => m[1]);
    assert.deepEqual(scripts(html), scripts(index));
    assert.ok(!index.includes('brand-bar"><template'), 'whatthefun.wtf keeps its own page');
});

test('the app\'s endpoints answer on a brand domain', () => {
    const toml = fs.readFileSync(new URL('../netlify.toml', import.meta.url), 'utf8');
    const api = apiRules(toml);
    assert.equal(api.length, (toml.match(/^\s*from = "\/(api|watch)\//gm) || []).length);
    const rules = brandRules(brand, site, api);
    const at = `https://${brand.host}`;
    assert.ok(rules.includes(`${at}/api/auth-start /.netlify/functions/auth-start 200`));
    assert.ok(rules.includes(`${at}/brands/${brand.slug}/* /brands/${brand.slug}/:splat 200`), 'the contact form posts here');
    assert.ok(rules.at(-1).endsWith(' 404'), 'the last rule must not hide files and functions');
    for (const b of brandList.BRANDS) {
        assert.ok(isLiveCatalogOrigin(`https://${b.host}`), b.host);
        assert.ok(canEditCatalogFromPage({ origin: `https://${b.host}`, hostname: b.host }));
    }
});

test('an inquiry is one email the visitor and the store can both reply to', () => {
    const mail = inquiryEmail({ brand: brand.slug, first_name: 'Ana', last_name: 'Ruiz\r\nBcc: x@y.z', email: 'ana@example.com', phone: '555', preferred_contact: 'Email', message: '<b>Hi</b>\nthere' }, 'shop@example.com');
    assert.deepEqual(mail.to, ['ana@example.com', 'shop@example.com']);
    assert.deepEqual(Mail.create(mail).toJSON().reply_to_list, [{ email: 'ana@example.com' }, { email: 'shop@example.com' }]);
    assert.deepEqual(mail.from, { name: brand.name, email: 'info@tylersmysterytours.com' });
    assert.ok(!/[\r\n]/.test(mail.subject));
    assert.match(mail.html, /&lt;b&gt;Hi&lt;\/b&gt;<br>there/);
    assert.equal(inquiryEmail({ brand: 'someone-else', email: 'a@b.co' }), null);
    // No usable visitor address, or the store testing its own form.
    assert.deepEqual(inquiryEmail({ brand: brand.slug, email: 'nope' }, 'shop@example.com').to, ['shop@example.com']);
    assert.deepEqual(inquiryEmail({ brand: brand.slug, email: 'Shop@example.com' }, 'shop@example.com').to, ['shop@example.com']);
    assert.deepEqual(inquiryEmail({ brand: brand.slug, email: 'nope' }).to, [brand.sender.email]);
});

test('the store still gets the inquiry when SendGrid refuses the visitor\'s address', async t => {
    const key = process.env.SENDGRID_API_KEY;
    process.env.SENDGRID_API_KEY = 'SG.test';
    t.after(() => { if (key === undefined) delete process.env.SENDGRID_API_KEY; else process.env.SENDGRID_API_KEY = key; });
    t.mock.method(globalThis, 'fetch', async () => Response.json({ fields: { Name: brand.name, ContactEmail: 'shop@example.com' } }));
    const sent = [];
    t.mock.method(sgMail, 'send', async mail => { Mail.create(mail); sent.push(mail.to); if (mail.to.length > 1) throw Object.assign(new Error('Bad Request'), { code: 400 }); });
    await inquiry.formSubmitted({ data: { brand: brand.slug, email: 'a@b..co', message: 'Hi' } });
    assert.deepEqual(sent, [['a@b..co', 'shop@example.com'], ['shop@example.com']]);
});

test('submissions from other forms are ignored', async () => {
    await inquiry.formSubmitted({ data: { email: 'a@b.co' } });
});

test('mail comes from a brand\'s domain only once it is verified', () => {
    const on = [{ ...brand, sender: { ...brand.sender, verified: true } }];
    assert.deepEqual(brandList.brandSender('Tyler’s Mystery Tours', on), { name: brand.name, email: brand.sender.email });
    assert.equal(brandList.brandSender('Union Machine Works', on), null);
    assert.equal(brandList.brandSender(brand.name, [{ ...brand, sender: { ...brand.sender, verified: false } }]), null);
    assert.deepEqual(emailConfig.buildFrom('Union Machine Works'), { name: 'Union Machine Works on WhatTheFun', email: 'info@whatthefun.wtf' });
});

test('the email helpers shared with modern functions need no packages', () => {
    // Packages required from these files are not bundled with modern functions (brand-inquiry, collab-digest).
    for (const file of ['email-config.js', 'brands.js']) {
        const source = fs.readFileSync(new URL(`../netlify/functions/utils/${file}`, import.meta.url), 'utf8');
        for (const [, name] of source.matchAll(/require\(['"]([^'"]+)['"]\)/g)) assert.ok(name.startsWith('.'), `${file}: ${name}`);
    }
});

test('the shop is named by the store dashboard, with the first of several labels', async t => {
    const { default: handler } = await import('../netlify/functions/brand-label.mjs');
    const get = slug => handler(new Request(`https://x.test/api/brand-label?brand=${slug}`));
    let status = 200;
    let asked;
    t.mock.method(globalThis, 'fetch', async url => { asked = url; return Response.json({ fields: { 'Shop Type Label': ' Party Planner | Bazaar', ContactEmail: 'a@b.co' } }, { status }); });
    const response = await get(brand.slug);
    assert.deepEqual(await response.json(), { label: 'Party Planner' });
    assert.ok(asked.endsWith(`/Stores/${brand.storeId}`));
    status = 500;
    t.mock.method(console, 'error', () => {});
    const failed = await get(brand.slug);
    assert.equal(failed.status, 502);
    assert.equal(failed.headers.get('cache-control'), 'no-store');
    assert.equal((await get('nobody')).status, 404);
});
