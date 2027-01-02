const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { packageDiscounts, applyDiscount } = require('../utils/packageInstances.mjs');
const { activePaymentEntries, balanceChange } = require('../utils/paymentHistory.mjs');
const { balanceText, getPlanLineTotal, remainingCents } = require('../utils/planPackageTotals.mjs');

function loadModule(path, globals) {
    const source = fs.readFileSync(path, 'utf8')
        .replace(/^import .*;\n/gm, '')
        .replace(/^export /gm, '');
    const context = vm.createContext({ console: { log() {}, warn() {} },
        COLLAB_REACTIONS: ['🚀', '🔥'], priorityRank: () => 0, EMOJI_REACTIONS: ['🚀', '🔥'], registerCollabKind() {}, registerTaskCollab() {}, stopSelecting() {}, isSelecting: () => false, initChatSelection() {}, nestedTasks: () => new Map(), taskNameFor: text => text, isVisibleToGuests: () => false, markPicked() {}, createPickButton: () => element(), canWritePrivately: () => false, getPrivateConversations: () => [], getPlanPrivateMessages: () => [], isPlanGuest: () => false, cannotEditPlan: () => false, guestVisibilityBadge: () => null, guestSharingAction: () => null, audienceNote: () => '', window: { addEventListener() {}, dispatchEvent() {} }, document: { addEventListener() {} }, CustomEvent: class {}, getLinkedPlanBalance: () => ({ cents: 0, count: 0, known: true }), collabSupHTML: () => '', emojiUsersToMap: () => new Map(), ...globals });
    vm.runInContext(source, context);
    return code => vm.runInContext(code, context);
}
function element() {
    return {
        style: {}, value: '', children: [], classList: { add() {} },
        setAttribute() {}, querySelectorAll: () => [],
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
    let linked = { cents: 0, count: 0, known: true };
    const globals = {
        state, applyDiscount, openPlanDiscounts: () => packageDiscounts(state.cart.lockedItems),
        getRecordById: () => ({ fields: { Price: 80 } }),
        getRecordPrice: () => 80,
        isCostHidden: () => false,
        isTicketedPlan: () => false,
        getPlanLineTotal,
        remainingCents,
        balanceText,
        getLinkedPlanBalance: () => linked,
        balanceChange,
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
    }

    state.cart.lockedItems.set('item', { quantity: 1 });
    state.session.user.amountReceived = 130;
    sidebar('updateTotalCost()');
    header('updatePresentationHeaderTotal()');
    assert.equal(elements['total-cost'].textContent, '$50.00 credit');
    assert.equal(elements['presentation-header-total'].textContent, '$50.00 credit');

    // Confirmed linked plans are part of the same total everywhere, and credit on them lowers it.
    state.session.user.amountReceived = 30;
    for (const [cents, total] of [[2500, '$75.00'], [-1000, '$40.00'], [-9000, '$40.00 credit']]) {
        linked = { cents, count: 1, known: true };
        sidebar('updateTotalCost()');
        header('updatePresentationHeaderTotal()');
        assert.equal(elements['total-cost'].textContent, total);
        assert.equal(elements['presentation-header-total'].textContent, cents === -9000 ? total : `${total} due`);
    }
    linked = { cents: 0, count: 0, known: true };
    state.session.user.amountReceived = 130;

    // Until every item has loaded, a plan only looks overpaid.
    globals.getRecordById = () => null;
    const loading = [loadModule('components/sidebar.js', globals), loadModule('components/presentation/headerSummary.js', globals)];
    loading[0]('updateTotalCost()');
    loading[1]('updatePresentationHeaderTotal()');
    assert.equal(elements['total-cost'].textContent, '—');
    assert.equal(elements['presentation-header-total'].textContent, '');

    // Money on a plan with nothing in it yet is a credit too.
    state.cart.lockedItems.clear();
    header('updatePresentationHeaderTotal()');
    assert.equal(elements['presentation-header-total'].textContent, '$130.00 credit');
});

test('only confirmed linked plans paid here are in the total, and others are shown beside it', () => {
    let saved;
    const state = { session: { id: 'parent' } };
    const run = loadModule('components/presentation/planPackages.js', {
        state, formatCents: cents => Number.isSafeInteger(cents) ? `$${(cents / 100).toFixed(2)}` : null,
        getLinkedPlanBalance: () => saved || {}, setLinkedPlanBalance: (id, balance) => { saved = balance; }, wireStatusControl() {}
    });
    const total = {};
    run('(node) => { total = node; }')(total);
    run(`view = { id: 'parent', linkedDueCents: 3750, packages: [
        { counts: true, dueCents: 3750 }, { counts: false, dueCents: 900 }, { counts: true, separate: 'store', dueCents: 1500 }] }`);
    run('updateBalance()');
    assert.deepEqual({ ...saved }, { cents: 3750, count: 1, known: true });
    assert.equal(total.textContent, 'Paid separately: $15.00 due');
    run('view.stale = true; updateBalance()');
    assert.equal(saved.known, false);
    run("view.stale = false; view.packages = [{ counts: false, dueCents: 900 }]; view.linkedDueCents = 0; updateBalance()");
    assert.deepEqual([saved.count, saved.known, total.hidden], [0, true, true]);
});

test('a presentation with only a linked package shows that card instead of the empty board', async () => {
    const pack = { id: 'link', name: 'Weekend itinerary' };
    const state = { session: { id: 'parent' }, cart: { items: new Map(), lockedItems: new Map() }, eventDetails: { combined: new Map() } };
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
        getPlanPackages: () => [pack], getPackageInstances: () => [], packageOfItem: () => null, createPlanPackageCard: bundle => bundle,
        requestAnimationFrame() {}, startOrder: () => Infinity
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
        state, getRecordById: id => ({ fields: { Name: id } }), TASK_WORDS: { pending: 'To do', in_progress: 'In progress', blocked: 'Needs attention', completed: 'Done' },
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

test('chat Open view hides resolved threads and threads that became a task', () => {
    const load = { loaded: true };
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
        getTaskInProject: loadModule('utils/projectTasks.js', { state })('getTaskInProject'), getProjectTaskLoadState: () => load,
        document: { getElementById: () => null, createElement: element, body: { classList: { contains: () => true } } }
    });
    const isOpen = id => run(`isThreadOpen({ id: '${id}' })`);
    assert.equal(isOpen('m1'), false); // resolved
    assert.equal(isOpen('m2'), false); // its task is complete
    assert.equal(isOpen('m3'), false); // its task is still open
    assert.equal(isOpen('m4'), true);  // plain open chat
    assert.equal(isOpen('m5'), true);  // its task is gone from this plan
    load.loaded = false;
    assert.equal(isOpen('m5'), false); // not known yet: don't show it only to take it away
});

test('item chat shows linked community comments once and All restores hidden community content', () => {
    const container = element();
    const select = { options: ['open', 'all', 'toggle-community', 'filtered-all'].map(value => ({ value })) };
    const record = { id: 'item-a', fields: { Name: 'Item A' } };
    const at = '2026-12-10T12:00:00Z';
    const comments = [
        { id: 1, parentId: null, linkedMessageId: 'own-message', author: 'A', text: 'Published text', at },
        { id: 2, parentId: 1, author: 'B', text: 'Public reply', at },
        { id: 3, parentId: null, linkedMessageId: 'different-plan', author: 'C', text: 'Another plan shared this', at }
    ];
    const run = loadModule('components/unifiedChatPanel.js', {
        state: { session: { id: 'plan-a' }, eventDetails: { combined: new Map() } },
        document: {
            getElementById: id => ({ 'ucp-content': container, 'ucp-view-select': select })[id],
            createElement: () => ({ ...element(), dataset: {}, setAttribute() {}, addEventListener() {}, querySelector: () => null, get childElementCount() { return this.children.length; } })
        },
        getRecordById: () => record,
        profileIconHTML: () => '',
        communityCommentsForRecord: () => comments,
        isOwnCommunityComment: () => false,
        findSharedComment: (_recordId, id) => comments.find(comment => comment.linkedMessageId === id),
        getOpenConversationCounts: () => ({ byItem: new Map() }),
        getTaskInProject: () => null,
        getResolvedThreads: () => ({}),
        messageTags: () => '', withMentions: (text, format) => format(text), buildThreadBell: () => null, seesPlanNotices: () => false, markReadOnScreen: () => {}
    });
    run(`
        selectedItemId = 'item-a';
        scopeSessionId = messagesSessionId = 'plan-a';
        ucpMessages = [{ id: 'own-message', componentId: 'item-a', senderName: 'A',
            content: 'Plan text', timestamp: '${at}' }];
        updateUCPTabLabels = updateScopeChip = () => {};
        prependPanelTop = () => syncViewSelect();
        buildSourceFilter = () => ({ className: 'source-filter' });
        getCurrentUser = () => ({ id: 'reader' });
        createTaskLinkBadge = () => null;
        createActionsRow = () => ({});
        isThreadResolved = () => false;
        escapeHtml = text => text;
        chatView = 'open';
        renderContent();
    `);
    const communityRows = () => container.children.filter(child => child.className === 'ucp-msg ucp-msg-community');
    const planRow = () => container.children.find(child => child.dataset?.messageId === 'own-message');
    const hasChild = (row, className) => row.children.some(child => child.className === className);

    assert.equal(communityRows().length, 1);
    assert.match(communityRows()[0].innerHTML, /Another plan shared this/);
    assert.equal(hasChild(planRow(), 'ucp-shared-badge'), true);
    assert.equal(hasChild(planRow(), 'ucp-community-reply'), true);

    run("isThreadResolved = () => true; renderContent();");
    assert.equal(planRow(), undefined);
    assert.equal(communityRows().length, 2);
    assert.match(communityRows()[0].innerHTML, /Published text/);
    assert.equal(hasChild(communityRows()[0], 'ucp-community-reply'), true);

    run("setPanelView('all'); setPanelView('toggle-community');");
    assert.equal(communityRows().length, 0);
    assert.equal(hasChild(planRow(), 'ucp-shared-badge'), false);
    assert.equal(hasChild(planRow(), 'ucp-community-reply'), false);
    assert.equal(select.value, 'filtered-all');
    assert.equal(select.options.find(option => option.value === 'toggle-community').textContent, 'Show community');

    run("setPanelView('all');");
    assert.equal(select.value, 'all');
    assert.equal(communityRows().length, 1);
    assert.equal(hasChild(planRow(), 'ucp-shared-badge'), true);

    run("sourceFilter = 'community'; renderContent();");
    assert.equal(planRow(), undefined);
    assert.equal(communityRows().length, 2);
});
