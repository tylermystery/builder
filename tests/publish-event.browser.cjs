// Run against any static server on :8889. All reads and writes use fixture data.
// Publishing a plan as an event: choosing its stores, then finding it in them.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const { open } = require('./helpers/event-page.cjs');

const LISTING = 'recEvent0000001';

async function setup(browser, options, listing) {
    const view = await open(browser, { who: 'host', options, before: page => page.route('**/api/airtable-data/Sessions/recPlanA*', route => route.fulfill({ status: 503, json: {} })) });
    const { page } = view;
    const writes = [];
    let record = listing && { id: LISTING, fields: { Name: "Tyler's party", 'Item Type': 'Event', Status: 'Available', LinkedSession: ['recPlanA'], ...listing } };
    const control = { fail: false };
    await page.route('**/api/airtable-data/**', route => {
        const request = route.request();
        const json = (body, status = 200) => route.fulfill({ status, json: body });
        if (['POST', 'PATCH'].includes(request.method()) && (request.headers()['content-type'] || '').includes('json')) {
            if (control.fail) return json({ error: 'No' }, 502);
            const { fields } = request.postDataJSON();
            writes.push({ method: request.method(), fields });
            record = { id: LISTING, fields: { ...record?.fields, ...fields } };
            for (const key of Object.keys(record.fields)) if (record.fields[key] === null || record.fields[key]?.length === 0) delete record.fields[key];
            return json(record);
        }
        if (/Sessions\/recPlanA/.test(request.url())) return json({ id: 'recPlanA', fields: { Name: "Tyler's party", ...(record ? { LinkedItem: [LISTING] } : {}) } });
        return json({ records: record && request.url().includes(LISTING) ? [record] : [] });
    });
    await page.evaluate(async current => {
        const { state, invalidateRecordsIndex } = await import('/state.js');
        const store = (id, Name, PublishPermission) => ({ id, fields: { Name, PublishPermission } });
        state.stores.all = [store('recB', 'Beach Shop', ['recMe']), store('recA1', 'Aardvark', ['recMe']), store('recC1', 'Not Mine', ['recOther'])];
        state.ui.activeShopId = 'recA1';
        state.session.user.likedItemIds = new Set();
        state.session.storeIds = ['recA1'];
        state.eventDetails.combined.set('eventName', "Tyler's party");
        if (current) { state.records.all.push(current); invalidateRecordsIndex(); }
    }, record || null);
    const openDialog = async () => {
        await page.locator('#presentation-plan-menu-btn').click();
        await page.locator('#presentation-plan-menu').getByRole('menuitem', { name: record ? /Published Event & Stores/ : 'Publish Event' }).click();
        await page.locator('#publish-event-dialog fieldset:not([disabled])').waitFor();
    };
    // What a search, and the store's front page, show in one store.
    const search = (shop, term) => page.evaluate(async ([shop, term]) => {
        const { state } = await import('/state.js');
        const { applyFiltersAndSort } = await import('/filtering.js');
        state.ui.activeShopId = shop;
        document.getElementById('name-filter').value = term;
        await applyFiltersAndSort(new Map());
        return state.records.filtered.map(record => record.fields.Name);
    }, [shop, term]);
    return { ...view, writes, control, openDialog, search, dialog: page.locator('#publish-event-dialog') };
}

async function publishNew(browser, options) {
    const { page, writes, control, openDialog, search, dialog, shot, done } = await setup(browser, options, null);
    await openDialog();
    const box = name => dialog.getByRole('checkbox', { name: new RegExp(name) });
    assert.equal(await dialog.getByRole('checkbox').count(), 2, 'only stores this person publishes for');
    assert.ok(await box('Aardvark').isChecked());
    assert.ok(!await box('Beach Shop').isChecked());
    assert.equal(await dialog.getByLabel('Category').inputValue(), 'Events');
    const publish = dialog.getByRole('button', { name: 'Publish', exact: true });
    await box('Aardvark').uncheck();
    assert.ok(await publish.isDisabled());
    await dialog.getByText('Choose at least one store.').waitFor();
    await box('Aardvark').check();
    await box('Beach Shop').check();
    await shot('publish');
    assert.ok(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().right <= innerWidth), 'fits');
    control.fail = true;
    await publish.click();
    await dialog.getByText('could not be published').waitFor();
    control.fail = false;
    await publish.click();
    await dialog.getByText('People can now find it in Aardvark and Beach Shop.').waitFor();
    await shot('published');
    assert.equal(await dialog.getByRole('link', { name: 'View in Beach Shop' }).getAttribute('href'), `/item/tyler-s-party-${LISTING}?shop=beach-shop&full=1`);
    assert.equal(writes.length, 1);
    assert.deepEqual([writes[0].fields.Stores, writes[0].fields.Categories], [['recA1', 'recB'], 'Events']);
    await dialog.getByRole('button', { name: 'Done' }).click();
    await dialog.waitFor({ state: 'detached' });
    await page.locator('#presentation-plan-menu-btn').click();
    await page.locator('#presentation-plan-menu').getByText('In Aardvark and Beach Shop').waitFor();
    await page.keyboard.press('Escape');
    for (const shop of ['recA1', 'recB']) for (const term of ["tyler's", 'Tyler’s']) assert.ok((await search(shop, term)).includes("Tyler's party"), `${shop} ${term}`);
    assert.ok(!(await search('recC1', 'party')).includes("Tyler's party"));
    // Its "Events" row, without another store's events.
    await page.evaluate(async () => {
        const { state } = await import('/state.js');
        // Stores show rows once they have a category of their own.
        state.records.all.push({ id: 'recGames', fields: { Name: 'Games', 'Item Type': 'Grouping', Status: 'Available', Stores: ['recA1'] } });
        state.records.all.push({ id: 'recElsewhere', fields: { Name: 'Elsewhere', 'Item Type': 'Event', Status: 'Available', Categories: 'Events', Stores: ['recC1'] } });
    });
    await search('recA1', '');
    const row = page.locator('.grouping-carousel-section', { hasText: 'Events' });
    await row.locator(`[data-record-id="${LISTING}"]`).first().waitFor({ state: 'attached' });
    assert.equal(await page.locator('[data-record-id="recElsewhere"]').count(), 0);
    await done();
}

async function changeStores(browser, options) {
    const { page, writes, openDialog, search, dialog, shot, done } = await setup(browser, options, { Stores: ['recC1', 'recA1'], Categories: 'Socials' });
    assert.ok((await search('recA1', 'party')).length);
    await page.locator('#presentation-plan-menu-btn').click();
    await page.locator('#presentation-plan-menu').getByText('In Not Mine and Aardvark').waitFor();
    await shot('menu');
    await page.keyboard.press('Escape');
    await openDialog();
    assert.ok(await dialog.getByRole('checkbox', { name: /Not Mine/ }).isDisabled(), 'someone else’s store');
    assert.equal(await dialog.getByLabel('Category').inputValue(), 'Socials');
    // Its photos are a step away, and closing them comes back here.
    await dialog.getByRole('button', { name: 'Photos & page settings' }).click();
    const settings = page.locator('#page-settings-dialog');
    await settings.waitFor();
    await shot('photos');
    await page.keyboard.press('Escape');
    await settings.waitFor({ state: 'detached' });
    assert.ok(await dialog.isVisible());
    await dialog.getByRole('checkbox', { name: /Aardvark/ }).uncheck();
    await dialog.getByRole('checkbox', { name: /Beach Shop/ }).check();
    await dialog.getByRole('button', { name: 'Update' }).click();
    await dialog.getByText('People can now find it in Not Mine and Beach Shop.').waitFor();
    assert.deepEqual([writes[0].method, writes[0].fields.Stores, writes[0].fields.Categories], ['PATCH', ['recC1', 'recB'], 'Socials']);
    await dialog.getByRole('button', { name: 'Done' }).click();
    assert.deepEqual(await search('recA1', 'party'), []);
    await done();
}

/** Published before events had stores: nothing is listed until someone says where. */
async function older(browser, options) {
    const { page, openDialog, writes, search, dialog, shot, done } = await setup(browser, options, {});
    await page.locator('#presentation-plan-menu-btn').click();
    await page.locator('#presentation-plan-menu').getByText('Not in any store yet').waitFor();
    await page.keyboard.press('Escape');
    await openDialog();
    await dialog.getByText('This event is not in any store yet').waitFor();
    await shot('older');
    await dialog.getByRole('button', { name: 'Update' }).click();
    await dialog.getByText('People can now find it in Aardvark.').waitFor();
    assert.deepEqual([writes[0].method, writes[0].fields.Stores, writes[0].fields.Categories], ['PATCH', ['recA1'], 'Events']);
    await dialog.getByRole('button', { name: 'Done' }).click();
    assert.ok((await search('recA1', 'party')).length);
    await openDialog();
    await dialog.getByRole('checkbox', { name: /Aardvark/ }).uncheck();
    await dialog.getByText('Its link and RSVPs keep working').waitFor();
    await dialog.getByRole('button', { name: 'Update' }).click();
    await dialog.getByText('It is no longer in any store.').waitFor();
    assert.deepEqual(writes[1].fields.Stores, []);
    await done();
}

(async () => {
    const browser = await chromium.launch();
    const computer = { viewport: { width: 1280, height: 900 } };
    const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
    try {
        await Promise.all([publishNew(browser, computer), publishNew(browser, phone), changeStores(browser, computer), older(browser, phone), older(browser, { ...computer, colorScheme: 'dark' })]);
    } finally { await browser.close(); }
    console.log('publish event: ok');
})().catch(error => { console.error(error); process.exit(1); });
