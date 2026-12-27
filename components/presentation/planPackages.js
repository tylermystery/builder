import { state, getRecordById } from '../../state.js';
import { buildPlanShareUrl } from '../../utils/planShareLinks.js';
import { requestPlanPackages } from '../../utils/planPackagesApi.js';
import { collabSupHTML } from '../collab/collabControl.js';
import { breakApartPackage, getPackageInstance, removePackageInstance } from '../packages/packageActions.js';
import { activityText, closePackageDetail, element, formatCents, packageItemImage, showPackageDetail } from '../packages/packageView.js';
import { isPlanReadOnly } from '../../utils/planAccess.js';

const formatDue = cents => {
    if (!formatCents(cents)) return 'Balance unavailable';
    return cents < 0 ? `${formatCents(-cents)} credit` : `${formatCents(cents)} due`;
};
let view;
let balance;
let timer;
let rerender;
let total;

export function getPlanPackages(planId) {
    return view?.id === planId ? view.packages : [];
}

export const canLinkPackages = () => Boolean(view?.id === state.session.id && view?.canManage);

function updateBalance() {
    if (!total) return;
    const packages = getPlanPackages(state.session.id);
    const unknown = view?.id === state.session.id && view.stale;
    const parent = balance?.id === view?.id ? balance?.cents : null;
    // The server adds linked packages up, so a plan linked in several places counts once.
    const linked = unknown ? null : view?.linkedDueCents;
    const combined = Number.isSafeInteger(parent) && Number.isSafeInteger(linked) ? parent + linked : null;
    total.hidden = !packages.length && !unknown;
    const label = combined == null ? 'Plan total unavailable' : `Plan total: ${formatDue(combined)}`;
    if (total.textContent !== label) total.textContent = label;
    total.parentElement.classList.toggle('has-bundle-total', !total.hidden);
}

export function setCurrentPlanBalance(id, cents) {
    balance = { id, cents };
    updateBalance();
}

function request(current, { method = 'GET', body } = {}) {
    return requestPlanPackages(new URLSearchParams({ planId: current.id }), { method, body, signal: current.controller.signal });
}

function priceOf(pack) {
    if (pack.instance) return formatCents(pack.totalCents) || 'Total unavailable';
    return view?.stale ? 'Balance unavailable' : formatDue(pack.dueCents);
}

export function createPlanPackageCard(pack) {
    const card = element('article', '', 'presentation-bundle-card');
    card.setAttribute('role', 'listitem');
    const button = element('button', '', 'presentation-bundle-open');
    button.type = 'button';
    button.dataset.bundleId = pack.id;
    const cover = element('span', '', 'presentation-bundle-cover');
    cover.innerHTML = '<svg viewBox="0 0 56 56" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m8 18 20-10 20 10-20 10L8 18Zm0 10 20 10 20-10M8 38l20 10 20-10"/></svg>';
    if (pack.items.length) {
        void packageItemImage(pack.items[0]).then(url => {
            if (!url) return;
            cover.style.backgroundImage = `url("${CSS.escape(url)}")`;
            cover.classList.add('has-photo');
        });
    }
    const body = element('span', '', 'compact-card-body presentation-bundle-body');
    body.append(element('span', pack.instance ? 'Package' : 'Linked package', 'presentation-bundle-label'), element('strong', pack.name || 'Unavailable plan', 'compact-card-name'));
    const count = pack.items.length + (pack.packages?.length || 0);
    const meta = element('span', '', 'presentation-bundle-meta');
    const contents = pack.unavailable ? 'Contents unavailable' : pack.private ? 'Private package' : `${count} included ${count === 1 ? 'item' : 'items'}`;
    meta.append(element('span', contents), element('strong', priceOf(pack)));
    body.append(meta);
    if (!pack.unavailable) body.append(element('span', activityText(pack), 'package-activity'));
    button.append(cover, body);
    button.addEventListener('click', () => (pack.instance ? openInstance(pack.id) : openLinked(pack.id)));
    card.append(button);
    if (pack.instance) card.insertAdjacentHTML('beforeend', `<span class="presentation-bundle-collab">${collabSupHTML('item', pack.key, pack.name)}</span>`);
    return card;
}

const focusTile = id => [...document.querySelectorAll('[data-bundle-id]')].find(button => button.dataset.bundleId === id) || document.getElementById('presentation-add-btn');

async function openItem(record) {
    closePackageDetail();
    const { showDetailModal } = await import('../modal.js');
    void showDetailModal(record);
}

export function openInstance(id) {
    const pack = getPackageInstance(id);
    if (!pack) return;
    const price = formatCents(pack.totalCents) || 'Total unavailable';
    const saved = pack.discount > 0 ? (pack.intact ? `Includes the ${pack.discount}% package discount.` : 'The package discount no longer applies because some of its items were removed.') : '';
    const name = `“${pack.name}”`;
    showPackageDetail({
        pack, price, priceNote: saved,
        open: item => { const record = getRecordById(item.planItemId); return record ? () => openItem(record) : null; },
        returnFocus: () => focusTile(id)?.focus(),
        actions: isPlanReadOnly() ? [] : [{
            label: 'Remove', confirmLabel: 'Confirm remove', confirm: `This removes ${name} and all of its items from the plan.`, run: () => removePackageInstance(id)
        }, {
            label: 'Break apart', confirmLabel: 'Confirm break apart',
            confirm: `The items stay in your plan separately. The ${pack.discount > 0 ? 'package discount, and the ' : ''}reactions and comments on ${name} itself, will be lost.`,
            run: () => breakApartPackage(id)
        }]
    });
}

/** Open a linked package, or a package inside one. */
function openLinked(id, trail = []) {
    const current = view;
    const tile = current?.packages.find(pack => pack.id === id);
    const pack = tile || trail.at(-1)?.packages?.find(entry => entry.id === id);
    if (!pack) return;
    const nested = trail.length > 0;
    const actions = [];
    if (!nested && current.canManage) {
        actions.push({
            label: 'Unlink package', confirmLabel: 'Confirm unlink', confirm: 'This removes the package from this plan only. The original plan is unchanged.',
            run: async () => {
                await request(current, { method: 'DELETE', body: { id } });
                if (view !== current) return;
                current.linkRevision++;
                current.packages = current.packages.filter(item => item.id !== id);
                current.linkedDueCents = null; // unknown until the refresh below adds the rest up
                rerender();
                updateBalance();
                void refresh();
            }
        });
    }
    if (pack.sourcePlanId) actions.push({ label: 'Open original plan', href: buildPlanShareUrl(window.location.origin, pack.sourcePlanId, 'present') });
    const previous = trail.at(-1);
    let shown = { items: [], ...pack, ...(nested ? { reactions: 0, comments: null } : {}) };
    const detail = showPackageDetail({
        pack: shown, price: nested ? formatDue(pack.dueCents) : priceOf(pack),
        priceNote: pack.dueCents < 0 ? 'This credit comes off this plan’s total. It stays on the original plan, so checkout here is not reduced.'
            : 'Counts towards this plan’s total, and is paid on the original plan.',
        actions, returnFocus: () => { if (!document.querySelector('dialog.package-detail')) focusTile(nested ? trail[0].id : id)?.focus(); },
        back: previous && { label: previous.name, run: () => openLinked(previous.id, trail.slice(0, -1)) },
        open: entry => {
            if (!('quantity' in entry)) return () => openLinked(entry.id, [...trail, shown]);
            const record = entry.itemId ? getRecordById(entry.itemId) : null;
            return record ? () => openItem(record) : null;
        }
    });
    if (pack.unavailable || (pack.private && !nested)) return;
    detail.status.textContent = 'Loading the latest details…';
    requestPlanPackages(new URLSearchParams({ link: id }), { signal: current.controller.signal }).then(full => {
        if (!detail.dialog.isConnected) return;
        shown = full;
        detail.draw(full);
        const activity = detail.dialog.querySelector('.package-activity');
        if (activity) activity.textContent = activityText(full);
        detail.status.textContent = '';
    }).catch(error => { if (detail.dialog.isConnected) detail.status.textContent = error.message; });
}

/** Link plans or team packages to the open plan. */
export async function linkPackages(planIds) {
    const current = view;
    if (!current || current.id !== state.session.id) throw new Error('Save this plan before linking packages to it.');
    await request(current, { method: 'POST', body: { planIds } });
    if (view === current) void refresh();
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
        current.linkedDueCents = data.linkedDueCents ?? null;
        current.stale = false;
        const accessChanged = current.canManage !== data.canManage;
        current.canManage = data.canManage;
        if (accessChanged) window.dispatchEvent(new CustomEvent('plan-packages-ready'));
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
    closePackageDetail();
    updateBalance();
}

export function showPlanPackages() {
    if (!total || !state.session.id) return stopPlanPackages();
    const { id, user } = state.session;
    const userId = user?.isAuthenticated ? user.id : null;
    if (view?.id === id && view.userId === userId) return;
    const hadPackages = Boolean(view?.packages.length);
    stopPlanPackages();
    const current = view = { id, userId, controller: new AbortController(), packages: [], linkedDueCents: 0, linkRevision: 0 };
    if (hadPackages) rerender();
    void refresh(current);
    timer = setInterval(() => {
        if (!document.hidden && !current.loading && (current.packages.length || current.stale)) void refresh(current);
    }, 45000);
}

export function initPlanPackages(renderItems) {
    if (total) return;
    total = document.getElementById('presentation-bundle-total');
    if (!total) return;
    rerender = renderItems;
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
