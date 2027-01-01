// Run against any static server on :8889. All reads and writes use fixture data.
// Collages: an event's publisher starts from a ready layout of its and its plan's photos, adjusts it, adds
// a cutout and saves it among the event's photos; an item's collage; and a plan's, from its own menus.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const SHOTS = process.env.COLLAGE_SHOTS;
const STORE = 'recStore111111111', EVENT = 'recEvent111111111', PLAN = 'recPlanE111111111', ITEM = 'recKaraoke1111111', TACOS = 'recTacos111111111';
const photo = (name, size = '1500x1000') => `https://res.cloudinary.com/demo/image/upload/v1/${name}_${size}.jpg`;
const COLOURS = { event: '#7a2e3a', poster: '#2e5f7a', stage: '#3a7a2e', singer: '#7a662e', tacos: '#5a2e7a', added: '#c2410c' };
const picture = (kind, width, height) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="50%" height="100%" fill="${COLOURS[kind] || '#555'}"/><rect x="50%" width="50%" height="100%" fill="${COLOURS[kind] || '#555'}" opacity=".7"/><text x="50%" y="55%" font-size="${width / 8}" text-anchor="middle" fill="#fff">${kind}</text></svg>`;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP4z8DwHwQZ/v//zwAAP+wH+WcFsXsAAAAASUVORK5CYII=', 'base64');

async function run(browser, { name, options }) {
    const context = await browser.newContext({ ...options, acceptDownloads: true });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const errors = [], saves = [], cutouts = [], uploads = [], photoPosts = [], looked = [];
    let waits = 1;
    page.on('pageerror', error => errors.push(error.message));
    const asked = [];
    page.on('dialog', dialog => { asked.push(dialog.message()); return dialog.accept(); });
    const html = fs.readFileSync('index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    const plan = { id: PLAN, fields: { Name: 'Garden party', LinkedItem: [EVENT], 'Items with Variations': JSON.stringify({ lockedInItems: { [ITEM]: {} }, ideasItems: { [TACOS]: {} } }), Collaborators: ['me'] } };
    const item = (id, Name, shots, more) => ({ id, fields: { Name, Description: 'Fixture.', Price: 70, 'Item Type': 'Bookable Item', Status: 'Available', Stores: [STORE], Categories: 'Events', ...(shots && { 'Media Tags': shots }), ...more } });
    const records = [item(EVENT, 'Garden party', '', { 'Item Type': 'Event', Date: '2099-03-13', LinkedSession: [PLAN], _customImages: [{ url: photo('event') }, { url: photo('poster', '900x1400') }] }), item(ITEM, 'Bandaroke', 'karaoke'), item(TACOS, 'Taco bar', 'tacos')];
    const LIBRARY = { karaoke: [photo('stage'), photo('singer', '800x1200')], tacos: [photo('tacos', '1000x1000')] };
    await page.route('**/*', async route => {
        const request = route.request(), url = new URL(request.url());
        const open = { 'Access-Control-Allow-Origin': '*' };
        if (url.hostname === 'res.cloudinary.com') {
            const [, kind, width, height] = /\/([a-z]+)_(\d+)x(\d+)/.exec(url.pathname) || [0, 'added', 1200, 800];
            if (/e_extract|e_background/.test(url.pathname)) {
                cutouts.push(decodeURIComponent(url.pathname));
                if (waits) { waits -= 1; return route.fulfill({ status: 423, headers: open, body: '' }); }
                return route.fulfill({ contentType: 'image/svg+xml', headers: open, body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="400"><ellipse cx="150" cy="200" rx="150" ry="200" fill="#ffd400"/></svg>' });
            }
            return route.fulfill({ contentType: 'image/svg+xml', headers: open, body: picture(kind, width, height) });
        }
        if (url.hostname !== 'localhost') return route.abort();
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
        if (url.pathname.includes('cloudinary-upload')) { const body = request.postDataJSON(); uploads.push(body); return route.fulfill({ json: { success: true, secure_url: `https://res.cloudinary.com/demo/image/upload/v1/user-uploads/recOther_${body.itemId}_${1000 + uploads.length}.jpg` } }); }
        if (url.pathname.endsWith('/cloudinary')) return route.fulfill({ json: { resources: (LIBRARY[/"(\w+)"/.exec(url.searchParams.get('expression'))?.[1]] || []).map(secure_url => ({ secure_url, format: 'jpg' })) } });
        if (url.pathname === '/api/profile-photos') {
            const ids = url.searchParams.get('ids').split(',');
            looked.push(...ids);
            return route.fulfill({ json: { photos: Object.fromEntries(ids.map(id => [id, id === 'recNoPicture' ? null : `/api/profile-photos/${id}?v=1`])) } });
        }
        if (url.pathname.startsWith('/api/profile-photos/')) return route.fulfill({ contentType: 'image/svg+xml', body: picture('added', 320, 320) });
        if (url.pathname === '/api/collages') {
            if (request.method() === 'GET') return route.fulfill({ json: { collages: [] } });
            const body = request.postDataJSON();
            saves.push({ method: request.method(), ...body });
            return route.fulfill({ json: request.method() === 'POST' ? { collage: { ...body.collage, updatedAt: new Date().toISOString() } } : { success: true } });
        }
        if (url.pathname.includes('event-cover-image')) {
            if (request.method() === 'POST') { const body = request.postDataJSON(); photoPosts.push(body); return route.fulfill({ json: { photos: body.photos } }); }
            return route.fulfill({ json: { photos: { [EVENT]: photoPosts.at(-1)?.photos || records[0].fields._customImages.map(({ url: address }) => address) } } });
        }
        if (url.pathname === '/api/item-photos') {
            if (request.method() === 'POST') { const body = request.postDataJSON(); photoPosts.push(body); return route.fulfill({ json: { choice: { order: body.order, hidden: body.hidden, base: body.base, added: body.added } } }); }
            return route.fulfill({ json: { choices: {} } });
        }
        if (url.pathname.includes(`/Sessions/${PLAN}`)) return route.fulfill({ json: plan });
        if (url.searchParams.get('filterByFormula')?.includes(`RECORD_ID()='${EVENT}'`)) return route.fulfill({ json: { records: [records[0]] } });
        if (url.pathname.startsWith('/api/airtable-data/')) return route.fulfill({ json: { records: [] } });
        if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) return route.fulfill({ json: {} });
        return route.continue();
    });
    await page.goto('http://localhost:8889/');
    await page.evaluate(async ([STORE, EVENT, ITEM, TACOS, records]) => {
        document.getElementById('loading-message').hidden = true;
        document.querySelectorAll('link[as="style"]').forEach(link => { link.rel = 'stylesheet'; });
        localStorage.setItem('jwt', 'fixture');
        await import('/chat.js');
        const { state, invalidateRecordsIndex } = await import('/state.js');
        Object.assign(state.session, { id: 'recOther', isOwned: true, user: { id: 'me', name: 'Me', isAuthenticated: true }, userProfiles: new Map(), reactions: new Map(), completedItems: new Set(), archivedItems: new Set(), goalItems: new Set(), planItemOrder: [] });
        state.permissions = { ...state.permissions, currentRole: 'Owner', isLoading: false };
        state.ui.activeShopId = STORE;
        state.stores.all = [{ id: STORE, fields: { Name: 'Test store', PublishPermission: ['me', 'recMe'], 'Store Details json': '{}' } }];
        state.records.all = records;
        state.cart.lockedItems = new Map([[ITEM, {}]]);
        state.cart.items = new Map([[TACOS, {}]]);
        invalidateRecordsIndex();
        window.showItem = async id => (await import('/components/modal.js')).showDetailModal(records.find(record => record.id === id));
        await window.showItem(EVENT);
    }, [STORE, EVENT, ITEM, TACOS, records]);
    const shot = async part => { if (SHOTS) { await page.waitForTimeout(500); await page.screenshot({ path: `${SHOTS}/${name}-${part}.png` }); } };
    const editor = page.locator('#collage-editor');
    const button = (label, exact = true) => editor.getByRole('button', { name: label, exact });
    const pieces = editor.locator('.collage-piece');
    const waitFor = text => editor.locator('[data-status]', { hasText: text }).waitFor();
    const ready = () => page.waitForFunction(() => { const body = document.querySelector('#collage-editor .collage-body'); return body && !body.inert && !document.querySelector('.collage-mark'); });
    const colourAt = (x, y) => editor.locator('canvas').evaluate((canvas, [x, y]) => [...canvas.getContext('2d').getImageData(canvas.width * x, canvas.height * y, 1, 1).data].slice(0, 3).join(), [x, y]);
    const tapAt = async (x, y) => { const box = await editor.locator('canvas').boundingBox(); await page.mouse.click(box.x + box.width * x, box.y + box.height * y); };
    const dragFrom = async (x, y, dx, dy) => { const box = await editor.locator('canvas').boundingBox(); await page.mouse.move(box.x + box.width * x, box.y + box.height * y); await page.mouse.down(); await page.mouse.move(box.x + box.width * x + dx, box.y + box.height * y + dy, { steps: 5 }); await page.mouse.up(); };

    // From the event's menu: filled with its photos and its plan's, each item once before any second photo.
    await page.locator('#modal-header-menu-toggle').click();
    await page.locator('#modal-collage-btn').click();
    await ready();
    assert.deepEqual(await pieces.allInnerTexts(), ['Photo: Garden party', 'Photo: Bandaroke', 'Photo: Taco bar', 'Photo: Garden party', 'Photo: Bandaroke']);
    assert.equal(await button('Undo').isDisabled(), true);
    await shot('start');

    // Another layout and shape; then one photo is moved within its frame, by mouse and by keyboard.
    await button('Rows').click();
    assert.equal(await button('Rows').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Rows', 'the keyboard stays where it was');
    await button('Square').click();
    await tapAt(0.25, 0.25);
    assert.equal(await pieces.first().getAttribute('aria-pressed'), 'true');
    await editor.getByLabel('Zoom').fill('2');
    await dragFrom(0.25, 0.25, 40, 0);
    await page.keyboard.press('ArrowLeft');
    await shot('adjusted');

    // Fewer photos take a layout for that many; Undo brings it back.
    await tapAt(0.85, 0.8);
    await editor.locator('[data-tools]').getByRole('button', { name: 'Remove' }).click();
    assert.equal(await pieces.count(), 4);
    await button('Undo').click();
    assert.equal(await pieces.count(), 5);
    assert.equal(await button('Rows').getAttribute('aria-pressed'), 'true');

    // A cut piece: tap the thing in the photo, adjust the box, wait, and it is on top of the photos.
    const cutter = editor.locator('.collage-cutter');
    const inPhoto = async (x, y) => { const area = await cutter.locator('img').boundingBox(); return [area.x + area.width * x, area.y + area.height * y]; };
    const cutBox = () => cutter.locator('[data-box]').evaluate(node => ['left', 'top', 'width', 'height'].map(side => Math.round(parseFloat(node.style[side]))));
    const dragBox = async (from, to) => { await page.mouse.move(...await inPhoto(...from)); await page.mouse.down(); await page.mouse.move(...await inPhoto(...to), { steps: 4 }); await page.mouse.up(); };
    await button('Cut pieces').click();
    await button('Cut out from photo 2 of Bandaroke').click();
    await cutter.locator('img').evaluate(image => image.decode());
    assert.equal(await button('Cut it out').isDisabled(), true);
    await page.mouse.click(...await inPhoto(0.5, 0.5));
    assert.deepEqual(await cutBox(), [25, 30, 50, 40], 'a tap puts a box around it');
    await dragBox([0.5, 0.5], [0.4, 0.5]);
    assert.deepEqual(await cutBox(), [15, 30, 50, 40], 'dragged inside, it moves');
    await dragBox([0.65, 0.7], [0.7, 0.8]);
    assert.deepEqual(await cutBox(), [15, 30, 55, 50], 'a corner resizes it');
    await page.keyboard.press('ArrowRight');
    assert.deepEqual(await cutBox(), [17, 30, 55, 50]);
    await shot('cutter');
    await dragBox([0.1, 0.1], [0.5, 0.25]);
    assert.deepEqual(await cutBox(), [10, 10, 40, 15], 'dragged outside, a new one');
    await button('Cut it out').click();
    await editor.locator('.collage-mark', { hasText: 'Cutting out…' }).waitFor();
    await ready();
    assert.match(cutouts[0], /\/c_limit,w_3000,h_3000\/c_crop,g_north_west,x_0\.1(00|01)?,y_0\.(1|099|101),w_0\.(4|399|401),h_0\.(15|149|151)\/e_background_removal\/e_trim\//);
    assert.ok(cutouts.length >= 2, 'asked again until it was there');
    assert.match(await pieces.last().innerText(), /^Cut piece: Bandaroke$/);
    await editor.getByLabel('Turn').fill('0');
    const YELLOW = '255,212,0';
    const box = await editor.locator('[data-outline]').boundingBox(), paper = await editor.locator('canvas').boundingBox();
    const cx = (box.x + box.width / 2 - paper.x) / paper.width, cy = (box.y + box.height / 2 - paper.y) / paper.height;
    assert.equal(await colourAt(cx, cy), YELLOW);
    // Its white paper edge, just outside the shape; it can be turned off.
    const edgeX = (box.x - paper.x - 1.5) / paper.width;
    assert.equal(await colourAt(edgeX, cy), '255,255,255');
    await button('Paper edge').click();
    assert.notEqual(await colourAt(edgeX, cy), '255,255,255');
    await button('Paper edge').click();
    await dragFrom(cx, cy, paper.width * (0.75 - cx), paper.height * (0.3 - cy));
    assert.equal(await colourAt(0.75, 0.3), YELLOW);
    assert.notEqual(await colourAt(0.5, 0.75), YELLOW);
    const handle = await editor.locator('[data-handle]').boundingBox();
    await page.mouse.move(handle.x + 15, handle.y + 15);
    await page.mouse.down();
    await page.mouse.move(handle.x - 5, handle.y - 10, { steps: 4 });
    await page.mouse.up();
    assert.ok((await editor.locator('[data-outline]').evaluate(node => node.offsetWidth)) < box.width - 5, 'smaller');
    await shot('cutout');

    // A photo from this device is uploaded when saving; the collage joins the event's photos.
    await button('Photos').click();
    await editor.locator('input[type="file"]').setInputFiles([{ name: 'added.png', mimeType: 'image/png', buffer: PNG }, { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('x') }]);
    await waitFor('notes.txt isn’t a photo.');
    assert.equal(await pieces.count(), 7);
    await ready();
    const wide = await page.evaluate(() => { const d = document.getElementById('collage-editor'); return [d.scrollWidth - innerWidth, d.querySelector('.collage-panel').scrollWidth - d.querySelector('.collage-panel').clientWidth]; });
    assert.ok(wide.every(extra => extra <= 0), `wider than the screen: ${wide}`);
    await button('Save').click();
    await waitFor('Saved. It is with the other photos now.');
    assert.equal(uploads.length, 2);
    assert.match(uploads[1].itemId, /^collage-/);
    assert.match(uploads[1].imageData, /^data:image\/jpeg;base64,/);
    const size = await page.evaluate(async url => { const image = new Image(); image.src = url; await image.decode(); return [image.width, image.height]; }, uploads[1].imageData);
    assert.deepEqual(size, [2000, 2000]);
    if (SHOTS) fs.writeFileSync(`${SHOTS}/${name}-picture.jpg`, Buffer.from(uploads[1].imageData.split(',')[1], 'base64'));
    assert.equal(saves[0].item, EVENT);
    assert.ok(saves[0].collage.doc.pieces.every(piece => piece.url.startsWith('https://res.cloudinary.com/')));
    assert.ok(saves[0].collage.doc.pieces.some(piece => piece.kind === 'photo' && piece.itemId === ITEM));
    assert.deepEqual(photoPosts[0].photos, [photo('event'), photo('poster', '900x1400'), saves[0].collage.image]);

    // Changed again and made the main photo: it takes the place of the first version.
    await button('Wide').first().click();
    await editor.getByLabel('Make main photo').check();
    await button('Save').click();
    await waitFor('Saved. It is the main photo now.');
    assert.equal(saves[1].collage.id, saves[0].collage.id);
    assert.deepEqual(photoPosts[1].photos, [saves[1].collage.image, photo('event'), photo('poster', '900x1400')]);

    // Leaving unsaved changes asks first; saved ones don't.
    assert.deepEqual(asked, []);
    await button('Tall').click();
    await page.keyboard.press('Escape');
    await editor.waitFor({ state: 'detached' });
    assert.equal(asked.length, 1);

    // An item: it has no plan, so only its own photos; the collage is kept with its photo order.
    await page.evaluate(id => window.showItem(id), ITEM);
    await page.locator('#modal-header-menu-toggle').click();
    await page.locator('#modal-collage-btn').click();
    await ready();
    assert.equal(await pieces.count(), 2);
    await button('Scrapbook').click();
    await editor.getByLabel('Photos from another item').fill('taco');
    await button('Taco bar').click();
    await button('Add photo 1 of Taco bar').click();
    await ready();
    assert.equal(await pieces.count(), 3);
    assert.equal(await button('Scrapbook').getAttribute('aria-pressed'), 'true');
    await shot('scrapbook');
    await button('Save').click();
    await waitFor('Saved. It is with the other photos now.');
    assert.equal(photoPosts[2].itemId, ITEM);
    assert.equal(photoPosts[2].added.length, 1);
    assert.match(photoPosts[2].order.at(-1), /_collage-/);
    await button('Close').click();
    await editor.waitFor({ state: 'detached' });
    await page.waitForFunction(() => document.querySelector('#modal-thumbnail-strip [style*="_collage-"], #modal-thumbnail-strip img[src*="_collage-"]'));

    // Paper cut: one photo behind, and something cut out of every other item, in one tap.
    await page.evaluate(id => window.showItem(id), EVENT);
    await page.locator('#modal-header-menu-toggle').click();
    await page.locator('#modal-collage-btn').click();
    await ready();
    const layoutPieces = await pieces.allInnerTexts();
    const cutsBefore = cutouts.length;
    await button('Paper cut').click();
    await ready();
    assert.deepEqual(await pieces.allInnerTexts(), ['Photo: Garden party', 'Cut piece: Bandaroke', 'Cut piece: Taco bar', 'Cut piece: Garden party']);
    assert.ok(cutouts.length >= cutsBefore + 3);
    assert.equal(await editor.locator('[data-layouts]').isVisible(), false);
    assert.equal(await colourAt(0.22, 0.66), YELLOW);
    await shot('paper');
    await button('Change background').click();
    await button('Use photo 1 of Taco bar').click();
    assert.deepEqual((await pieces.allInnerTexts())[0], 'Photo: Taco bar');
    assert.equal(await pieces.count(), 4);
    // To the photo layout and back: both are as they were.
    await button('Photo layout').click();
    assert.deepEqual(await pieces.allInnerTexts(), layoutPieces);
    await button('Paper cut').click();
    assert.deepEqual((await pieces.allInnerTexts())[0], 'Photo: Taco bar');
    // Cut something else out of the same photo, described in words.
    await pieces.nth(1).click();
    await button('Cut something else out of this photo').click();
    await cutter.locator('summary').click();
    await cutter.getByLabel('What it is').fill('microphone!');
    await button('Cut it out').click();
    await pieces.filter({ hasText: 'microphone' }).waitFor();
    await ready();
    assert.match(cutouts.at(-1), /e_extract:prompt_microphone\/e_trim/);
    assert.equal(await pieces.nth(1).innerText(), 'Cut piece of microphone: Bandaroke');
    await button('Cut something else out of this photo').click();
    await page.keyboard.press('Escape');
    await cutter.waitFor({ state: 'detached' });
    assert.equal(await editor.count(), 1, 'Escape closes only the photo');
    await button('Save').click();
    await waitFor('Saved. It is with the other photos now.');
    assert.equal(saves.at(-1).collage.doc.style, 'paper');
    await button('Close').click();
    await editor.waitFor({ state: 'detached' });
    photoPosts.pop();

    // A plan: from its own menu, with its confirmed items and ideas.
    assert.equal(await editor.count(), 0);
    await page.evaluate(async () => {
        const { state } = await import('/state.js');
        Object.assign(state.session, { user: { ...state.session.user, id: 'recMe' }, loadedCollaborators: ['recMe', 'recPat', 'recNoPicture'], userProfiles: new Map([['recMe', 'Me'], ['recPat', 'Pat Doe'], ['recNoPicture', 'Sam'], ['recGuest', 'Guest Gil']]) });
        state.planAccess = { planId: 'recOther', userId: 'recMe', role: 'owner', guests: ['recGuest'], members: ['recMe', 'recPat', 'recNoPicture', 'recGuest'] };
    });
    await page.evaluate(async () => { (await import('/components/modal.js')).hideDetailModal(); void (await import('/components/collage/openCollage.js')).openPlanCollage(); });
    await ready();
    assert.deepEqual([...new Set(await pieces.allInnerTexts())].sort(), ['Photo: Bandaroke', 'Photo: Taco bar']);
    assert.equal(await editor.getByLabel('Make main photo').count(), 0);
    // Collaborators' profile pictures can be cut out as well: not guests', and only when someone chooses to.
    assert.deepEqual(await editor.locator('.collage-thumb-name').allInnerTexts(), ['Me', 'Pat Doe']);
    assert.ok(!looked.includes('recGuest'));
    const ownOnly = await page.evaluate(async record => (await (await import('/components/collage/collagePhotos.js')).collagePeople(record)).map(({ name }) => name), records[0]);
    assert.deepEqual(ownOnly, ['Me'], 'on a public item or event, only one’s own');
    await button('Cut pieces').click();
    const sent = uploads.length;
    await button('Cut out from the profile picture of Pat Doe').click();
    await cutter.locator('img').evaluate(image => image.decode());
    await shot('person');
    await page.mouse.click(...await inPhoto(0.5, 0.4));
    await button('Cut it out').click();
    await pieces.filter({ hasText: 'Cut piece: Pat Doe' }).waitFor();
    await ready();
    assert.equal(uploads.length, sent + 1);
    assert.equal(uploads.at(-1).itemId, 'person-recPat');
    assert.match(cutouts.at(-1), /c_crop.*e_background_removal.*_person-recPat_/);
    await button('Cut out from the profile picture of Pat Doe').scrollIntoViewIfNeeded();
    await shot('people');
    const [file] = await Promise.all([page.waitForEvent('download'), button('Download').click()]);
    assert.match(file.suggestedFilename(), /-collage\.jpg$/);
    await button('Save').click();
    await waitFor('Saved to this plan.');
    assert.equal(saves.at(-1).plan, 'recOther');
    assert.deepEqual(saves.at(-1).collage.doc.pieces.filter(piece => piece.itemId.startsWith('person-')).map(piece => piece.kind), ['cutout']);
    await button('Close').click();
    await editor.waitFor({ state: 'detached' });

    // The same plan, published, with a scene from before: it opens as a collage, and can join the event's photos.
    const before = photoPosts.length;
    await page.evaluate(async ([EVENT, ITEM, PLAN, source]) => {
        const { state } = await import('/state.js');
        state.session.id = PLAN;
        state.session.itemPositions = new Map([['one', { imageUrl: source, recordId: ITEM, x: 300, y: 120, z: 11, scale: 1, rotation: 10, prompt: '' }]]);
        void (await import('/components/collage/openCollage.js')).openPlanCollage();
    }, [EVENT, ITEM, PLAN, photo('singer', '800x1200')]);
    await ready();
    assert.deepEqual(await pieces.allInnerTexts(), ['Cut piece: Bandaroke']);
    assert.match(cutouts.at(-1), /e_background_removal\/e_trim\//);
    await shot('scene');
    await editor.getByLabel('Add to the published event’s photos').check();
    await editor.getByLabel('Make main photo').check();
    await button('Save').click();
    await waitFor('Saved. It is the main photo now.');
    assert.equal(saves.at(-1).plan, PLAN);
    assert.equal(photoPosts.length, before + 1);
    assert.equal(photoPosts.at(-1).eventId, EVENT);
    assert.equal(photoPosts.at(-1).photos[0], saves.at(-1).collage.image);
    await button('Close').click();
    await editor.waitFor({ state: 'detached' });
    await page.evaluate(async () => { (await import('/state.js')).state.session.id = 'recOther'; });

    // Not for guests of the plan.
    await page.evaluate(async () => {
        const { state } = await import('/state.js');
        state.planAccess = { planId: 'recOther', userId: 'recMe', role: 'guest' };
        await (await import('/components/collage/openCollage.js')).openPlanCollage();
    });
    assert.equal(await editor.count(), 0);
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`${name}: ok`);
}

(async () => {
    const browser = await chromium.launch();
    try {
        await Promise.all([{ name: 'desktop', options: { viewport: { width: 1280, height: 850 } } }, { name: 'phone', options: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 } }].map(view => run(browser, view)));
    } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });
