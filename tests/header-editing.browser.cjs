// Run against any static server on :8889. All reads and writes use fixture data.
// Editing the description, and the date and time, in the event header.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const assert = require('node:assert/strict');
const { open } = require('./helpers/event-page.cjs');

const details = page => page.evaluate(() => Object.fromEntries(window.appState.eventDetails.combined));
const notes = page => page.locator('#summary-event-notes');
const date = page => page.locator('#summary-event-date');
const paste = (page, html, text) => page.evaluate(([html, text]) => {
    const data = new DataTransfer();
    if (html) data.setData('text/html', html);
    data.setData('text/plain', text);
    document.querySelector('.event-editor-text').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
}, [html, text]);
async function savedWith(saves, page, part) {
    for (let i = 0; i < 50 && !saves.some(save => JSON.stringify(save.data?.fields || {}).includes(part)); i++) await page.waitForTimeout(100);
    assert.ok(saves.some(save => JSON.stringify(save.data?.fields || {}).includes(part)), `saved with ${part}`);
}

async function description(browser, options) {
    const { page, saves, shot, done } = await open(browser, { who: 'host', options });
    const editor = page.getByRole('textbox', { name: 'Description' });
    const tool = name => page.locator('.event-editor').getByRole('button', { name, exact: true });
    await shot('before');
    await page.getByRole('button', { name: 'Edit description' }).click();
    assert.ok(await editor.evaluate(node => node === document.activeElement), 'ready to type');
    await page.keyboard.type('Bring ');
    await page.keyboard.press('Control+b');
    await page.keyboard.type('food');
    assert.equal(await tool('Bold').getAttribute('aria-pressed'), 'true');
    await page.keyboard.press('Control+b');
    await page.keyboard.type(' and ');
    await tool('Italic').click();
    await page.keyboard.type('drink');
    await tool('Italic').click();
    await page.keyboard.press('Enter');
    await tool('Bulleted list').click();
    await page.keyboard.type('one');
    await page.keyboard.press('Enter');
    await page.keyboard.type('menu');
    await page.keyboard.press('Shift+Home');
    await tool('Link').click();
    await page.getByLabel('Link address').fill('nope');
    await page.keyboard.press('Enter');
    await page.getByText('doesn’t look like a web address').waitFor();
    await page.getByLabel('Link address').fill('example.com/menu');
    await page.keyboard.press('Enter');
    await shot('description');
    assert.ok(await page.locator('.event-editor').evaluate(node => node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().right <= innerWidth), 'fits');
    await tool('Save').click();
    const stored = 'Bring **food** and _drink_\n\n- one\n- [menu](https://example.com/menu)';
    assert.equal((await details(page)).goals, stored);
    assert.equal(await page.locator('#header-goals').inputValue(), stored, 'the plan panel has it');
    assert.equal(await notes(page).locator('strong').innerText(), 'food');
    assert.equal(await notes(page).locator('li a').getAttribute('href'), 'https://example.com/menu');
    assert.ok(await page.evaluate(() => document.activeElement.matches('[data-edit="goals"]')), 'back on the pencil');
    await savedWith(saves, page, 'Bring **food**');
    await shot('described');

    // Pressing the words opens it too; the status button is still the task's.
    await notes(page).locator('strong').click();
    await editor.waitFor();
    await page.keyboard.press('Escape');
    await editor.waitFor({ state: 'detached' });
    assert.ok(await page.evaluate(() => document.body.classList.contains('presentation-active')), 'Escape only leaves the editor');
    await notes(page).locator('.task-status-btn').click();
    await page.locator('#task-detail-modal-overlay').waitFor();
    await page.evaluate(() => document.getElementById('task-detail-modal-overlay').remove());

    // Pasted pages lose what can't be kept; changes are only dropped when that is confirmed.
    await page.getByRole('button', { name: 'Edit description' }).click();
    await page.keyboard.press('Control+a');
    await paste(page, '<h1>Party</h1><p onclick="x()"><span style="font-weight:700;color:red">Red</span> <img src=x onerror="window.hacked = 1"><script>window.hacked = 1</script>sofa</p>', 'x');
    assert.equal(await editor.locator('img, script, [style], [onclick]').count(), 0);
    assert.equal(await page.evaluate(() => window.hacked), undefined);
    page.once('dialog', dialog => dialog.dismiss());
    await page.keyboard.press('Escape');
    assert.ok(await editor.isVisible(), 'still there');
    page.once('dialog', dialog => dialog.accept());
    await tool('Cancel').click();
    assert.equal((await details(page)).goals, stored);

    // Someone else's change arrives while it is open: nothing typed is lost, and theirs isn't replaced unasked.
    await page.getByRole('button', { name: 'Edit description' }).click();
    await page.keyboard.press('Control+a');
    await paste(page, '', 'Mine *now*\nand <b>this</b>');
    await page.evaluate(async () => {
        window.appState.eventDetails.combined.set('goals', 'Theirs');
        (await import('/utils/planStateSync.js')).syncPlanStateImmediate('test', 'detailsChanged');
    });
    assert.match(await editor.innerText(), /Mine \*now\*/);
    await page.keyboard.press('Control+Enter');
    await page.getByText('Someone else changed this').waitFor();
    assert.equal((await details(page)).goals, 'Theirs');
    await tool('Save').click();
    assert.equal((await details(page)).goals, 'Mine \\*now\\*\nand <b>this</b>');
    assert.match(await notes(page).innerText(), /Mine \*now\*\nand <b>this<\/b>/);

    // Emptied again.
    await page.getByRole('button', { name: 'Edit description' }).click();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Delete');
    await tool('Save').click();
    assert.match(await notes(page).innerText(), /No description yet/);
    assert.equal(await page.locator('.event-publish-offer').count(), 0, 'not published, so nothing to update');

    // Losing access closes it.
    await page.getByRole('button', { name: 'Edit description' }).click();
    await page.evaluate(() => { window.appState.session.isReadOnly = true; window.dispatchEvent(new Event('plan-access-changed')); });
    await editor.waitFor({ state: 'detached' });
    assert.equal(await page.locator('.event-edit-btn').count(), 0);
    await done();
}

async function schedule(browser, options) {
    const { page, saves, shot, done } = await open(browser, { who: 'host', options });
    await page.getByRole('button', { name: 'Edit date and time' }).click();
    const form = page.locator('.event-editor');
    assert.equal(await form.getByLabel('Date', { exact: true }).inputValue(), '2027-06-05');
    await form.getByLabel('Start time').selectOption('11:00 PM');
    await form.getByLabel('Duration').selectOption('120');
    assert.equal(await form.locator('.event-editor-ends').innerText(), 'Ends 1:00 AM, the next day');
    await shot('date');
    assert.ok(await form.evaluate(node => node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().right <= innerWidth), 'fits');
    await form.getByRole('button', { name: 'Save' }).click();
    let now = await details(page);
    assert.equal(now.date, '2027-06-05T12:00:00', 'the same day is left as it was');
    assert.deepEqual([now.startTime, now.duration, now.endTime], ['11:00 PM', 120, '1:00 AM']);
    assert.equal(await page.evaluate(() => window.appState.cart.lockedItems.get('recA').itemDate), undefined, 'items stay unless asked');
    assert.match(await date(page).innerText(), /Saturday, June 5, 2027 · 11:00 PM/);
    await savedWith(saves, page, '11:00 PM');

    await date(page).locator('.detail-content').click();
    await form.getByLabel('Date', { exact: true }).fill('2027-07-04');
    await form.getByLabel('Start time').selectOption('2:15 PM');
    await form.getByLabel('Also move all 3 items').check();
    await form.getByRole('button', { name: 'Save' }).click();
    now = await details(page);
    assert.equal(now.date, await page.evaluate(() => new Date(2027, 6, 4).toISOString()));
    assert.equal(now.dateEnd, undefined);
    assert.deepEqual(await page.evaluate(() => [...window.appState.cart.lockedItems.values()].map(i => [i.itemDate === new Date(2027, 6, 4).toISOString(), i.itemStartTime, i.itemEndTime])), Array(3).fill([true, '2:15 PM', '4:15 PM']));
    assert.match(await date(page).innerText(), /Sunday, July 4, 2027 · 2:15 PM/);
    assert.match(await page.locator('#header-summary').innerText().catch(() => '') || await page.locator('#header-summary').textContent(), /Jul 4, 2027/);

    // Taken out.
    await page.evaluate(() => { window.appState.session.syncBase = { eventDetails: Object.fromEntries(window.appState.eventDetails.combined) }; });
    saves.length = 0;
    await page.getByRole('button', { name: 'Edit date and time' }).click();
    await form.getByLabel('Date', { exact: true }).fill('');
    assert.ok(await form.getByLabel('Also move all 3 items').isDisabled());
    await form.getByLabel('Start time').selectOption('');
    await form.getByLabel('Duration').selectOption('');
    await form.getByRole('button', { name: 'Save' }).click();
    now = await details(page);
    assert.deepEqual([now.date, now.startTime, now.duration, now.endTime], [undefined, undefined, undefined, undefined]);
    assert.match(await date(page).innerText(), /No date yet/);
    await savedWith(saves, page, '"Date":null'); // the plan's own record forgets it too
    await done();
}

/** A published event: its listing changes only when the publisher says so. */
async function published(browser, options) {
    const { page, shot, done } = await open(browser, { who: 'host', options });
    let status = 'Available';
    const publishes = [];
    await page.route('**/api/airtable-data/**', route => {
        const url = route.request().url();
        if (route.request().method() === 'PATCH') { publishes.push({ url, fields: route.request().postDataJSON().fields }); return route.fulfill({ json: { id: 'recEvent0000001', fields: {} } }); }
        if (/Sessions\/recPlanA/.test(url)) return route.fulfill({ json: { id: 'recPlanA', fields: { Name: 'Garden party', LinkedItem: ['recEvent0000001'] } } });
        if (/recEvent0000001/.test(url)) return route.fulfill({ json: { records: [{ id: 'recEvent0000001', fields: { Name: 'Garden party', 'Item Type': 'Event', Status: status, Description: 'Old' } }] } });
        return route.fulfill({ json: { records: [] } });
    });
    const write = async text => {
        await page.getByRole('button', { name: 'Edit description' }).click();
        await page.keyboard.press('Control+a');
        await page.keyboard.type(text);
        await page.getByRole('button', { name: 'Save', exact: true }).click();
    };
    const offer = page.locator('.event-publish-offer');
    await write('Not a publisher');
    await page.waitForTimeout(500);
    assert.equal(await offer.count(), 0);
    await page.evaluate(() => { window.appState.stores.all = [{ id: 'recStore', fields: { Name: 'Shop', PublishPermission: ['recMe'] } }]; window.appState.ui.activeShopId = 'recStore'; });
    await write('Come along');
    await offer.waitFor();
    await shot('offer');
    assert.equal(publishes.length, 0, 'nothing public yet');
    await offer.getByRole('button', { name: 'Not now' }).click();
    assert.equal(await offer.count(), 0);
    await write('Come along!');
    await offer.getByRole('button', { name: 'Update the public listing' }).click();
    await offer.getByText('The public listing is up to date.').waitFor();
    assert.equal(publishes.length, 1);
    assert.match(publishes[0].url, /recEvent0000001$/);
    const { fields } = publishes[0];
    assert.equal(fields.Description, 'Come along!');
    assert.equal(fields.Date, '2027-06-05');
    assert.equal(fields.Start_time, null);
    // Taken down: updating it would bring it back, so it isn't offered.
    status = 'Unavailable';
    await write('Once more');
    await page.waitForTimeout(500);
    assert.equal(await offer.count(), 0);
    await done();
}

async function guest(browser, options, who) {
    const { page, done } = await open(browser, { who, options });
    await page.evaluate(async () => {
        window.appState.eventDetails.combined.set('goals', 'Bring **food**\n\n- one');
        (await import('/utils/planStateSync.js')).syncPlanStateImmediate('test', 'detailsChanged');
    });
    assert.equal(await notes(page).locator('strong').innerText(), 'food');
    assert.equal(await page.locator('.event-edit-btn').count(), 0);
    await notes(page).locator('.detail-content').click();
    await date(page).locator('.detail-content').click();
    assert.equal(await page.locator('.event-editor').count(), 0);
    await done();
}

(async () => {
    const browser = await chromium.launch();
    const computer = { viewport: { width: 1280, height: 900 } };
    const phone = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
    try {
        await Promise.all([description(browser, computer), schedule(browser, computer), published(browser, computer)]);
        await Promise.all([description(browser, phone), schedule(browser, phone), guest(browser, computer, 'visitor'), guest(browser, phone, 'guest')]);
    } finally { await browser.close(); }
    console.log('header editing: ok');
})().catch(error => { console.error(error); process.exit(1); });
