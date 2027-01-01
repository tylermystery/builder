// Run against Netlify dev on :8889. All task reads and writes use fixture data.
const { chromium } = require(process.env.WORKSPACE_PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
(async () => {
    const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const html = fs.readFileSync('index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    const newTaskId = 'recNewTask1111111';
    const manualId = 'manual-presentation-123';
    const itemLinks = new Map();
    let tasks = [
        { id: 'saved-a', fields: { Name: 'Previously saved item task', ProjectId: ['plan-a'], LinkedItem: ['recItemA'], Status: 'pending' } },
        { id: 'saved-b', fields: { Name: 'Another item task', ProjectId: ['plan-a'], LinkedItem: ['recItemB'], Status: 'completed' } },
        { id: 'plan-task', fields: { Name: 'Plan-wide task', ProjectId: ['plan-a'], Status: 'in_progress' } }
    ];
    let failTaskReads = false;
    let failMessages = false;
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        const request = route.request();
        const isData = url.pathname.startsWith('/api/airtable-data/');
        if (url.hostname === 'localhost' && !isData) {
            if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
            if (url.pathname === '/api/task-archives') return route.fulfill({ json: { archived: [], itemLinks: Object.fromEntries(itemLinks) } });
            if (url.pathname === '/api/plan-write') {
                const { table, record, data } = request.postDataJSON();
                if (table !== 'Tasks') return route.fulfill({ json: {} });
                if (request.method() === 'DELETE') {
                    tasks = tasks.filter(task => task.id !== record);
                    itemLinks.delete(record);
                    return route.fulfill({ json: { deleted: true, id: record } });
                }
                const fields = data.fields;
                const itemId = fields.LinkedItem?.[0];
                const task = record ? tasks.find(task => task.id === record) : { id: newTaskId, fields: {} };
                if (itemId === manualId) {
                    itemLinks.set(task.id, itemId);
                    fields.LinkedItem = [];
                } else if (Object.hasOwn(fields, 'LinkedItem')) itemLinks.delete(task.id);
                task.fields = { ...task.fields, ...fields };
                if (!record) tasks.push(task);
                return route.fulfill({ json: itemLinks.has(task.id)
                    ? { ...task, fields: { ...task.fields, LinkedItem: [itemLinks.get(task.id)] } } : task });
            }
            return route.continue();
        }
        if (isData) {
            if (url.pathname.includes('/Tasks')) {
                if (request.method() === 'GET') {
                    if (failTaskReads) return route.fulfill({ status: 503, json: {} });
                    return route.fulfill({ json: { records: tasks } });
                }
                return route.abort();
            }
            if (failMessages && url.pathname.includes('/Messages')) return route.fulfill({ status: 503, json: {} });
            return route.fulfill({ json: { records: [] } });
        }
        return route.abort();
    });
    async function openFixture() {
        await page.goto('http://localhost:8889/');
        await page.evaluate(async manualId => {
            const { state } = await import('/state.js');
            state.session.id = 'plan-a';
            state.session.isOwned = true;
            state.session.user = { isAuthenticated: true };
            state.cart.lockedItems = new Map([['recItemA', {}], ['recItemB', {}]]);
            state.cart.items = new Map([[manualId, {}]]);
            state.records.all = [
                { id: 'recItemA', fields: { Name: 'Item A' } },
                { id: 'recItemB', fields: { Name: 'Item B' } },
                { id: manualId, fields: { Name: 'Manual item' } }
            ];
            await import('/chat.js');
            (await import('/components/collab/collabControl.js')).initCollabControl();
            const panel = await import('/components/unifiedChatPanel.js');
            await panel.openUCPWorkspaceTab('tasks');
        }, manualId);
    }
    async function organizeTask(itemId, name) {
        await page.locator(`.ucp-task-card[data-task-id="${newTaskId}"] .task-line-name`).click();
        if (name) await page.locator('#task-name').fill(name);
        await page.getByLabel('Organize', { exact: true }).selectOption(itemId);
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
        await page.locator('#task-modal-overlay').waitFor({ state: 'detached' });
    }
    const cards = page.locator('.ucp-task-card');
    await openFixture();
    await cards.first().waitFor();
    assert.equal(await cards.count(), 3, 'Saved tasks load before any create/edit action');
    await page.selectOption('#ucp-attach-select', 'recItemA');
    assert.equal(await cards.count(), 1);
    assert.match(await cards.first().innerText(), /Previously saved item task/);
    await page.evaluate(async () => {
        const api = await import('/api.js');
        await api.createTask('plan-a', { Name: 'New item task', LinkedItem: 'recItemA' });
    });
    assert.equal(await cards.count(), 2, 'Task creation refreshes the selected item immediately');
    await organizeTask('recItemB', 'Renamed task');
    assert.equal(await cards.count(), 1, 'Moving a task updates its item scope');
    await page.selectOption('#ucp-attach-select', 'recItemB');
    assert.equal(await cards.count(), 2);
    assert.match(await page.locator(`.ucp-task-card[data-task-id="${newTaskId}"]`).innerText(), /Renamed task/);
    await organizeTask(manualId);
    assert.equal(await cards.count(), 1, 'Moving to a custom item removes the task from the catalog item');
    await page.selectOption('#ucp-attach-select', '');
    assert.equal(await cards.count(), 4);
    await openFixture();
    await cards.first().waitFor();
    assert.equal(await cards.count(), 4, 'All persisted tasks survive page reload');
    await page.selectOption('#ucp-attach-select', manualId);
    assert.equal(await cards.count(), 1, 'The task stays on the custom item after reloading');
    await organizeTask('');
    assert.equal(await cards.count(), 0, 'Removing the association makes the task plan-wide');
    await page.selectOption('#ucp-attach-select', '');
    await page.evaluate(async taskId => { const api = await import('/api.js'); await api.deleteTask(taskId); }, newTaskId);
    assert.equal(await cards.count(), 3, 'Deleted tasks disappear immediately');
    // Conversation failures must not prevent an independent task load.
    failMessages = true;
    await openFixture();
    await cards.first().waitFor();
    assert.equal(await cards.count(), 3);
    failTaskReads = true;
    await openFixture();
    await page.getByRole('button', { name: 'Retry', exact: true }).waitFor();
    failTaskReads = false;
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await cards.first().waitFor();
    assert.equal(await cards.count(), 3, 'Retry restores saved tasks');
    assert.deepEqual(pageErrors, []);
    console.log('Passed Tasks tab loading, catalog and custom item reassignment, reload, unlinking, deletion, and retry browser checks.');
    await browser.close();
})().catch(error => { console.error(error.message); process.exit(1); });
