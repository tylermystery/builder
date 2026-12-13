import { state } from '../../state.js';
import { buildPlanShareUrl } from '../../utils/planShareLinks.js';
import { combinedPackageCents } from '../../utils/planPackageTotals.mjs';
import { requestPlanPackages } from '../../utils/planPackagesApi.js';

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const formatDue = cents => Number.isSafeInteger(cents) ? `${money.format(cents / 100)} due` : 'Balance unavailable';
let view;
let balance;
let timer;
let rerender;
let addButton;
let total;
let activeDialog;

function element(tag, text, className) {
    const node = document.createElement(tag);
    node.textContent = text;
    if (className) node.className = className;
    return node;
}

export function getPlanPackages(planId) {
    return view?.id === planId ? view.packages : [];
}

function updateBalance() {
    if (!total) return;
    const packages = getPlanPackages(state.session.id);
    const unknown = view?.id === state.session.id && view.stale;
    const parent = balance?.id === view?.id ? balance?.cents : null;
    const combined = unknown ? null : combinedPackageCents(parent, packages);
    total.hidden = !packages.length && !unknown;
    const label = combined == null ? 'Plan total unavailable' : `Plan total: ${formatDue(combined)}`;
    if (total.textContent !== label) total.textContent = label;
    total.parentElement.classList.toggle('has-bundle-total', !total.hidden);
}

export function setCurrentPlanBalance(id, cents) {
    balance = { id, cents };
    updateBalance();
}

function request(current, { method = 'GET', body, choices = false } = {}) {
    const params = new URLSearchParams({ planId: current.id });
    if (choices) params.set('choices', '1');
    return requestPlanPackages(params, { method, body, signal: current.controller.signal });
}

export function createPlanPackageCard(pack) {
    const card = element('article', '', 'presentation-bundle-card');
    card.setAttribute('role', 'listitem');
    const button = element('button', '', 'presentation-bundle-open');
    button.type = 'button';
    button.dataset.bundleId = pack.id;
    const cover = element('span', '', 'presentation-bundle-cover');
    cover.innerHTML = '<svg viewBox="0 0 56 56" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m8 18 20-10 20 10-20 10L8 18Zm0 10 20 10 20-10M8 38l20 10 20-10"/></svg>';
    const body = element('span', '', 'compact-card-body presentation-bundle-body');
    body.append(element('span', 'Package', 'presentation-bundle-label'), element('strong', pack.name || 'Unavailable plan', 'compact-card-name'));
    const count = pack.items.length;
    const meta = element('span', '', 'presentation-bundle-meta');
    meta.append(element('span', pack.unavailable ? 'Contents unavailable' : `${count} included ${count === 1 ? 'item' : 'items'}`),
        element('strong', view?.stale ? 'Balance unavailable' : formatDue(pack.dueCents)));
    body.append(meta);
    button.append(cover, body);
    button.addEventListener('click', () => {
        const current = view;
        const latest = current?.packages.find(item => item.id === pack.id);
        if (latest) openBundle(current, latest);
    });
    card.append(button);
    return card;
}

function openDialog(title, restoreFocus) {
    if (activeDialog) return null;
    const dialog = element('dialog', '', 'link-plan-dialog presentation-bundle-dialog');
    activeDialog = dialog;
    const heading = element('h2', title);
    heading.id = 'presentation-bundle-dialog-title';
    dialog.setAttribute('aria-labelledby', heading.id);
    const close = element('button', 'Close', 'presentation-bundle-close');
    close.type = 'button';
    close.autofocus = true;
    close.addEventListener('click', () => dialog.close());
    dialog.append(close, element('p', 'Linked package', 'plan-packages-kicker'), heading);
    dialog.addEventListener('keydown', event => { if (event.key === 'Escape') event.stopPropagation(); });
    dialog.addEventListener('cancel', event => { if (close.disabled) event.preventDefault(); });
    dialog.addEventListener('close', () => {
        if (activeDialog === dialog) activeDialog = null;
        dialog.remove();
        restoreFocus();
    }, { once: true });
    document.body.append(dialog);
    return { dialog, close };
}

function openBundle(current, pack) {
    const shell = openDialog(pack.name || 'Unavailable plan', () => {
        if (view !== current) return;
        const trigger = [...document.querySelectorAll('[data-bundle-id]')].find(button => button.dataset.bundleId === pack.id);
        (current.packages.some(item => item.id === pack.id) && trigger ? trigger : addButton)?.focus();
    });
    if (!shell) return;
    const { dialog, close } = shell;
    const pricing = element('div', '', 'presentation-bundle-pricing');
    pricing.append(element('strong', current.stale ? 'Balance unavailable' : formatDue(pack.dueCents)), element('p', 'This balance is included in the plan total but paid on the original plan.'));
    const contents = element('section', '', 'presentation-bundle-contents');
    contents.append(element('h3', `What’s included (${pack.items.length})`));
    if (pack.items.length) {
        const list = element('ul', '');
        list.append(...pack.items.map(item => {
            const row = element('li', '');
            row.append(element('span', item.name), element('strong', `×${item.quantity}`));
            return row;
        }));
        contents.append(list);
    } else contents.append(element('p', pack.unavailable ? 'The original plan could not be loaded.' : 'This package doesn’t have any included items yet.'));
    const status = element('p', '', 'link-plan-status');
    status.setAttribute('role', 'status');
    const actions = element('div', '', 'link-plan-actions');
    if (pack.sourcePlanId) {
        const source = element('a', 'Open original plan');
        source.href = buildPlanShareUrl(window.location.origin, pack.sourcePlanId, 'present');
        actions.append(source);
    }
    if (current.canManage) {
        const unlink = element('button', 'Unlink package');
        unlink.type = 'button';
        unlink.addEventListener('click', async () => {
            if (unlink.dataset.confirm !== 'true') {
                unlink.dataset.confirm = 'true';
                unlink.textContent = 'Confirm unlink';
                status.textContent = 'This removes the package from this plan only. The original plan is unchanged.';
                return;
            }
            close.disabled = unlink.disabled = true;
            try {
                await request(current, { method: 'DELETE', body: { id: pack.id } });
                if (view !== current) return;
                current.linkRevision++;
                current.packages = current.packages.filter(item => item.id !== pack.id);
                rerender();
                updateBalance();
                dialog.close();
                void refresh();
            } catch (error) {
                status.textContent = error.message;
            } finally {
                close.disabled = unlink.disabled = false;
            }
        });
        actions.prepend(unlink);
    }
    dialog.append(pricing, contents, status, actions);
    dialog.showModal();
}

async function openPicker(current) {
    const shell = openDialog('Link plans', () => { if (view === current) addButton.focus(); });
    if (!shell) return;
    const { dialog, close } = shell;
    const form = element('form', '');
    const choices = element('div', 'Finding your plans…', 'plan-packages-choices');
    choices.setAttribute('role', 'group');
    choices.setAttribute('aria-label', 'Plans to link');
    const status = element('p', '', 'link-plan-status');
    status.setAttribute('role', 'status');
    const actions = element('div', '', 'link-plan-actions');
    const submit = element('button', 'Link selected plans');
    submit.type = 'submit';
    submit.disabled = true;
    actions.append(submit);
    form.append(choices, status, actions);
    dialog.append(element('p', 'Anyone who can view this plan can see the linked plans’ names, included items, and balances. Linking doesn’t publish them.'), form);
    dialog.showModal();
    try {
        const data = await request(current, { choices: true });
        if (!dialog.open) return;
        choices.replaceChildren(...data.choices.map(plan => {
            const label = element('label', '');
            const input = document.createElement('input');
            input.type = 'checkbox';
            input.value = plan.id;
            label.append(input, element('span', plan.name));
            return label;
        }));
        if (!data.choices.length) choices.textContent = data.nested ? 'This plan is already a package. Packages can’t contain other packages.' : 'No other eligible plans you created.';
    } catch (error) {
        choices.textContent = error.message;
    }

    form.addEventListener('change', () => { submit.disabled = !choices.querySelector(':checked'); });
    form.addEventListener('submit', async event => {
        event.preventDefault();
        const planIds = [...choices.querySelectorAll('input:checked')].map(input => input.value);
        if (!planIds.length || close.disabled) return;
        const inputs = [...choices.querySelectorAll('input')];
        close.disabled = submit.disabled = true;
        inputs.forEach(input => { input.disabled = true; });
        status.textContent = 'Linking plans…';
        try {
            await request(current, { method: 'POST', body: { planIds } });
            if (view !== current) return;
            dialog.close();
            void refresh();
        } catch (error) {
            status.textContent = error.message;
        } finally {
            close.disabled = submit.disabled = false;
            inputs.forEach(input => { input.disabled = false; });
        }
    });
}

async function refresh(current = view) {
    if (!current) return;
    if (current.loading) {
        current.refreshAgain = true;
        return;
    }
    current.loading = true;
    const revision = current.linkRevision;
    try {
        const data = await request(current);
        if (view !== current || revision !== current.linkRevision) return;
        const packages = data.packages || [];
        const changed = current.stale || JSON.stringify(current.packages) !== JSON.stringify(packages);
        current.packages = packages;
        current.stale = false;
        current.canManage = data.canManage;
        addButton.hidden = !current.canManage;
        if (changed) rerender();
    } catch {
        if (view === current && revision === current.linkRevision && !current.stale) {
            current.stale = true;
            if (current.packages.length) rerender();
        }
    } finally {
        current.loading = false;
        if (view === current) {
            updateBalance();
            if (current.refreshAgain) {
                current.refreshAgain = false;
                void refresh(current);
            }
        }
    }
}

export function stopPlanPackages() {
    view?.controller.abort();
    view = null;
    clearInterval(timer);
    if (activeDialog) {
        activeDialog.close();
        activeDialog = null;
    }
    if (addButton) addButton.hidden = true;
    updateBalance();
}

export function showPlanPackages() {
    if (!addButton || !state.session.id) return stopPlanPackages();
    const { id, user } = state.session;
    const userId = user?.isAuthenticated ? user.id : null;
    if (view?.id === id && view.userId === userId) return;
    const hadPackages = Boolean(view?.packages.length);
    stopPlanPackages();
    const current = view = { id, userId, controller: new AbortController(), packages: [], linkRevision: 0 };
    if (hadPackages) rerender();
    void refresh(current);
    timer = setInterval(() => {
        if (!document.hidden && !current.loading && (current.packages.length || current.stale)) void refresh(current);
    }, 45000);
}

export function initPlanPackages(renderItems) {
    if (addButton) return;
    addButton = document.getElementById('presentation-link-plans');
    total = document.getElementById('presentation-bundle-total');
    if (!addButton) return;
    rerender = renderItems;
    addButton.addEventListener('click', () => { if (view?.canManage) void openPicker(view); });
    const syncOpenPlan = () => {
        if (document.body.classList.contains('presentation-active')) showPlanPackages();
    };
    document.addEventListener('userLoggedIn', syncOpenPlan);
    document.addEventListener('userLoggedOut', syncOpenPlan);
    document.addEventListener('sessionReady', syncOpenPlan);
    window.addEventListener('plan-saved', syncOpenPlan);
    window.addEventListener('plan-packages-changed', event => { if (view?.id === event.detail.parentId) void refresh(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden && view) void refresh(); });
}
