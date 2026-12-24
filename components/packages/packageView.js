// The parts packages share wherever they appear: the activity line, the included-items
// carousel, the read-only plan, and the detail view for packages in a plan.
import { state, getRecordById } from '../../state.js';
import { planText } from '../../utils/planWording.js';
import { fetchImagesForRecord } from '../../api.js';
import { applyCloudinaryFitTransform } from '../../utils/imageOptimizer.js';

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
export const formatCents = cents => Number.isSafeInteger(cents) ? money.format(cents / 100) : null;
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

export function element(tag, text = '', className = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    if (className) node.className = className;
    return node;
}

/** "👍🎉 12 reactions · 💬 4 comments" across the whole package. */
export function activityText({ reactions, comments, topEmojis = [] }) {
    return [
        reactions ? `${topEmojis.join('')} ${plural(reactions, 'reaction')}`.trim() : '0 reactions',
        ...(comments == null ? [] : [`💬 ${plural(comments, 'comment')}`])
    ].join(' · ');
}

export async function packageItemImage(item) {
    if (item.image) return item.image;
    const record = getRecordById(item.planItemId) || getRecordById(item.itemId) || item.record;
    if (!record) return null;
    try {
        const { imageUrls = [] } = await fetchImagesForRecord(record, state.records.all, new Map());
        return imageUrls.find(url => url && !/\/video\/upload\/|\.(mov|mp4|m4v|webm)(\?|$)/i.test(url)) || null; // some items lead with a video
    } catch { return null; }
}

const setPhoto = (node, url, width) => { if (url) { node.style.backgroundImage = `url("${CSS.escape(applyCloudinaryFitTransform(url, `w_${width},c_fit,f_auto,q_auto`))}")`; node.classList.add('has-photo'); } };

/** Everything in the package, side by side. `open(entry)` returns what selecting a card does, or null. */
export function includedCarousel(items, packages = [], open = () => null) {
    const section = element('section', '', 'package-included');
    section.append(element('h3', `What’s included (${items.length + packages.length})`));
    if (!items.length && !packages.length) {
        section.append(element('p', 'This package doesn’t have any items yet.'));
        return section;
    }
    const row = element('ul', '', 'package-carousel');
    row.tabIndex = 0;
    row.setAttribute('aria-label', 'Included items');
    const add = (entry, name, meta, isPackage) => {
        const action = open(entry);
        const card = element(action ? 'button' : 'div', '', `package-carousel-card${isPackage ? ' is-package' : ''}`);
        if (action) { card.type = 'button'; card.addEventListener('click', action); }
        const photo = element('span', isPackage ? '📦' : '', 'package-carousel-photo');
        photo.setAttribute('aria-hidden', 'true');
        card.append(photo, element('strong', name), element('span', meta, 'package-carousel-meta'));
        const slot = element('li');
        slot.append(card);
        row.append(slot);
        if (!isPackage) void packageItemImage(entry).then(url => setPhoto(photo, url, 300));
    };
    items.forEach(item => add(item, item.name, item.nested ? 'Package' : item.perGuest ? 'Per guest' : `×${item.quantity}`, item.nested));
    packages.forEach(pack => add(pack, pack.name || 'Unavailable package',
        pack.private ? 'Private package' : pack.unavailable ? 'Unavailable' : `Package · ${plural(pack.count, 'item')}`, true));
    section.append(row);
    return section;
}

const formatDate = value => {
    const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00:00` : value);
    return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
};

/** Notes, schedule, tasks and comments, for packages shared with full detail. */
export function fullPlanSections(full) {
    const wrapper = element('div', '', 'package-full-plan');
    const add = (title, rows, build) => {
        if (!rows?.length) return;
        const details = document.createElement('details');
        details.append(element('summary', `${title} (${rows.length})`));
        const list = element('ul');
        list.append(...rows.map(row => {
            const item = element('li');
            const [heading, body] = build(row);
            item.append(element('strong', heading));
            if (body) item.append(element('span', body));
            return item;
        }));
        details.append(list);
        wrapper.append(details);
    };
    add('Schedule', full.schedule, row => [row.item, [row.date && formatDate(row.date), [row.start, row.end].filter(Boolean).join(' to ')].filter(Boolean).join(', ')]);
    add('Notes', full.notes, row => [row.item, row.text]);
    add('Tasks', full.tasks, row => [row.name, [row.status.replaceAll('_', ' '), row.due && `due ${formatDate(row.due)}`].filter(Boolean).join(', ')]);
    add('Comments', full.comments, row => [row.author, row.text]);
    return wrapper;
}

let openDialog = null;
export const closePackageDetail = () => openDialog?.close();

/**
 * The detail view for a package in a plan, laid out like an item's: photo, name, price,
 * activity, what's included, description, then actions.
 * @param {{ pack, price, priceNote, title?, open?, actions?, back?, returnFocus? }} options
 */
export function showPackageDetail({ pack, price, priceNote, title, open, actions = [], back, returnFocus }) {
    openDialog?.close();
    const dialog = element('dialog', '', 'link-plan-dialog package-detail');
    openDialog = dialog;
    const hero = element('div', '', 'package-detail-hero');
    hero.setAttribute('aria-hidden', 'true');
    const close = element('button', '×', 'package-detail-close');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close');
    close.addEventListener('click', () => dialog.close());
    const heading = element('h2', pack.name || 'Unavailable package');
    heading.id = 'package-detail-title';
    dialog.setAttribute('aria-labelledby', heading.id);
    if (title) heading.append(title);
    const body = element('div', '', 'package-detail-body');
    if (back) {
        const button = element('button', `‹ ${back.label}`, 'package-detail-back');
        button.type = 'button';
        button.addEventListener('click', back.run);
        body.append(button);
    }
    body.append(element('p', pack.instance ? 'Package' : 'Linked package', 'plan-packages-kicker'), heading, element('p', price, 'package-detail-price'));
    if (priceNote) body.append(element('p', priceNote));
    if (!pack.unavailable) body.append(element('p', activityText(pack), 'package-activity'));
    const contents = element('div', '', 'package-detail-contents');
    contents.setAttribute('aria-live', 'polite');
    const status = element('p', '', 'link-plan-status');
    status.setAttribute('role', 'status');
    const footer = element('div', '', 'link-plan-actions');
    body.append(contents, status);
    dialog.append(hero, close, body, footer);

    const draw = view => {
        contents.replaceChildren();
        if (view.unavailable) return contents.append(element('p', planText('The original {plan} could not be loaded.')));
        if (view.private) return contents.append(element('p', planText('This is a private package. Only collaborators on the original {plan} can see what’s inside.')));
        contents.append(includedCarousel(view.items, view.packages, open));
        if (view.description) contents.append(element('p', view.description, 'package-detail-description'));
        if (view.full) contents.append(fullPlanSections(view.full));
        hero.replaceChildren(...view.items.slice(0, 4).map(item => {
            const photo = element('span');
            void packageItemImage(item).then(url => setPhoto(photo, url, 500));
            return photo;
        }));
    };
    draw(pack);

    let busy = false;
    actions.forEach(({ label, href, confirm, confirmLabel, run }) => {
        if (href) {
            const link = element('a', label);
            link.href = href;
            footer.append(link);
            return;
        }
        const button = element('button', label);
        button.type = 'button';
        button.addEventListener('click', async () => {
            if (confirm && button.dataset.confirm !== 'true') {
                footer.querySelectorAll('[data-confirm]').forEach(other => { other.textContent = other.dataset.label; delete other.dataset.confirm; });
                button.dataset.confirm = 'true';
                button.dataset.label = label;
                button.textContent = confirmLabel;
                status.textContent = confirm;
                return;
            }
            busy = true;
            const buttons = [close, ...footer.querySelectorAll('button')];
            buttons.forEach(control => { control.disabled = true; });
            try {
                await run();
                busy = false;
                dialog.close();
            } catch (error) {
                status.textContent = error.message;
            } finally {
                busy = false;
                buttons.forEach(control => { control.disabled = false; });
            }
        });
        footer.append(button);
    });
    footer.hidden = !footer.children.length;
    dialog.addEventListener('keydown', event => { if (event.key === 'Escape') event.stopPropagation(); });
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
    dialog.addEventListener('close', () => {
        if (openDialog === dialog) openDialog = null;
        dialog.remove();
        returnFocus?.();
    }, { once: true });
    document.body.append(dialog);
    dialog.showModal();
    return { dialog, draw, status };
}
