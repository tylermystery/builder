import { state, getRecordById } from '../../state.js';
import { buildPlanShareUrl } from '../../utils/planShareLinks.js';
import { requestPlanPackages } from '../../utils/planPackagesApi.js';
import { collabSupHTML } from '../collab/collabControl.js';
import { breakApartPackage, getPackageInstance, removePackageInstance } from '../packages/packageActions.js';
import { activityText, closePackageDetail, element, formatCents, packageItemImage, showPackageDetail } from '../packages/packageView.js';
import { blockIfCannotEditPlan, cannotEditPlan } from '../../utils/planAccess.js';
import { planText } from '../../utils/planWording.js';
import { PLAN_ITEM_STATUSES } from '../../utils/planItemStatus.js';
import { getLinkedPlanBalance, setLinkedPlanBalance } from '../../utils/linkedPlanBalance.js';
import { openStatusMenu, returnStatusFocus, wireStatusControl } from '../collab/statusMenu.js';

const formatDue = cents => {
    if (!formatCents(cents)) return 'Balance unavailable';
    return cents < 0 ? `${formatCents(-cents)} credit` : `${formatCents(cents)} due`;
};
let view;
let timer;
let rerender = () => {};
let firstLoad = null;
let total;

export function getPlanPackages(planId) {
    return view?.id === planId ? view.packages : [];
}

export const canLinkPackages = () => Boolean(view?.id === state.session.id && view?.canManage);

/** Plans paid with this one: confirmed, for the same store, and not a published package. */
export const isPaidHere = pack => pack.counts !== false && !pack.separate;

function updateBalance() {
    const packages = getPlanPackages(state.session.id);
    const counted = packages.filter(isPaidHere);
    // The server adds linked plans up, so a plan linked in several places counts once.
    const cents = view?.linkedDueCents;
    const known = !counted.length || (!view.stale && Number.isSafeInteger(cents));
    const next = { cents: counted.length && Number.isSafeInteger(cents) ? cents : 0, count: counted.length, known };
    const before = getLinkedPlanBalance();
    setLinkedPlanBalance(view?.id, next);
    if (before.cents !== next.cents || before.count !== next.count || before.known !== next.known) window.dispatchEvent(new CustomEvent('linked-plans-balance'));

    if (!total) return;
    // Confirmed plans that have to be paid on their own are kept out of the total, and shown beside it.
    const apart = packages.filter(pack => pack.counts !== false && pack.separate);
    const due = apart.reduce((sum, pack) => (Number.isSafeInteger(pack.dueCents) ? sum + pack.dueCents : NaN), 0);
    total.hidden = !apart.length || due === 0;
    const label = total.hidden ? '' : `Paid separately: ${formatDue(due)}`;
    if (total.textContent !== label) total.textContent = label;
}

function request(current, { method = 'GET', body } = {}) {
    return requestPlanPackages(new URLSearchParams({ planId: current.id }), { method, body, signal: current.controller.signal });
}

function priceOf(pack) {
    if (pack.instance) return formatCents(pack.totalCents) || 'Total unavailable';
    return view?.stale ? 'Balance unavailable' : formatDue(pack.dueCents);
}

/** Why a linked plan isn't part of this plan's total, for people reading the tile. */
export function paidNote(pack) {
    if (pack.instance || pack.unavailable) return '';
    if (pack.counts === false) return 'Not in total';
    if (pack.separate === 'store') return 'Paid separately: for another store';
    return pack.separate === 'package' ? 'Paid separately: a published package' : '';
}

export const linkedPlanPrice = priceOf;

/** A linked plan's status. For people who can edit the plan it is also the control that changes it. */
export function linkedStatusControl(pack, place) {
    const status = PLAN_ITEM_STATUSES.find(({ id }) => id === (pack.status || 'confirmed'));
    const canChange = canLinkPackages();
    const control = element(canChange ? 'button' : 'span', '', `plan-status linked-plan-status is-${place} ${status.badgeClass}`);
    control.innerHTML = `<span aria-hidden="true">${status.icon}</span> ${status.label}${canChange ? '<span class="plan-status-caret" aria-hidden="true">▾</span>' : ''}`;
    if (canChange) {
        Object.assign(control, { type: 'button', title: `Status: ${status.label}` });
        Object.assign(control.dataset, { linkedPlanStatus: pack.id, place });
        control.setAttribute('aria-haspopup', 'menu');
        control.setAttribute('aria-expanded', 'false');
        control.setAttribute('aria-label', `Status: ${status.label}. Change the status of ${pack.name || 'this linked plan'}`);
    }
    return control;
}

function openLinkedStatusMenu(control) {
    const { linkedPlanStatus: id, place } = control.dataset;
    const pack = getPlanPackages(state.session.id).find(entry => entry.id === id);
    if (!pack) return;
    openStatusMenu({
        control, label: `Status of ${pack.name || 'linked plan'}`,
        find: () => document.querySelector(`button[data-linked-plan-status="${CSS.escape(id)}"][data-place="${place}"]`),
        sections: [{ label: 'Status', entries: PLAN_ITEM_STATUSES.map(status => ({
            icon: status.icon, text: status.label, checked: status.id === (pack.status || 'confirmed'),
            run: () => (status.id === (pack.status || 'confirmed') ? null : setLinkedPlanStatus(id, status.id))
        })) }]
    });
}

/** Move a linked plan between Ideas and Confirmed, or mark it done or archived. The linked plan itself doesn't change. */
export async function setLinkedPlanStatus(id, status) {
    const current = view;
    if (!current || current.id !== state.session.id || blockIfCannotEditPlan('change a linked plan')) return false;
    const { showToast } = await import('../../ui.js');
    try {
        await request(current, { method: 'PATCH', body: { id, status } });
    } catch (error) {
        if (view === current) showToast(error.message, 4500, 'error');
        return false;
    }
    if (view !== current) return true;
    await reload(current);
    returnStatusFocus();
    const pack = getPlanPackages(current.id).find(entry => entry.id === id);
    const label = PLAN_ITEM_STATUSES.find(entry => entry.id === status).label;
    const effect = pack?.separate || pack?.unavailable ? '' : { idea: planText(' Its balance is no longer in this {plan}’s total.'), confirmed: planText(' Its balance is in this {plan}’s total.') }[status] || '';
    showToast(`“${pack?.name || 'Linked plan'}” is now ${label}.${effect}`, 3500, 'success');
    return true;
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
    const note = paidNote(pack);
    if (note) body.append(element('small', note, 'presentation-bundle-note'));
    const meta = element('span', '', 'presentation-bundle-meta');
    const contents = pack.unavailable ? 'Contents unavailable' : pack.private ? 'Private package' : `${count} included ${count === 1 ? 'item' : 'items'}`;
    meta.append(element('span', contents), element('strong', priceOf(pack)));
    body.append(meta);
    if (!pack.unavailable) body.append(element('span', activityText(pack), 'package-activity'));
    button.append(cover, body);
    button.addEventListener('click', () => (pack.instance ? openInstance(pack.id) : openLinked(pack.id)));
    card.append(button);
    if (!pack.instance) card.append(linkedStatusControl(pack, 'tile'));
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
        actions: cannotEditPlan() ? [] : [{
            label: 'Remove', confirmLabel: 'Confirm remove', confirm: `This removes ${name} and all of its items from the plan.`, run: () => removePackageInstance(id)
        }, {
            label: 'Break apart', confirmLabel: 'Confirm break apart',
            confirm: `The items stay in your plan separately. The ${pack.discount > 0 ? 'package discount, and the ' : ''}reactions and comments on ${name} itself, will be lost.`,
            run: () => breakApartPackage(id)
        }]
    });
}

function explainPrice(pack, nested) {
    const paid = Number.isSafeInteger(pack.totalCents) && Number.isSafeInteger(pack.dueCents)
        ? `Costs ${formatCents(pack.totalCents)}, with ${formatCents(pack.totalCents - pack.dueCents)} paid so far. ` : '';
    if (nested) return `${paid}${pack.status === 'idea' ? 'An idea in the package it is in, so it isn’t counted.' : ''}`.trim();
    if (pack.counts === false) return planText(`${paid}Not in this {plan}’s total. Confirm it to pay it here.`);
    if (pack.separate === 'store') return planText(`${paid}This {plan} is for a different store, so it is paid on the original {plan}.`);
    if (pack.separate === 'package') return planText(`${paid}This is a published package that others use too, so it isn’t paid here.`);
    if (pack.dueCents < 0) return planText(`${paid}This credit lowers what is due here. When this {plan} is paid, it is used for the {plans} that owe money.`);
    return planText(`${paid}Its balance is part of this {plan}’s total. Paying here pays the original {plan} too.`);
}

/** Open a linked package, or a package inside one. */
export function openLinked(id, trail = []) {
    const current = view;
    const tile = current?.packages.find(pack => pack.id === id);
    const pack = tile || trail.at(-1)?.packages?.find(entry => entry.id === id);
    if (!pack) return;
    const nested = trail.length > 0;
    const actions = [];
    if (!nested && current.canManage) {
        const confirmed = pack.counts !== false;
        actions.push({ label: confirmed ? 'Move to Ideas' : 'Confirm', run: async () => {
            if (!await setLinkedPlanStatus(id, confirmed ? 'idea' : 'confirmed')) throw new Error('That change didn’t go through. Please try again.');
        } });
        actions.push({
            label: 'Unlink package', confirmLabel: 'Confirm unlink', confirm: 'This removes the package from this plan only. The original plan is unchanged.',
            run: async () => {
                await request(current, { method: 'DELETE', body: { id } });
                if (view !== current) return;
                current.packages = current.packages.filter(item => item.id !== id);
                current.linkedDueCents = null; // unknown until the plans are added up again below
                changed();
                await reload(current);
            }
        });
    }
    if (pack.sourcePlanId) actions.push({ label: 'Open original plan', href: buildPlanShareUrl(window.location.origin, pack.sourcePlanId, 'present') });
    const previous = trail.at(-1);
    let shown = { items: [], ...pack, ...(nested ? { reactions: 0, comments: null } : {}) };
    const detail = showPackageDetail({
        pack: shown, price: nested ? formatDue(pack.dueCents) : priceOf(pack),
        priceNote: explainPrice(pack, nested),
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
    if (view === current) await reload(current);
}

/** Redraw every place linked plans are shown. */
function changed() {
    rerender();
    updateBalance();
    window.dispatchEvent(new CustomEvent('linked-plans-changed'));
}

/** Load again after a change made here, ignoring anything requested before it. */
async function reload(current) {
    current.linkRevision++;
    await load(current);
}

async function load(current) {
    const revision = current.linkRevision;
    try {
        const data = await request(current);
        if (view !== current || revision !== current.linkRevision) return;
        apply(current, data);
    } catch {
        if (view !== current || revision !== current.linkRevision || current.stale) return;
        current.stale = true;
        if (current.packages.length) changed();
    }
}

function apply(current, data) {
    const packages = data.packages || [];
    const accessChanged = current.canManage !== data.canManage;
    const isChanged = current.stale || accessChanged || JSON.stringify(current.packages) !== JSON.stringify(packages);
    current.packages = packages;
    current.linkedDueCents = data.linkedDueCents ?? null;
    current.stale = false;
    current.canManage = data.canManage;
    if (accessChanged) window.dispatchEvent(new CustomEvent('plan-packages-ready'));
    if (isChanged && (packages.length || current.hadPackages)) changed();
    current.hadPackages = packages.length > 0;
}

/** Resolves once the open plan's links are known. */
export async function linkedPlansLoaded() {
    showPlanPackages();
    await firstLoad;
    return getPlanPackages(state.session.id);
}

export const refreshLinkedPlans = () => (view ? reload(view) : Promise.resolve());

async function refresh(current = view) {
    if (!current) return;
    if (current.loading) {
        current.refreshAgain = true;
        return;
    }
    current.loading = true;
    try {
        await load(current);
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

function forget() {
    view?.controller.abort();
    view = null;
    firstLoad = null;
    clearInterval(timer);
    closePackageDetail();
}

/** The plan view closed. The plan panel still shows its linked plans. */
export function stopPlanPackages() {
    closePackageDetail();
}

export function showPlanPackages() {
    const { id, user } = state.session;
    const userId = user?.isAuthenticated ? user.id : null;
    if (view?.id === (id || undefined) && view?.userId === (id ? userId : undefined)) return;
    const hadPackages = Boolean(view?.packages.length);
    forget();
    if (id) view = { id, userId, controller: new AbortController(), packages: [], linkedDueCents: 0, linkRevision: 0, hadPackages };
    if (hadPackages) changed();
    else updateBalance();
    if (!id) return;
    const current = view;
    firstLoad = refresh(current);
    timer = setInterval(() => {
        if (!document.hidden && !current.loading && (current.packages.length || current.stale)) void refresh(current);
    }, 45000);
}

/** The plan view is on screen: draw linked plans in it too. */
export function initPlanPackages(renderItems) {
    rerender = () => { if (document.body.classList.contains('presentation-active')) renderItems(); };
    total ||= document.getElementById('presentation-bundle-total');
    updateBalance();
}

for (const name of ['userLoggedIn', 'userLoggedOut', 'sessionReady']) document.addEventListener(name, showPlanPackages);
window.addEventListener('plan-saved', showPlanPackages);
window.addEventListener('plan-packages-changed', event => { if (view?.id === event.detail.parentId) void reload(view); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && view) void refresh(); });
wireStatusControl('button.linked-plan-status', openLinkedStatusMenu);
