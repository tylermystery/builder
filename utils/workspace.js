import { initializeDetailModalLayout } from './detailModalLayout.js';

let initialized = false;
// A surface can be foregrounded on small screens without changing rail open state.
export function activateWorkspaceSurface(surface) {
    if (document.body.dataset.workspaceSurface === surface) return;
    document.body.dataset.workspaceSurface = surface;
    document.dispatchEvent(new CustomEvent('workspace-surface-changed', { detail: { surface } }));
}

export function initializeWorkspace(actions) {
    if (initialized) return;
    const controls = document.getElementById('main-header');
    if (!controls) return;
    initialized = true;
    document.body.classList.add('workspace-ready');
    initializeDetailModalLayout();
    const byId = id => document.getElementById(id);
    const left = byId('wtf-plans-panel');
    const forum = byId('forum-panel');
    const chat = byId('unified-chat-panel');
    const detail = byId('detail-modal-overlay');
    const leftToggle = byId('hamburger-menu-btn');
    const title = byId('main-shop-title');
    const rightToggle = byId('chat-toggle-button');
    const isLeftOpen = () => left?.classList.contains('open');
    const isRightOpen = () => document.body.classList.contains('ucp-panel-open') || forum?.classList.contains('open');
    let previousLeft = isLeftOpen();
    let previousRight = isRightOpen();
    let previousDetail = detail?.classList.contains('active');
    let lastSurface = 'center';
    let centerFocus = null;
    let switching = false;
    let updating = false;
    // True while the last layout is being restored: rails reopen behind the center, so
    // on small screens they never cover the page while their contents load.
    let restoring = false;
    let userActed = false;
    // Anything the person does takes over from the restored layout.
    const noteUserAction = () => { userActed = true; restoring = false; };
    const focusControl = node => node?.focus({ preventScroll: true });

    function update() {
        if (updating) return;
        updating = true;
        try {
            const leftOpen = isLeftOpen();
            const rightOpen = isRightOpen();
            const detailOpen = detail?.classList.contains('active');
            const presenting = document.body.classList.contains('presentation-active');
            leftToggle.setAttribute('aria-expanded', String(leftOpen));
            rightToggle.setAttribute('aria-expanded', String(!!rightOpen));
            leftToggle.setAttribute('aria-controls', 'wtf-plans-panel');
            // An event's guests get a short header: the store, "on WTFun", and one ⋯ menu (css/event-header.css).
            const eventGuest = presenting && document.body.classList.contains('plan-guest');
            const storeName = title?.firstChild?.textContent.trim() || '';
            const store = byId('event-store-btn');
            const shownName = store?.querySelector('.event-store-name');
            if (shownName && shownName.textContent !== (storeName || 'WTFun')) {
                shownName.textContent = storeName || 'WTFun';
                store.querySelector('small').hidden = !storeName || /^w(?:hat\s*)?t(?:he\s*)?f(?:un)?$/i.test(storeName);
                store.setAttribute('aria-label', `Browse ${storeName || 'the store'}`);
            }
            leftToggle.setAttribute('aria-label', leftOpen ? 'Close plans menu' : 'Open plans menu');
            const browseText = left?.querySelector('.browse-catalog-text');
            if (browseText) browseText.textContent = eventGuest && storeName ? `Browse ${storeName}` : 'Browse Catalog';
            rightToggle.setAttribute('aria-label', rightOpen ? 'Close conversations and tasks' : 'Open conversations and tasks');
            rightToggle.setAttribute('aria-controls', forum?.classList.contains('open') ? 'forum-panel' : 'unified-chat-panel');
            const browseBar = left?.querySelector('.wtf-plans-browse-catalog-bar');
            if (browseBar) {
                browseBar.hidden = !presenting;
                browseBar.style.display = presenting ? 'block' : 'none';
            }
            if (restoring) { /* The center stays in front. */ }
            else if (leftOpen && !previousLeft) activateWorkspaceSurface('left');
            else if (rightOpen && !previousRight) activateWorkspaceSurface('right');
            else if (detailOpen && !previousDetail) activateWorkspaceSurface('center');
            if (!leftOpen && previousLeft) {
                if (left?.contains(document.activeElement)) focusControl(eventGuest ? byId('event-menu-btn') : leftToggle);
                if (document.body.dataset.workspaceSurface === 'left') activateWorkspaceSurface('center');
            }
            if (!rightOpen && previousRight) {
                if (chat?.contains(document.activeElement) || forum?.contains(document.activeElement)) focusControl(rightToggle);
                if (document.body.dataset.workspaceSurface === 'right') activateWorkspaceSurface('center');
            }
            if (!detailOpen && previousDetail && detail?.contains(document.activeElement)) {
                focusControl(centerFocus?.isConnected ? centerFocus : leftToggle);
            }
            previousLeft = leftOpen;
            previousRight = rightOpen;
            previousDetail = detailOpen;
            // Suppress off-screen surfaces from keyboard and accessibility navigation.
            const narrow = window.innerWidth < 1100;
            const surface = document.body.dataset.workspaceSurface || 'center';
            const fullscreen = document.body.classList.contains('ucp-fullscreen-active');
            const centerHidden = (narrow && surface !== 'center') || fullscreen;
            byId('catalog-workspace').inert = centerHidden || presenting || !!detailOpen;
            byId('presentation-modal-overlay').inert = centerHidden || !presenting || !!detailOpen;
            detail.inert = centerHidden || !detailOpen;
            left.inert = !leftOpen || (narrow && surface !== 'left') || fullscreen;
            forum.inert = !forum.classList.contains('open') || (narrow && surface !== 'right') || fullscreen;
            chat.inert = !document.body.classList.contains('ucp-panel-open') || (!fullscreen && narrow && surface !== 'right');
            measureChatInput();
        } finally { updating = false; }
    }

    // While the chat panel's message box is on screen, publish how far it reaches
    // up from the bottom so the chat bubble and toasts can sit above it.
    const chatInputArea = byId('ucp-input-area');
    const chatReadonlyNote = chat?.querySelector('.ucp-readonly-note');
    function measureChatInput() {
        const narrow = window.innerWidth < 1100;
        const showing = document.body.classList.contains('ucp-panel-open') &&
            !document.body.classList.contains('ucp-fullscreen-active') &&
            (!narrow || document.body.dataset.workspaceSurface === 'right');
        let clearance = 0;
        if (showing) {
            const tops = [chatInputArea, chatReadonlyNote, byId('ucp-select-bar')] // the bar stands in for the box while picking
                .map(node => node?.getBoundingClientRect())
                .filter(rect => rect && rect.height > 0)
                .map(rect => rect.top);
            if (tops.length) clearance = Math.max(0, Math.round(window.innerHeight - Math.min(...tops)));
        }
        const active = showing && clearance > 0;
        document.body.classList.toggle('chat-input-showing', active);
        document.documentElement.style.setProperty('--chat-input-clearance', `${active ? clearance : 0}px`);
    }
    if (window.ResizeObserver) {
        const inputObserver = new ResizeObserver(() => measureChatInput());
        [chatInputArea, chatReadonlyNote].forEach(node => node && inputObserver.observe(node));
    }

    async function showCenter(presenting) {
        if (switching) return;
        switching = true;
        try {
            const alreadyPresenting = document.body.classList.contains('presentation-active');
            // Returning to the same central view simply foregrounds it on mobile.
            if (alreadyPresenting !== presenting) {
                if (detail.classList.contains('active')) actions.closeDetail();
                await actions.setCentralView(presenting);
            }
            activateWorkspaceSurface('center');
            update();
        } finally {
            switching = false;
        }
    }
    leftToggle.addEventListener('click', event => {
        event.stopImmediatePropagation();
        noteUserAction();
        if (isLeftOpen() && (window.innerWidth >= 1100 || document.body.dataset.workspaceSurface === 'left')) actions.closeLeft();
        else if (isLeftOpen()) activateWorkspaceSurface('left');
        else actions.openLeft();
        update();
    }, true);
    rightToggle.addEventListener('click', event => {
        event.stopImmediatePropagation();
        noteUserAction();
        if (isRightOpen() && (window.innerWidth >= 1100 || document.body.dataset.workspaceSurface === 'right')) actions.closeRight();
        else if (isRightOpen()) activateWorkspaceSurface('right');
        else actions.openRight();
        update();
    }, true);
    document.addEventListener('workspace-show-plan', () => showCenter(true));
    const showCatalog = () => { noteUserAction(); void showCenter(false); };
    byId('event-store-btn')?.addEventListener('click', showCatalog);
    document.addEventListener('workspace-show-catalog', showCatalog);
    document.addEventListener('workspace-show-plans', () => {
        noteUserAction();
        if (isLeftOpen()) activateWorkspaceSurface('left');
        else actions.openLeft();
        update();
    });
    document.addEventListener('workspace-panel-opening', event => {
        const { surface, panel } = event.detail;
        if (panel === 'chat' && forum.classList.contains('open')) actions.closeForum();
        if (panel === 'forum' && document.body.classList.contains('ucp-panel-open')) actions.closeChat();
        if (!restoring) activateWorkspaceSurface(surface);
    });
    document.addEventListener('workspace-surface-changed', () => {
        lastSurface = document.body.dataset.workspaceSurface || 'center';
        update();
    });
    document.addEventListener('pointerdown', event => {
        noteUserAction();
        if (controls.contains(event.target)) return;
        lastSurface = left.contains(event.target) ? 'left' :
            (chat.contains(event.target) || forum.contains(event.target)) ? 'right' : 'center';
        if (lastSurface === 'center' && !detail.contains(event.target)) centerFocus = event.target.closest('button, a, [tabindex]');
    }, true);
    document.addEventListener('focusin', event => {
        if (controls.contains(event.target)) return;
        lastSurface = left.contains(event.target) ? 'left' :
            (chat.contains(event.target) || forum.contains(event.target)) ? 'right' : 'center';
        if (lastSurface === 'center' && !detail.contains(event.target)) centerFocus = event.target;
    });
    document.addEventListener('keydown', event => {
        noteUserAction();
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        // Leave blocking dialogs and nested popups to their existing handlers.
        if (document.querySelector('.modal-overlay.active:not(#detail-modal-overlay), .task-modal-overlay.active, .task-detail-modal-overlay.active, .image-lightbox-overlay, .emoji-picker.open, .ucp-pin-picker.open, .ucp-emoji-picker.open')) return;
        const active = window.innerWidth < 1100 ? document.body.dataset.workspaceSurface : lastSurface;
        let close;
        if (document.body.classList.contains('ucp-fullscreen-active')) close = actions.exitChatFullscreen;
        else if (active === 'left' && isLeftOpen()) close = actions.closeLeft;
        else if (active === 'right' && isRightOpen()) close = actions.closeRight;
        else if (detail.classList.contains('active')) close = actions.closeDetail;
        // A guest came for the event, so Escape doesn't take them to the catalog.
        else if (document.body.classList.contains('presentation-active')) close = document.body.classList.contains('plan-guest') ? null : () => showCenter(false);
        else if (isRightOpen()) close = actions.closeRight;
        else if (isLeftOpen()) close = actions.closeLeft;
        if (close) {
            event.preventDefault();
            event.stopImmediatePropagation();
            close();
            update();
        }
    }, true);
    const observer = new MutationObserver(update);
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    if (title) observer.observe(title, { childList: true });
    [left, forum, chat, detail, byId('presentation-modal-overlay')].forEach(node => {
        observer.observe(node, { attributes: true, attributeFilter: ['class', 'data-record-id'] });
    });
    document.querySelectorAll('.ucp-filter-btn').forEach(button => {
        observer.observe(button, { attributes: true, attributeFilter: ['class'] });
    });
    // On a brand's own domain its header sits above the app and scrolls away. The app's
    // header starts below it, then takes the top; overlays begin under both.
    const brandBar = byId('brand-bar');
    let measured = '';
    const measureHeader = () => {
        const height = controls.getBoundingClientRect().height;
        const bar = brandBar ? Math.min(brandBar.offsetHeight, Math.max(0, brandBar.getBoundingClientRect().bottom)) : 0;
        if (measured === (measured = `${height} ${bar}`)) return;
        const { style } = document.documentElement;
        style.setProperty('--workspace-controls-height', `${height}px`);
        style.setProperty('--brand-bar-offset', `${bar}px`);
        style.setProperty('--workspace-header-height', `${height + bar}px`);
    };
    const headerObserver = new ResizeObserver(measureHeader);
    headerObserver.observe(controls);
    if (brandBar) {
        headerObserver.observe(brandBar);
        window.addEventListener('scroll', measureHeader, { passive: true });
    }
    measureHeader();
    window.addEventListener('resize', update);
    // Session navigation reloads application data; carry only layout preferences.
    window.addEventListener('pagehide', () => {
        try {
            sessionStorage.setItem('wtf-workspace-layout', JSON.stringify({
                left: isLeftOpen(), right: !!isRightOpen(),
                leftFilter: left.querySelector('.wtf-plans-filter-btn.active')?.dataset.filter,
                leftScrollTop: byId('wtf-plans-list-container')?.scrollTop || 0,
                rightPreferences: actions.getRightPreferences?.()
            }));
        } catch { /* Storage can be unavailable in private browsing. */ }
    });
    document.addEventListener('workspace-restore', async () => {
        userActed = false;
        restoring = true;
        activateWorkspaceSurface('center');
        try {
            const saved = JSON.parse(sessionStorage.getItem('wtf-workspace-layout') || 'null');
            if (saved?.left) {
                await actions.openLeft({ skipPushState: true, filter: saved.leftFilter });
                const list = byId('wtf-plans-list-container');
                if (list) list.scrollTop = Math.max(0, Number(saved.leftScrollTop) || 0);
            }
            restoring = true; // The chat also reopens behind whatever is in front by now.
            if (saved?.right && !isRightOpen()) await actions.openRight(saved.rightPreferences);
        } catch { /* Invalid or unavailable transient UI preferences are ignored. */ }
        if (!userActed) activateWorkspaceSurface('center');
        restoring = false;
        update();
    }, { once: true });
    activateWorkspaceSurface('center');
    update();
}
