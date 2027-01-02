// Run against any static server on :8889. All reads and writes use fixture data.
// A published event's full-screen page: its own look and layout, changing them as a collaborator, what is planned, and RSVP, tickets or neither.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const SHOTS = process.env.EVENT_SHOTS;
const STORE = 'recStore111111111', EVENT = 'recEvent111111111', PLAN = 'recPlanE111111111';
const item = (id, Name) => ({ id, fields: { Name, Description: 'Fixture.', Price: 777, 'Item Type': 'Bookable Item', Stores: [STORE] } });
const PHOTO = colour => `<svg xmlns="http://www.w3.org/2000/svg" width="1500" height="1000"><rect width="1500" height="1000" fill="#${colour.split('.')[0]}"/><circle cx="750" cy="500" r="300" fill="#fff8"/></svg>`;
const PHOTOS = ['7a2e3a', '2e5f7a'].map(colour => `https://res.cloudinary.com/demo/image/upload/v1/party_${colour}.jpg`).join(' ');
const LINEUP = [item('recA', 'Mocktail bar'), item('recB', 'Bandaroke'), item('recSecret', 'Surprise band')];

/** How many colours the background has, and the lowest contrast of white and of the accent colour anywhere on it. */
const readPattern = page => page.evaluate(async () => {
    const canvas = document.querySelector('.fv-hero .fv-pattern');
    await new Promise(resolve => setTimeout(resolve, 400));
    const copy = Object.assign(document.createElement('canvas'), { width: 80, height: 60 });
    const context = copy.getContext('2d');
    context.drawImage(canvas, 0, 0, 80, 60);
    const dim = Number(/brightness\(([\d.]+)\)/.exec(canvas.style.filter)[1]);
    if (canvas.classList.contains('is-tint')) { // it shades the page's deep colour
        context.globalCompositeOperation = 'multiply';
        context.fillStyle = getComputedStyle(document.querySelector('.fv-hero')).backgroundColor;
        context.fillRect(0, 0, 80, 60);
    }
    const { data } = context.getImageData(0, 0, 80, 60);
    const light = rgb => rgb.map(v => v / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
    const accent = getComputedStyle(document.querySelector('.fv-facts')).color.match(/\d+/g).slice(0, 3).map(Number);
    let brightest = 0;
    const seen = new Set();
    for (let i = 0; i < data.length; i += 4) {
        const rgb = [data[i], data[i + 1], data[i + 2]];
        brightest = Math.max(brightest, light(rgb.map(v => v * dim)));
        seen.add(rgb.map(v => v >> 4).join());
    }
    const against = colour => Number(((light(colour) + 0.05) / (brightest + 0.05)).toFixed(2));
    return { colours: seen.size, white: against([255, 255, 255]), accent: against(accent) };
});

/** A collaborator changes the page while looking at it; a visitor's page follows what was saved. */
async function changePage(page, { saves, shot }) {
    const overlay = page.locator('#detail-modal-overlay');
    await page.getByRole('button', { name: 'Edit page' }).click();
    const panel = page.getByRole('region', { name: 'Edit page' });
    await panel.locator('.style-preset').first().waitFor();
    assert.equal(await page.locator('#modal-close-btn').isVisible(), false, 'unsaved changes can’t be closed by mistake');
    await shot('editing');
    await panel.getByLabel('Photo behind').check();
    assert.equal(await overlay.getAttribute('data-layout'), 'cover');
    const covers = () => page.evaluate(() => {
        const [hero, photo] = ['.fv-hero', '.fv-photo-button'].map(name => document.querySelector(name).getBoundingClientRect());
        return Math.abs(hero.width - photo.width) < 2 && Math.abs(hero.height - photo.height) < 2;
    });
    assert.ok(await covers(), 'the photo fills the opening');
    await shot('cover');
    await panel.getByLabel('No photo').check();
    assert.equal(await page.locator('.fv-gallery-photo').count(), 2, 'the main photo joins the others');
    await panel.getByLabel('Photo beside').check();
    assert.equal(await page.locator('.fv-gallery-photo').count(), 1);
    await panel.getByLabel('Photo behind').check();
    await panel.getByLabel('Line under the name').fill('Dancing <b>until late</b>');
    assert.equal(await page.locator('.fv-tagline').innerText(), 'Dancing <b>until late</b>');
    await panel.getByLabel('Last line').fill('Bring a friend');
    await panel.getByRole('button', { name: 'Garden Party' }).click();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.storePalette), 'blossom');
    await panel.getByRole('button', { name: 'Move “Ideas still taking shape” up' }).click();
    const headings = () => page.locator('.fv-story > div:not([hidden]) .fv-section h3').allInnerTexts();
    assert.deepEqual(await headings(), ['Still taking shape', 'What’s happening']);
    await panel.getByLabel('Ideas still taking shape', { exact: true }).uncheck();
    assert.deepEqual(await headings(), ['What’s happening']);
    await panel.getByLabel('Show how many are going').uncheck();
    await page.waitForFunction(() => !/going/.test(document.querySelector('.fv-facts').textContent));
    await panel.getByRole('button', { name: 'Save' }).click();
    await panel.getByText('Not just now.').waitFor(); // refused once: nothing is lost
    await panel.getByRole('button', { name: 'Save' }).click();
    await panel.waitFor({ state: 'detached' });
    const { style, page: design } = saves[1];
    assert.equal(style, 'garden-party');
    assert.deepEqual([design.layout, design.tagline, design.closing, design.order.slice(0, 2), design.hide], ['cover', 'Dancing <b>until late</b>', 'Bring a friend', ['ideas', 'plan'], ['ideas', 'going']]);
    await page.waitForTimeout(400);
    assert.ok(await covers(), 'and with the panel closed');
    await shot('saved');
    const pattern = await readPattern(page);
    assert.ok(pattern.white >= 4.5 && pattern.accent >= 4.5, JSON.stringify(pattern));

    // Escape leaves the panel, not the event, and puts back what was saved.
    await page.getByRole('button', { name: 'Edit page' }).click();
    await page.getByLabel('Large', { exact: true }).check();
    page.once('dialog', dialog => dialog.accept());
    await page.keyboard.press('Escape');
    await page.locator('.fv-edit-panel').waitFor({ state: 'detached' });
    assert.equal(await overlay.getAttribute('data-title-size'), 'medium');
    await page.locator('.fv-hero').waitFor();
}

async function run(browser, { name, options, date = '2099-03-13', going = 14, tickets, hides = true, style = 'game-night', sway, design, photos = '', canEdit = false, query = '', edit, expect }) {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const saves = [];
    const data = {
        lockedInItems: { recA: { quantity: 1 }, ...(hides && { recSecret: { quantity: 1 } }) }, ideasItems: { recB: { quantity: 1 } },
        guestPage: { style, ...(sway && { sway }), ...(design && { page: design }), items: hides ? { recSecret: 'behind' } : {}, ...(tickets && { join: 'ticket', tickets }) }
    };
    const plan = { id: PLAN, fields: { Name: 'Garden party', 'Items with Variations': JSON.stringify(data), Collaborators: ['me'] } };
    const event = { id: EVENT, fields: { Name: 'Garden party', Description: 'Come along.', 'Item Type': 'Event', Status: 'Available', Date: date, Location: 'Atlanta', ...(photos && { _customImages: photos.split(' ').map(url => ({ url })) }), 'Location Details': '1 Secret Street', Stores: [STORE], LinkedSession: [PLAN], RSVPs: ['guest1'] } };
    const html = fs.readFileSync('index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.hostname === 'res.cloudinary.com') return route.fulfill({ contentType: 'image/svg+xml', body: PHOTO(url.pathname.split('_').at(-1)) });
        if (url.hostname !== 'localhost') return route.abort();
        if (url.pathname === '/api/event-page') {
            if (route.request().method() === 'GET') return route.fulfill({ json: { canEdit } });
            saves.push(route.request().postDataJSON());
            if (saves.length === 1) return route.fulfill({ status: 503, json: { error: 'Not just now.' } });
            const { style, sway, page } = saves.at(-1);
            return route.fulfill({ json: { style, sway, page } });
        }
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
        if (url.pathname.includes(`/Sessions/${PLAN}`)) return route.fulfill({ json: plan });
        if (url.pathname.includes('event-rsvp')) return route.fulfill({ json: { quantities: { guest1: going } } });
        if (url.pathname.startsWith('/api/airtable-data/')) return route.fulfill({ json: { records: [] } });
        if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) return route.fulfill({ json: {} });
        return route.continue();
    });
    await page.goto('http://localhost:8889/?full=1');
    // The host is looking, and still gets the page the public gets.
    await page.evaluate(async ([STORE, event, lineup, query]) => {
        document.getElementById('loading-message').hidden = true;
        document.querySelectorAll('link[as="style"]').forEach(l => { l.rel = 'stylesheet'; });
        localStorage.setItem('jwt', 'fixture');
        await import('/chat.js');
        const { state, invalidateRecordsIndex } = await import('/state.js');
        Object.assign(state.session, { id: 'recOther', isOwned: true, user: { id: 'me', name: 'Me', isAuthenticated: true }, userProfiles: new Map([['guest1', 'Private Person']]), reactions: new Map(), completedItems: new Set(), archivedItems: new Set(), goalItems: new Set(), planItemOrder: [] });
        state.ui.activeShopId = STORE;
        state.stores.all = [{ id: STORE, fields: { Name: 'Test store', PublishPermission: ['me'] } }];
        state.records.all = [event, ...lineup];
        invalidateRecordsIndex();
        history.replaceState({}, '', `/item/garden-party-${event.id}?full=1${query}`);
        const modal = await import('/components/modal.js');
        await modal.showDetailModal(event);
    }, [STORE, event, LINEUP, query]);

    await page.locator('.fv-hero').waitFor();
    await page.getByRole('heading', { name: expect.kind === 'ended' ? 'What was planned' : 'What’s happening' }).waitFor();
    const overlay = page.locator('#detail-modal-overlay');
    assert.equal(await overlay.getAttribute('data-event'), expect.kind);
    const hero = page.locator('.fv-hero');
    const counted = going >= 10 && expect.kind !== 'ended';
    if (counted) await hero.getByText(`${going} going`).waitFor();
    const opening = await hero.innerText();
    assert.match(opening, /Garden party/);
    assert.match(opening, /Test store/);
    if (!counted) assert.doesNotMatch(opening, /going/);
    for (const text of expect.opening) assert.ok(opening.includes(text), `the opening says “${text}”: ${opening}`);
    assert.equal(opening.includes('1 Secret Street'), !hides, 'the address shows only when nothing is hidden');

    // What is planned: no prices, nothing hidden, no names of people going.
    if (expect.kind !== 'ended') await page.getByRole('heading', { name: 'Still taking shape' }).waitFor();
    else await page.waitForTimeout(500);
    const planned = await page.locator('.fv-planned').allInnerTexts();
    assert.equal(planned.length, expect.kind === 'ended' ? 1 : 2);
    assert.match(planned[0], /Mocktail bar/);
    if (planned[1]) assert.match(planned[1], /Bandaroke/);
    const said = [opening, ...planned].join('\n');
    assert.doesNotMatch(said, /Surprise band|777|Private Person/);

    // The way to join.
    assert.equal(await hero.getByRole('button', { name: 'RSVP', exact: true }).count(), expect.kind === 'rsvp' ? 1 : 0);
    const buy = hero.getByRole('link', { name: 'Get tickets' });
    assert.equal(await buy.count(), expect.kind === 'ticket' ? 1 : 0);
    if (expect.kind === 'ticket') assert.match(await buy.getAttribute('href'), new RegExp(PLAN));

    // Its own look is worn while open, and leaves nothing behind.
    const look = () => page.evaluate(() => [document.documentElement.dataset.storePalette || '', document.getElementById('detail-modal-overlay').style.cssText.includes('--fv-')]);
    const worn = await look();
    assert.equal(worn[1], Boolean(style));
    if (style) {
        const pattern = await readPattern(page);
        assert.ok(pattern.colours > 3, 'its background is drawn');
        assert.ok(pattern.white >= 4.5 && pattern.accent >= 4.5, `text stays readable on it: ${JSON.stringify(pattern)}`);
    }
    assert.equal(await page.locator('.fv-edit').count(), canEdit ? 1 : 0);
    const wide = await page.evaluate(() => { const c = document.querySelector('#detail-modal-overlay .modal-content'); return c.scrollWidth - c.clientWidth; });
    assert.ok(wide <= 0, `${wide}px wider than the screen`);
    if (SHOTS) { await page.waitForTimeout(600); await page.screenshot({ path: `${SHOTS}/${name}.png` }); }
    await edit?.(page, { saves, shot: part => SHOTS && page.screenshot({ path: `${SHOTS}/${name}-${part}.png` }) });
    await page.locator('#modal-close-btn').click();
    await page.locator('.fv-hero').waitFor({ state: 'detached' });
    const after = await look();
    assert.equal(after[0] === worn[0], !style);
    assert.equal(after[1], false);
    assert.equal(await overlay.getAttribute('data-event'), null);
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`${name}: ok`);
}

(async () => {
    const browser = await chromium.launch();
    const computer = { viewport: { width: 1280, height: 900 } }, phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
    try {
        await Promise.all([
            run(browser, { name: 'rsvp-computer', options: computer, expect: { kind: 'rsvp', opening: ['March 13, 2099'] } }),
            run(browser, { name: 'rsvp-phone', options: phone, going: 9, hides: false, expect: { kind: 'rsvp', opening: ['March 13, 2099'] } }),
            run(browser, { name: 'tickets-computer', options: computer, tickets: { general: { price: 25, onSale: true } }, expect: { kind: 'ticket', opening: ['$25'] } }),
            run(browser, { name: 'edit-computer', options: computer, photos: PHOTOS, canEdit: true, edit: changePage, expect: { kind: 'rsvp', opening: ['March 13, 2099'] } }),
            run(browser, { name: 'edit-phone', options: phone, photos: PHOTOS, canEdit: true, edit: changePage, expect: { kind: 'rsvp', opening: ['March 13, 2099'] } }),
            run(browser, { name: 'laid-out-computer', options: computer, photos: PHOTOS, style: 'workshop', sway: '20-80', design: { layout: 'plain', title: 'large', tagline: 'Bring a coat' }, expect: { kind: 'rsvp', opening: ['Bring a coat'] } }),
            // Opened from the plan's Look tab.
            run(browser, { name: 'from-plan-computer', options: computer, style: '', canEdit: true, query: '&edit=page', expect: { kind: 'rsvp', opening: ['March 13, 2099'] }, edit: async page => {
                const panel = page.getByRole('region', { name: 'Edit page' });
                await panel.waitFor();
                assert.doesNotMatch(page.url(), /edit=/);
                assert.equal(await panel.locator('.style-preset').count(), 0);
                await panel.getByLabel('Give this event its own look').check();
                await panel.getByRole('button', { name: 'Citrus Social' }).click();
                assert.equal(await page.evaluate(() => document.documentElement.dataset.storePalette), 'citrus');
                page.once('dialog', dialog => dialog.accept());
                await panel.getByRole('button', { name: 'Cancel' }).click();
                assert.equal(await page.evaluate(() => document.documentElement.dataset.storePalette || ''), '');
            } }),
            run(browser, { name: 'ended-phone', options: phone, date: '2020-03-13', expect: { kind: 'ended', opening: ['This event has ended'] } })
        ]);
    } finally {
        await browser.close();
    }
})().catch(error => { console.error(error); process.exit(1); });
