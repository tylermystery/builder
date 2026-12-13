const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { activePaymentEntries } = require('../utils/paymentHistory.mjs');
const { combinedPackageCents, getPlanLineTotal, remainingCents } = require('../utils/planPackageTotals.mjs');

function loadModule(path, globals) {
    const source = fs.readFileSync(path, 'utf8')
        .replace(/^import .*;\n/gm, '')
        .replace(/^export /gm, '');
    const context = vm.createContext({ console: { log() {}, warn() {} },
        COLLAB_REACTIONS: ['🚀', '🔥'], EMOJI_REACTIONS: ['🚀', '🔥'], registerCollabKind() {}, collabSupHTML: () => '', emojiUsersToMap: () => new Map(), ...globals });
    vm.runInContext(source, context);
    return code => vm.runInContext(code, context);
}
function element() {
    return {
        style: {}, value: '', children: [], classList: { add() {} },
        appendChild(child) { this.children.push(child); },
        set innerHTML(value) { this.html = value; this.children = []; },
        get innerHTML() { return this.html; }
    };
}

test('the shared Plan Options menu exposes linking for a signed-in saved plan before ownership is resolved', () => {
    const link = element();
    const dropdown = { querySelector: () => null };
    const state = { session: { id: 'recSaved111111111', user: { isAuthenticated: true, id: 'recUser1111111111' } } };
    const run = loadModule('components/sidebar.js', {
        state,
        document: { getElementById: id => ({ 'share-menu-dropdown': dropdown, 'plan-link-package-btn': link })[id] }
    });
    run('updatePlanManageMenu()');
    assert.equal(link.style.display, '');
    state.session.id = null;
    run('updatePlanManageMenu()');
    assert.equal(link.style.display, 'none');
});

test('plan panel and presentation header price fractional quantities without rounding up to one', () => {
    const elements = Object.fromEntries([
        'subtotal-cost', 'amount-paid-cost', 'total-cost', 'presentation-header-total',
        '.amount-paid-row', '.total-divider'
    ].map(id => [id, element()]));
    const state = {
        cart: { lockedItems: new Map() },
        session: { id: 'recParentPlan', user: {} }
    };
    let bundleBalance;
    const globals = {
        state,
        getRecordById: () => ({ fields: { Price: 80 } }),
        getRecordPrice: () => 80,
        getPlanLineTotal,
        remainingCents,
        setCurrentPlanBalance: (id, cents) => { bundleBalance = { id, cents }; },
        backgroundEngine: {},
        activePaymentEntries,
        buildGoalBucket: () => ({}),
        calculateRecommendationScore: () => 0,
        updateMobileSummaryBar() {},
        document: {
            getElementById: id => elements[id],
            querySelector: selector => elements[selector],
            body: element()
        }
    };
    const sidebar = loadModule('components/sidebar.js', globals);
    const header = loadModule('components/presentation/headerSummary.js', globals);

    for (const { quantity, paid, subtotal, total } of [
        { quantity: 0.5, paid: 0, subtotal: '$40.00', total: '$40.00' },
        { quantity: '0.25', paid: 5, subtotal: '$20.00', total: '$15.00' },
        { quantity: 1.5, paid: 0, subtotal: '$120.00', total: '$120.00' },
        { quantity: 2, paid: 0, subtotal: '$160.00', total: '$160.00' },
        { quantity: undefined, paid: 0, subtotal: '$80.00', total: '$80.00' }
    ]) {
        state.cart.lockedItems.set('item', { quantity });
        state.session.user.amountReceived = paid;
        sidebar('updateTotalCost()');
        header('updatePresentationHeaderTotal()');
        assert.equal(elements['subtotal-cost'].textContent, subtotal);
        assert.equal(elements['total-cost'].textContent, total);
        assert.equal(elements['presentation-header-total'].textContent, paid ? `${total} due` : subtotal);
        assert.deepEqual(bundleBalance, { id: 'recParentPlan', cents: Number(total.slice(1)) * 100 });
    }
});

test('presentation totals include linked balances without increasing the parent checkout amount', () => {
    const state = {
        cart: { lockedItems: new Map([['item', { quantity: 1 }]]) },
        session: { id: 'parent', user: { amountReceived: 10 } }
    };
    const checkout = element();
    const total = { parentElement: { classList: { toggle() {} } } };
    const packages = loadModule('components/presentation/planPackages.js', { state, combinedPackageCents });
    packages("view = { id: 'parent', packages: [{ dueCents: 2250 }, { dueCents: 1500 }] }");
    const bundleTotalSetter = packages('(node) => { total = node; }');
    bundleTotalSetter(total);
    const header = loadModule('components/presentation/headerSummary.js', {
        state, getRecordById: () => ({ fields: { Price: 60 } }), getPlanLineTotal, remainingCents,
        setCurrentPlanBalance: packages('setCurrentPlanBalance'), document: { getElementById: () => checkout }
    });

    header('updatePresentationHeaderTotal()');
    assert.equal(total.hidden, false);
    assert.equal(total.textContent, 'Plan total: $87.50 due');
    assert.equal(checkout.textContent, '$50.00 due');

    packages('view.stale = true; updateBalance()');
    assert.equal(total.textContent, 'Plan total unavailable');
    assert.equal(checkout.textContent, '$50.00 due');
});

test('a presentation with only a linked package shows that card instead of the empty board', async () => {
    const pack = { id: 'link', name: 'Weekend itinerary' };
    const state = { session: { id: 'parent' }, cart: { items: new Map(), lockedItems: new Map() } };
    const grid = element();
    let renderedPackage;
    Object.assign(grid, {
        closest: () => null, contains: () => false, setAttribute() {},
        querySelectorAll: selector => selector === 'template[data-bundle-slot]' && grid.html.includes('data-bundle-slot="0"')
            ? [{ dataset: { bundleSlot: '0' }, replaceWith: card => { renderedPackage = card; } }] : []
    });
    const run = loadModule('components/presentation/itemRendering.js', {
        state, grid, document: { getElementById: () => null }, sessionStorage: { getItem: () => 'true' },
        initCollabBoardToggle() {}, isCollabBoardToggled: () => false, renderCollabBoard: () => assert.fail('Plan is not empty'),
        getPlanPackages: () => [pack], createPlanPackageCard: bundle => bundle,
        requestAnimationFrame() {}
    });
    run('init({ getState: () => state, getItineraryItemsListEl: () => grid, onAfterRenderAllItems() {} })');
    await run('renderAllItems()');
    assert.equal(renderedPackage, pack);
    assert.equal(state.cart.lockedItems.size, 0);
});

function chatHarness() {
    const select = element();
    const state = {
        session: { id: 'plan-a' }, cart: { lockedItems: new Map([['a', {}], ['b', {}]]), items: new Map() },
        tasks: { byProject: new Map([['plan-a', [
            { id: 'task-a', fields: { LinkedItem: ['a'], Status: 'pending' } },
            { id: 'task-b', fields: { LinkedItem: ['b'], Status: 'completed' } },
            { id: 'plan-task', fields: { Status: 'pending' } }
        ]]]) }
    };
    const run = loadModule('components/unifiedChatPanel.js', {
        getProjectTaskLoadState: () => ({ loading: false }),
        state, getRecordById: id => ({ fields: { Name: id } }),
        document: {
            getElementById: id => id === 'ucp-attach-select' ? select : null,
            createElement: element, body: { classList: { contains: () => true } }
        }
    });
    return { run, state, select };
}

test('item scope filters threads, retains replies, restores plan-wide, and survives repopulation', () => {
    const { run, select } = chatHarness();
    run("setUCPItemScope('a')");
    assert.equal(select.value, 'a');
    assert.equal(run("messageMatchesScope({componentId:'b', replies:[]})"), false);
    assert.equal(run("messageMatchesScope({componentId:'a', replies:[{componentId:'b'}]})"), true);
    assert.equal(run("messageMatchesScope({componentId:null, replies:[{componentId:'a'}]})"), true);
    run('populateAttachSelect()');
    assert.equal(select.value, 'a');
    run('setUCPItemScope(null)');
    assert.equal(run("messageMatchesScope({componentId:'b'})"), true);
});

test('removed items and plan changes clear the local selection without changing stream focus', () => {
    const { run, state, select } = chatHarness();
    state.stream = { focusItemId: 'broadcast-topic' };
    run("setUCPItemScope('a')");
    state.cart.lockedItems.delete('a');
    run('populateAttachSelect()');
    assert.equal(select.value, '');
    run("setUCPItemScope('b')");
    state.session.id = 'plan-b';
    run('populateAttachSelect()');
    assert.equal(select.value, '');
    assert.equal(state.stream.focusItemId, 'broadcast-topic');
});

test('tasks use the same scope and plan-wide includes unlinked tasks', () => {
    const { run } = chatHarness();
    run('createTaskTabCard = task => task; globalThis.container = {children:[], appendChild(child){this.children.push(child)}}');
    run("setUCPItemScope('a'); renderTasksTab(container)");
    assert.match(run('container.children[0].innerHTML'), /<strong>1<\/strong> total/);
    assert.equal(run('container.children[1].children[1].id'), 'task-a');
    run('setUCPItemScope(null); container.children = []; renderTasksTab(container)');
    assert.match(run('container.children[0].innerHTML'), /<strong>3<\/strong> total/);
});

test('detail layout measures either or both rails and releases insets on narrow screens', () => {
    let update;
    const widths = new Map();
    const classes = new Set();
    const panel = width => ({ classList: { contains: name => classes.has(name) }, getBoundingClientRect: () => ({ width }) });
    const panels = { 'detail-modal-overlay': {}, 'wtf-plans-panel': panel(360), 'forum-panel': panel(495), 'unified-chat-panel': panel(380) };
    const bodyClasses = new Set();
    const window = { innerWidth: 1400, addEventListener() {} };
    const run = loadModule('utils/detailModalLayout.js', {
        window,
        MutationObserver: class { constructor(fn) { update = fn; } observe() {} },
        ResizeObserver: class { observe() {} },
        document: { getElementById: id => panels[id], body: { classList: { contains: name => bodyClasses.has(name) } },
            documentElement: { style: { setProperty: (name, value) => widths.set(name, value) } } }
    });
    run('initializeDetailModalLayout()');
    assert.equal(widths.get('--detail-left-inset'), '0px');
    assert.equal(widths.get('--detail-right-inset'), '0px');
    bodyClasses.add('ucp-panel-open'); update();
    assert.equal(widths.get('--detail-right-inset'), '380px');
    classes.add('open'); update();
    assert.equal(widths.get('--detail-left-inset'), '360px');
    assert.equal(widths.get('--detail-right-inset'), '495px');
    bodyClasses.clear(); classes.clear(); update();
    assert.equal(widths.get('--detail-right-inset'), '0px');
    classes.add('open'); window.innerWidth = 768; update();
    assert.equal(widths.get('--detail-left-inset'), '0px');
    assert.equal(widths.get('--detail-right-inset'), '0px');
});

test('chat Open view hides resolved threads and threads whose task is done', () => {
    const state = {
        session: { id: 'plan-a' }, cart: { lockedItems: new Map(), items: new Map() },
        eventDetails: { combined: new Map([['_commentTaskLinks', { m2: 't-done', m3: 't-open', m5: 't-moved' }]]) },
        tasks: { all: new Map([
            ['t-done', { fields: { ProjectId: ['plan-a'], Status: 'completed' } }],
            ['t-open', { fields: { ProjectId: ['plan-a'], Status: 'pending' } }],
            ['t-moved', { fields: { ProjectId: ['plan-b'], Status: 'completed' } }]
        ]), byProject: new Map() }
    };
    const run = loadModule('components/unifiedChatPanel.js', {
        state, getRecordById: () => null, isThreadResolved: id => id === 'm1',
        getTaskInProject: loadModule('utils/projectTasks.js', { state })('getTaskInProject'),
        document: { getElementById: () => null, createElement: element, body: { classList: { contains: () => true } } }
    });
    assert.equal(run("isThreadDone({ id: 'm1' })"), true);   // resolved
    assert.equal(run("isThreadDone({ id: 'm2' })"), true);   // its task is complete
    assert.equal(run("isThreadDone({ id: 'm3' })"), false);  // its task is still open
    assert.equal(run("isThreadDone({ id: 'm4' })"), false);  // plain open chat
    assert.equal(run("isThreadDone({ id: 'm5' })"), false);
});
