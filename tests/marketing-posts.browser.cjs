// Run against any static server on :8889. All reads and writes use fixture data.
// Covers the weekly post maker: choosing photos and a quote, checks while editing, approving, copying
// and marking a post as shared, then linking accounts and posting, on a computer and a phone.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const SHOTS = process.env.POST_SHOTS;
const STORE = 'recStore111111111';
const photo = n => `https://res.cloudinary.com/demo/image/upload/v1/shop/p${n}.jpg`;
const svg = (n, w, h) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="100%" height="100%" fill="hsl(${n * 26} 60% 45%)"/><text x="50%" y="55%" font-size="90" text-anchor="middle" fill="#fff">${n}</text></svg>`;
const quote = { text: 'They raved about it the rest of the day.', credit: 'Company client', general: false };
const words = `Build a fort for 8 to 200 people.\n\n“${quote.text}”\n— Company client\n\nSee how it works: https://x.test/item/a`;

async function run(browser, { name, options }) {
    const context = await browser.newContext({ ...options, permissions: ['clipboard-read', 'clipboard-write'] });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = [], sent = [];
    let posts = [], refuse = false, practice = true, social = null;
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => dialog.accept());
    await page.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.hostname === 'res.cloudinary.com') {
            const [, w, h] = url.pathname.match(/w_(\d+),h_(\d+)/) || [0, 300, 300];
            return route.fulfill({ contentType: 'image/svg+xml', body: svg(Number(url.pathname.match(/p(\d+)\./)?.[1]), w, h) });
        }
        if (url.hostname !== 'localhost') return route.abort();
        if (url.pathname === '/page') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html lang="en" ${process.env.DARK ? 'data-theme="dark"' : ''}><meta name="viewport" content="width=device-width">${fs.readFileSync('store-dashboard.html', 'utf8').match(/<head>[\s\S]*<\/head>/)[0].replace(/<script[\s\S]*?<\/script>/g, '')}${process.env.DARK ? '<link rel="stylesheet" href="/css/dark/store-dashboard.css">' : ''}<body><div id="dashboard-wrapper"><div class="dashboard-section"><h3>Weekly Post</h3><div id="here"></div></div></div>` });
        if (url.pathname !== '/api/marketing-posts') return route.continue();
        if (request.method() === 'POST') {
            const body = request.postDataJSON();
            sent.push(body);
            if (refuse) return route.fulfill({ status: 409, json: { error: 'This post was changed somewhere else.' } });
            const at = new Date().toISOString();
            if (body.action === 'link') {
                social = { provider: 'buffer', chosen: { linkedin: 'l1', instagram: 'i1', facebook: 'f1' }, accounts: [['l1', 'linkedin', 'page'], ['l2', 'linkedin', 'profile'], ['i1', 'instagram', 'business'], ['f1', 'facebook', 'page']].map(([id, platform, type]) => ({ id, platform, type, name: 'Fixture Tours', url: null, problem: null })) };
                return route.fulfill({ json: { post: null } });
            }
            if (body.action === 'refresh') {
                for (const { sends = {}, posted } of posts) for (const [id, send] of Object.entries(sends)) if (send.state === 'sending') { Object.assign(send, { state: 'sent', link: 'https://linkedin.test/1' }); posted[id] = at; }
                return route.fulfill({ json: { post: null } });
            }
            if (body.action === 'draft') posts = [{ id: `p${sent.length}`, itemId: body.itemId, itemName: 'Fort Battle', status: 'draft', photos: body.photos, quote, note: body.note, facts: 'Group size: 8 to 200 people', link: 'https://x.test/item/a', campaign: 'fort-2026-12-29', texts: { linkedin: words, instagram: words, facebook: words }, posted: {}, version: 1, updatedAt: at }, ...posts.filter(post => post.id !== body.replaces)];
            const post = posts.find(entry => entry.id === (body.postId || posts[0].id));
            if (body.texts) post.texts = body.texts;
            if (body.action === 'approve') post.status = 'approved';
            if (body.action === 'reopen') post.status = 'draft';
            if (body.action === 'shared') body.done === false ? delete post.posted[body.platform] : post.posted[body.platform] = at;
            if (body.action === 'send') (post.sends ||= {})[body.platform] = { accountName: 'Fixture Tours', at, dueAt: body.dueAt, state: body.dueAt ? 'scheduled' : body.platform === 'instagram' ? 'unknown' : 'sending' };
            if (['cancel', 'resolve'].includes(body.action)) delete post.sends[body.platform];
            if (body.action === 'remove') posts = posts.filter(entry => entry !== post);
            if (body.postId) post.version += 1;
            return route.fulfill({ json: { post } });
        }
        if (url.searchParams.get('itemId')) return route.fulfill({ json: { photos: Array.from({ length: 15 }, (_, i) => photo(i + 1)), quotes: [quote, { text: 'Thank you again!', credit: 'Past client', general: true }] } });
        return route.fulfill({ json: { practice, social, posts, items: [{ id: 'recA', name: 'Fort Battle', quotes: 1, lastPosted: null }, { id: 'recB', name: 'Mini Golf', quotes: 0, lastPosted: '2026-12-20T00:00:00Z' }] } });
    });
    await page.goto('http://localhost:8889/page');
    await page.evaluate(async store => {
        localStorage.setItem('jwt', 'fixture');
        (await import('/components/marketingPosts.js')).mountMarketingPosts(document.getElementById('here'), { storeId: store });
    }, STORE);
    const status = page.locator('.post-maker-status');
    const click = label => page.getByRole('button', { name: label, exact: true }).click();
    const shot = part => SHOTS && page.screenshot({ path: `${SHOTS}/${name}-${part}.png`, fullPage: true });

    await page.locator('.post-maker-photos label').first().waitFor();
    assert.equal(await page.locator('.post-maker-photos label').count(), 12);
    await click('Show more photos');
    assert.equal(await page.locator('.post-maker-photos label').count(), 15);
    await click('Write the posts');
    assert.match(await status.textContent(), /Choose at least one photo/);
    for (const n of [3, 1, 2, 4, 5]) await page.getByLabel(`Photo ${n} of Fort Battle`, { exact: true }).check();
    assert.ok(await page.getByLabel('Photo 6 of Fort Battle').isDisabled(), 'five at most');
    await page.getByLabel('Photo 5 of Fort Battle').uncheck();
    await page.getByLabel('Anything to mention?').fill('Dates open in March');
    await shot('choose');
    await click('Write the posts');
    await page.locator('.post-maker-networks').waitFor();
    assert.deepEqual([sent[0].photos, sent[0].quote, sent[0].note], [[3, 1, 2, 4].map(photo), quote.text, 'Dates open in March']);

    // Changing the client's words is caught while typing; the words survive a refused save.
    const instagram = page.getByLabel('Instagram post', { exact: true });
    await instagram.fill('"We had the best day of our lives!" 900 people came.');
    assert.ok(await page.locator('.post-maker-checks .is-stop').count() >= 1);
    assert.match(await page.locator('.post-maker-checks').nth(1).textContent(), /900 isn’t on the activity’s page/);
    await shot('draft');
    refuse = true;
    await click('Save changes');
    await page.waitForFunction(() => /changed somewhere else/.test(document.querySelector('.post-maker-status').textContent));
    assert.match(await instagram.inputValue(), /900 people/);
    refuse = false;
    await instagram.fill(words);
    await click('Approve these posts');
    assert.match(await status.textContent(), /Tick the box/);
    await page.getByLabel(/Everyone who can be recognized/).check();
    await click('Approve these posts');
    await page.getByRole('button', { name: 'I shared this on LinkedIn' }).waitFor();
    assert.equal(sent.at(-1).photosAllowed, true);
    await shot('approved');
    await page.getByRole('button', { name: 'Copy the words' }).first().click();
    assert.equal((await page.evaluate(() => navigator.clipboard.readText())).replace(/\r/g, ''), words);
    await click('Copy the link for your bio');
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), 'https://x.test/item/a?utm_source=instagram&utm_medium=social&utm_campaign=fort-2026-12-29');
    assert.match(await page.locator('.post-maker-use a').first().getAttribute('href'), /w_1200,h_627.*fl_attachment:fort-2026-12-29-linkedin-1\/v1\/shop\/p3\.jpg$/);
    for (const network of ['LinkedIn', 'Instagram', 'Facebook']) {
        await click(`I shared this on ${network}`);
        await page.waitForFunction(text => document.querySelector('.post-maker-status').textContent.includes(text), `shared on ${network}`);
    }
    await page.getByRole('heading', { name: 'Shared posts' }).waitFor();

    // Linking accounts, then posting now on two networks and scheduling the third.
    practice = false;
    await page.getByLabel('Buffer key').fill('fixture-key');
    await shot('link');
    await click('Link my accounts');
    await page.getByText('Ready: LinkedIn, Instagram, and Facebook').waitFor();
    assert.equal(await page.getByLabel('Buffer key').count(), 0);
    await page.getByLabel('Photo 1 of Fort Battle', { exact: true }).check();
    await click('Write the posts');
    await page.getByLabel(/Everyone who can be recognized/).check();
    await click('Approve these posts');
    await page.getByRole('button', { name: 'Post now' }).waitFor();
    assert.equal(sent.filter(({ action }) => action === 'send').length, 0, 'approving posts nothing');
    await shot('ready');
    await page.getByLabel('Facebook', { exact: true }).uncheck();
    await click('Post now');
    await page.getByText(/Something needs a look on Instagram/).waitFor();
    await page.getByRole('link', { name: 'See it on LinkedIn' }).waitFor();
    assert.deepEqual(sent.filter(({ action }) => action === 'send').map(({ platform, dueAt }) => [platform, dueAt]), [['linkedin', null], ['instagram', null]]);
    await page.getByText(/It’s not clear whether this went out/).waitFor();
    assert.equal(await page.getByRole('button', { name: 'I shared this on Instagram' }).count(), 0);
    await page.getByLabel('At a day and time').check();
    await page.getByLabel('Day and time to post').fill('2020-01-01T09:00');
    await click('Schedule');
    assert.match(await status.textContent(), /at least a few minutes/);
    const day = `${new Date().getFullYear() + 1}-06-01`;
    await page.getByLabel('Day and time to post').fill(`${day}T09:00`);
    await click('Schedule');
    await page.getByText(/^Goes out .*Jun 1/).waitFor();
    assert.equal(sent.findLast(({ action }) => action === 'send').dueAt, await page.evaluate(value => new Date(value).toISOString(), `${day}T09:00`), 'the time where the person is');
    await shot('sent');
    await click('It was posted');
    await page.getByText(/It’s not clear/).waitFor({ state: 'detached' });
    assert.equal(sent.findLast(({ action }) => action === 'resolve').wentOut, true);
    await click('Cancel');
    await page.getByRole('button', { name: 'Post now' }).waitFor();
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(wide <= 0, `${wide}px wider than the screen`);
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`ok - ${name}`);
}

(async () => {
    const browser = await chromium.launch();
    try {
        await run(browser, { name: 'computer', options: { viewport: { width: 1200, height: 900 } } });
        await run(browser, { name: 'phone', options: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } });
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exit(1); });
