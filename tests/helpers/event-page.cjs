// The event page with fixture data, as its host, a signed-in guest or a visitor. Nothing leaves the
// machine: other addresses are refused, and Stripe is a stand-in that notes what it is asked.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const SHOTS = process.env.GUEST_SHOTS;

const STRIPE = `window.stripeCalls = []; window.Stripe = key => ({
    elements(options) {
        window.stripeCalls.push({ key, ...options });
        return {
            create: () => ({ on(name, fn) { if (name === 'ready') setTimeout(fn, 0); if (name === 'change') window.choosePayment = type => fn({ value: { type } }); },
                mount(place) { document.querySelector(place).innerHTML = '<div style="padding:14px;border:1px solid #b9b9c4;border-radius:10px">Card number</div>'; } }),
            update(options) { window.stripeCalls.at(-1).amount = options.amount; }, submit: async () => ({})
        };
    },
    async confirmPayment(options) { window.confirmed = { clientSecret: options.clientSecret, ...options.confirmParams }; return window.declined ? { error: { message: window.declined } } : {}; }
});`;

async function open(browser, { who, options, guestPage = null, rsvps = false, tickets = null, address = '', stored = {}, answers = null, invitees = [], people = [], before = null, folded = false }) {
    const context = await browser.newContext(options);
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const saves = [];
    const sent = [];
    const setting = { open: rsvps };
    const html = fs.readFileSync('index.html', 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.hostname === 'js.stripe.com') return route.fulfill({ contentType: 'text/javascript', body: STRIPE });
        if (url.hostname !== 'localhost') return route.abort();
        if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
        if (url.pathname === '/api/plan-write') {
            const body = route.request().postDataJSON();
            saves.push(body);
            return route.fulfill({ json: { id: 'recPlanA', fields: body.data?.fields || {} } });
        }
        if (url.pathname.startsWith('/api/airtable-data/')) return route.fulfill({ json: { records: [] } });
        if (url.pathname === '/api/task-archives') return route.fulfill({ json: { archived: [], itemLinks: {} } });
        if (url.pathname === '/api/plan-rsvp') {
            if (route.request().method() === 'PUT') setting.open = route.request().postDataJSON().open;
            if (answers && route.request().method() === 'POST') {
                const { response, partySize } = route.request().postDataJSON();
                const at = answers.findIndex(answer => answer.userId === 'recMe');
                if (at >= 0) answers.splice(at, 1);
                if (response) answers.push({ userId: 'recMe', name: 'Me', response, partySize });
            }
            const counts = { yes: 0, maybe: 0, no: 0 };
            for (const { response, partySize } of answers || []) counts[response] += partySize;
            const mine = who !== 'visitor' && answers?.find(answer => answer.userId === 'recMe');
            return route.fulfill({ json: { open: setting.open, canManage: who === 'host', counts, mine: mine || null, responses: who === 'visitor' ? [] : answers || [] } });
        }
        if (url.pathname === '/api/event-tickets') {
            const body = route.request().method() === 'POST' ? route.request().postDataJSON() : null;
            if (body) sent.push(body);
            const [status, json] = tickets ? tickets(body, route.request().headers()) : [200, { onSale: false, closed: false, left: null, price: null, card: null, direct: [], terms: '', mine: [] }];
            return route.fulfill({ status, json });
        }
        if (url.pathname === '/api/plan-access') return route.fulfill({ json: { role: who === 'host' ? 'owner' : 'guest', canManage: who === 'host', guests: ['recMe'], members: ['recHost', 'recMe'], shared: [] } });
        if (url.pathname === '/api/plan-email-invites') return route.fulfill({ json: { invitees } });
        if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) return route.fulfill({ json: {} });
        return route.continue();
    });
    await before?.(page);
    await page.addInitScript(values => Object.entries(values).forEach(([key, value]) => localStorage.setItem(key, JSON.stringify(value))), stored);
    await page.goto(`http://localhost:8889/${address}`);
    await page.evaluate(async ({ role, guestPage, people }) => {
        document.getElementById('loading-message').hidden = true;
        document.getElementById('boot-skeleton')?.remove();
        document.querySelectorAll('link[as="style"]').forEach(l => { l.rel = 'stylesheet'; });
        if (role !== 'visitor') localStorage.setItem('jwt', 'fixture');
        await import('/chat.js');
        const { state, invalidateRecordsIndex } = await import('/state.js');
        window.appState = state;
        state.ui.isInitializing = false;
        const planRole = await import('/utils/planRole.js');
        Object.assign(state.session, {
            id: 'recPlanA', isOwned: role === 'host', loadedCollaborators: ['recHost'], userProfiles: new Map([['recHost', 'Host'], ...people]), reactions: new Map(),
            user: { id: role === 'visitor' ? 'temp' : 'recMe', name: role === 'visitor' ? '' : 'Me', isAuthenticated: role !== 'visitor' },
            completedItems: new Set(), archivedItems: new Set(), goalItems: new Set(), planItemOrder: ['recA', 'recB', 'recC'], relatedGroups: [], guestPage
        });
        state.permissions = { ...state.permissions, currentRole: role === 'host' ? 'Owner' : 'viewer', isLoading: false };
        state.eventDetails.combined.set('eventName', 'Garden party').set('date', '2027-06-05T12:00:00').set('guestCount', '40');
        state.cart.lockedItems = new Map([['recA', { quantity: 20 }], ['recB', { quantity: 1 }], ['recC', { quantity: 1 }]]);
        const names = { recA: ['Giant games', 30, 'Per Guest'], recB: ['Rose garden', 900, 'Flat'], recC: ['Security team', 500, 'Flat'] };
        state.records.all = Object.entries(names).map(([id, [Name, Price, type]]) => ({ id, fields: { Name, Description: 'Fixture.', Price, 'Pricing Type': type, 'Item Type': 'Bookable Item' } }));
        state.tasks.byProject.set('recPlanA', []);
        invalidateRecordsIndex();
        planRole.initPlanRole();
        (await import('/components/collab/planStatusControl.js')).initPlanStatusControl();
        const presentation = await import('/components/presentation.js');
        const sync = await import('/components/planSync.js');
        sync.initializePlanSync();
        presentation.setupPresentationEventListeners();
        await presentation.showPresentationView();
        await planRole.loadPlanRole('recPlanA');
        planRole.showPlanRole();
    }, { role: who, guestPage, people });
    // Hosts start with the details folded (plan-top.browser.cjs); most tests are about what is in them.
    if (who === 'host' && !folded) await page.evaluate(async () => (await import('/components/presentation/headerGlance.js')).openHeader());
    const name = `${who}-${options.isMobile ? 'phone' : 'computer'}`;
    const shot = async part => { if (SHOTS) { await page.waitForTimeout(400); await page.screenshot({ path: `${SHOTS}/${name}-${part}.png` }); } };
    return { page, context, saves, sent, setting, shot, done: async () => { assert.deepEqual(errors, []); await context.close(); console.log(`${name}: ok`); } };
}

module.exports = { open };
