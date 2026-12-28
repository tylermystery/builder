import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import brandList from '../netlify/functions/utils/brands.js';
import emailConfig from '../netlify/functions/utils/email-config.js';
import inquiry, { inquiryEmail } from '../netlify/functions/brand-inquiry.mjs';
import { SITES, brandRules, renderSite, withBrandRules } from '../tools/build-brand-sites.mjs';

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

test('page links, images and styles resolve', () => {
    for (const [name, html] of Object.entries(files).filter(([name]) => name.endsWith('.html'))) {
        for (const [, link] of html.matchAll(/(?:href|src|srcset)="([^"]+)"/g)) {
            if (/^(https?:|tel:|sms:|#|\.\/$)/.test(link)) continue;
            if (link.startsWith('/brands/')) assert.ok(fs.existsSync(new URL(`..${link}`, import.meta.url)), `${name}: ${link}`);
            else assert.ok(files[`${link}.html`], `${name}: ${link}`);
        }
        assert.equal((html.match(/<h1/g) || []).length <= 1, true, name);
    }
    assert.match(files['about.html'], /rel="canonical" href="https:\/\/www\.tylersmysterytours\.com\/about"/);
    assert.match(files['the-brief.html'], /noindex/);
    assert.ok(!files['sitemap.xml'].includes('riddle') && !files['sitemap.xml'].includes('404'));
});

test('an inquiry is emailed to its brand, with replies going to the visitor', () => {
    const mail = inquiryEmail({ brand: brand.slug, first_name: 'Ana', last_name: 'Ruiz\r\nBcc: x@y.z', email: 'ana@example.com', phone: '555', preferred_contact: 'Email', message: '<b>Hi</b>\nthere' });
    assert.equal(mail.to, brand.inquiryEmail);
    assert.deepEqual(mail.from, { name: brand.name, email: 'info@tylersmysterytours.com' });
    assert.equal(mail.replyTo, 'ana@example.com');
    assert.ok(!/[\r\n]/.test(mail.subject));
    assert.match(mail.html, /&lt;b&gt;Hi&lt;\/b&gt;<br>there/);
    assert.equal(inquiryEmail({ brand: 'someone-else', email: 'a@b.co' }), null);
    assert.equal('replyTo' in inquiryEmail({ brand: brand.slug, email: 'nope' }), false);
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
