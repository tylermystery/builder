// The full-screen view of an activity: the item window laid out as a page that sells it.
// The booking side is the item window's own (price, options, schedule, Add to Plan), so nothing
// about booking is duplicated here. This adds the opening, the story beside it and the closing
// band, and keeps them in step with what modal.js writes into the window.
//
// The address says whether it is open (?full=1), so it can be linked to, shared and reloaded.
import { brandStory, fillWith, splitTraits } from '../utils/brandStory.mjs';
import { getBaseCloudinaryUrl, playableClip } from '../utils/imageOptimizer.js';
import { homeStoreId } from '../utils/appRoot.js';
import { loadClientWords } from './clientQuotes.js';

const byId = id => document.getElementById(id);
const overlay = () => byId('detail-modal-overlay');
const QUOTES = 3;
const FIRST_QUOTES = 5;
const FAQS = 5;
let mounted = null; // { recordId, nodes, stop }

function el(tag, props = {}, ...children) {
    const { data, ...rest } = props;
    const node = Object.assign(document.createElement(tag), rest);
    Object.assign(node.dataset, data);
    node.append(...children.filter(child => child !== null && child !== undefined && child !== false));
    return node;
}

/** A large still of a catalog photo, whatever crop the item window asked for. Videos and animations give their first frame. */
export function largePhoto(url, size = 'w_1800,h_1400') {
    if (!url?.includes('res.cloudinary.com') || !url.includes('/upload/')) return url;
    return getBaseCloudinaryUrl(url).replace('/upload/', `/upload/c_limit,${size},f_jpg,q_auto/`);
}

// The rest wait behind a button, so the page stays quick to open.
const FIRST_PHOTOS = 12;

const loads = url => new Promise(resolve => {
    const image = new Image();
    const timer = setTimeout(() => done(false), 12000);
    const done = ok => { clearTimeout(timer); resolve(ok); };
    image.onload = () => done(image.naturalWidth > 1);
    image.onerror = () => done(false);
    image.src = url;
});

const backgroundUrl = node => /url\((['"]?)(.*?)\1\)/.exec(node?.style.backgroundImage || '')?.[2] || '';

/** What the item window shows now. */
function readWindow() {
    const description = byId('modal-item-description').cloneNode(true);
    const { traits, length } = splitTraits(description.textContent);
    // The traits are shown under the name instead, so take exactly those letters off the front.
    let left = length;
    const walker = document.createTreeWalker(description, NodeFilter.SHOW_TEXT);
    while (left > 0 && walker.nextNode()) {
        const cut = Math.min(left, walker.currentNode.length);
        walker.currentNode.deleteData(0, cut);
        left -= cut;
    }
    return {
        name: byId('modal-item-name').textContent.trim(),
        // "$70.00 / per guest" reads "$70 per guest" in a headline.
        price: byId('modal-item-price').textContent.replace(/\s+/g, ' ').replace(/ ?\/ ?per /i, ' per ').replace(/\.00(?!\d)/, '').trim(),
        facts: [...byId('modal-key-facts').children].map(fact => fact.textContent),
        traits,
        description: description.innerHTML,
        photos: [...byId('modal-thumbnail-strip').querySelectorAll('.thumbnail-img:not(.thumbnail-collage)')].map(backgroundUrl).filter(Boolean),
        ready: !document.querySelector('#modal-main-image .modal-image-loading-placeholder'),
    };
}

function section(title, className, ...children) {
    return el('section', { className: `fv-section ${className}` }, el('h3', { textContent: title }), ...children);
}

function scrollBehavior() {
    return matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
}

function mount(record, { brand, ask, openPhoto }) {
    const content = overlay().querySelector('.modal-content');
    const card = content.querySelector('.modal-sidebar-column');
    const story = brandStory(brand);
    const onBrandSite = Boolean(story) && homeStoreId() === brand.storeId;
    const site = path => onBrandSite ? path : `${brand.siteUrl}${path}`;
    const away = onBrandSite ? {} : { target: '_blank', rel: 'noopener' };
    if (story?.font && !document.querySelector('link[data-full-view-font]')) {
        document.head.append(el('link', { rel: 'stylesheet', href: story.font, data: { fullViewFont: '' } }));
    }
    overlay().dataset.look = story?.look || '';

    const toBooking = () => {
        card.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
        card.classList.remove('fv-pointed');
        void card.offsetWidth; // restart the highlight when pressed again
        card.classList.add('fv-pointed');
        (byId('modal-add-to-plan-btn')?.offsetParent ? byId('modal-add-to-plan-btn') : card).focus({ preventScroll: true });
    };
    const planButton = () => el('button', { type: 'button', className: 'fv-button fv-button-main', textContent: 'Plan this event', onclick: toBooking });
    const askButton = () => story
        ? el('a', { className: 'fv-button', textContent: 'Ask a question', href: `${site(story.contact)}?${new URLSearchParams({ about: record.fields.Name || '' })}`, ...away })
        : el('button', { type: 'button', className: 'fv-button', textContent: 'Ask a question', onclick: ask });

    const title = el('p', { className: 'fv-title', role: 'heading', ariaLevel: '1' });
    const traits = el('p', { className: 'fv-traits' });
    const facts = el('ul', { className: 'fv-facts' });
    const heroPhoto = el('div', { className: 'fv-photo' });
    const brandName = story
        ? el('a', { className: 'fv-brand', textContent: brand.name, href: site('/'), ...away })
        : el('span', { className: 'fv-brand', textContent: brand.name });
    const hero = el('header', { className: 'fv-hero' },
        heroPhoto,
        el('div', { className: 'fv-opening' }, brandName, title, traits, facts, el('div', { className: 'fv-buttons' }, planButton(), askButton())));

    const lead = el('div', { className: 'fv-lead' });
    const gallery = el('div', { className: 'fv-gallery', hidden: true });
    const allPhotos = el('button', { type: 'button', className: 'fv-all-photos', hidden: true });
    const clipToggle = el('button', { type: 'button', className: 'fv-clip-toggle', hidden: true });
    const quotes = el('div');
    const faqs = el('div');
    const included = story && section('What’s included', 'fv-included',
        el('ul', {}, ...story.included.map(text => el('li', { textContent: text }))),
        el('p', { className: 'fv-terms' }, `${story.terms.join(' ')} `, el('a', { textContent: 'Booking policy', href: site(story.policy), ...away })));
    const main = el('div', { className: 'fv-story' }, lead, gallery, allPhotos, clipToggle, quotes, included, faqs);

    const closing = el('footer', { className: 'fv-closing' },
        el('p', { className: 'fv-closing-line', textContent: 'Want to talk it through first?' }),
        el('div', { className: 'fv-buttons' }, askButton(), story && el('a', { className: 'fv-button', href: story.tel, textContent: `Call or text ${story.phone}` })),
        story && el('p', { className: 'fv-credit', textContent: `${brand.name}, powered by WTFun` }));

    const barPrice = el('span', { className: 'fv-bar-price' });
    const bar = el('div', { className: 'fv-bar' }, barPrice, planButton());

    content.prepend(hero, main);
    content.append(closing);
    overlay().append(bar);
    card.tabIndex = -1;

    /* ---------- Photos ---------- */
    // Clips play silently while they are on screen, unless the visitor prefers less motion or pauses them.
    let playing = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    const onScreen = new Set();
    const playClips = () => content.querySelectorAll('.fv-hero video, .fv-gallery video').forEach(video => {
        if (playing && onScreen.has(video)) video.play().catch(() => {});
        else video.pause();
    });
    const clips = new IntersectionObserver(entries => {
        for (const { target, isIntersecting } of entries) onScreen[isIntersecting ? 'add' : 'delete'](target);
        playClips();
    }, { root: content, threshold: 0.25 });
    const labelToggle = () => { clipToggle.textContent = playing ? 'Pause videos' : 'Play videos'; };
    clipToggle.onclick = () => { playing = !playing; labelToggle(); playClips(); };
    labelToggle();
    let photoKey = null;
    const showPhotos = async (urls, name) => {
        const own = urls.map(url => largePhoto(url));
        const key = own.join(' ');
        if (key === photoKey) return;
        photoKey = key;
        allPhotos.hidden = true;
        const spare = story?.photos?.[record.id] || [];
        const check = async list => (await Promise.all(list.map(async url => await loads(url) && url))).filter(Boolean);
        let usable = await check(own.slice(0, FIRST_PHOTOS));
        if (!usable.length) usable = await check(spare);
        if (photoKey !== key || mounted?.recordId !== record.id) return;
        const picture = (url, label, first) => {
            const image = el('img', { src: url, alt: label, decoding: 'async' });
            const clip = playableClip(url, first ? 1280 : 960);
            const button = el('button', { type: 'button', className: first ? 'fv-photo-button' : 'fv-gallery-photo', ariaLabel: `${clip ? 'Play video' : 'Enlarge photo'}: ${label}`, onclick: () => openPhoto(url, label) }, image);
            if (clip) {
                // The still stays underneath, so there is always something to see.
                button.append(el('video', { muted: true, loop: true, playsInline: true, preload: 'none', src: clip, tabIndex: -1, ariaHidden: 'true' }));
                clips.observe(button.lastChild);
            }
            return button;
        };
        heroPhoto.replaceChildren(...usable.slice(0, 1).map(url => picture(url, name, true)));
        hero.classList.toggle('fv-no-photo', !usable.length);
        const rest = usable.slice(1);
        const fill = photos => {
            gallery.replaceChildren(...photos.map((url, index) => picture(url, `${name}, photo ${index + 2}`)));
            gallery.hidden = !photos.length;
            clipToggle.hidden = !hero.querySelector('video') && !gallery.querySelector('video');
        };
        fill(rest);
        const more = own.slice(FIRST_PHOTOS);
        allPhotos.hidden = !more.length;
        allPhotos.disabled = false;
        allPhotos.textContent = `Show all ${own.length} photos`;
        allPhotos.onclick = async () => {
            allPhotos.disabled = true;
            allPhotos.textContent = 'Loading photos…';
            const extra = await check(more);
            if (photoKey !== key || mounted?.recordId !== record.id) return;
            fill([...rest, ...extra]);
            allPhotos.hidden = true;
            gallery.children[rest.length]?.focus({ preventScroll: true });
        };
    };

    /* ---------- Keep in step with the window ---------- */
    let queued = 0;
    const sync = () => {
        queued = 0;
        const now = readWindow();
        if (!now.name) return;
        title.textContent = now.name;
        title.classList.toggle('is-long', now.name.length > 24);
        traits.textContent = now.traits.join(' · ');
        traits.hidden = !now.traits.length;
        facts.replaceChildren(...[now.price, ...now.facts].filter(Boolean).map(text => el('li', { textContent: text })));
        barPrice.textContent = now.price;
        if (lead.innerHTML !== now.description) lead.innerHTML = now.description;
        if (now.photos.length || now.ready) void showPhotos(now.photos, now.name);
    };
    const queue = () => { queued ||= requestAnimationFrame(sync); };
    const watcher = new MutationObserver(queue);
    for (const id of ['modal-item-name', 'modal-item-price', 'modal-key-facts', 'modal-item-description']) watcher.observe(byId(id), { childList: true, characterData: true, subtree: true });
    watcher.observe(byId('modal-thumbnail-strip'), { childList: true });
    watcher.observe(byId('modal-main-image'), { childList: true });

    const inView = new IntersectionObserver(([entry]) => bar.classList.toggle('is-away', entry.isIntersecting), { root: content, rootMargin: '0px 0px -80px' });
    inView.observe(card);

    /* ---------- Clients' words ---------- */
    void loadClientWords(record).then(words => {
        if (mounted?.recordId !== record.id) return;
        const said = fillWith(words.quotes, story?.quotes, QUOTES);
        if (said.length) {
            const figures = said.map((quote, index) => el('figure', { hidden: index >= FIRST_QUOTES },
                el('blockquote', { textContent: `“${quote.text}”`, className: quote.text.length > 220 ? 'is-long' : '' }),
                el('figcaption', { textContent: quote.credit })));
            const more = said.length > FIRST_QUOTES && el('button', { type: 'button', className: 'fv-button fv-more-quotes', textContent: `Show ${said.length - FIRST_QUOTES} more`, onclick: () => {
                figures.forEach(figure => { figure.hidden = false; });
                more.remove();
            } });
            quotes.replaceWith(section('What clients say', 'fv-quotes', ...figures, more));
        }
        const asked = fillWith(words.faqs, story?.faqs, FAQS);
        if (asked.length) faqs.replaceWith(section('Good to know', 'fv-faqs', ...asked.map(({ question, answer }) => el('details', {},
            el('summary', { textContent: question }), el('p', { textContent: answer })))));
    });

    mounted = {
        recordId: record.id,
        stop() {
            watcher.disconnect();
            inView.disconnect();
            clips.disconnect();
            cancelAnimationFrame(queued);
            [hero, main, closing, bar].forEach(node => node.remove());
            card.classList.remove('fv-pointed');
            card.removeAttribute('tabindex');
        },
    };
    sync();
}

/** Draw the view around the open item. Drawing the same item again leaves it, and your place in it, alone. */
export function openFullView(record, helpers) {
    if (mounted?.recordId === record.id) return;
    closeFullView();
    mount(record, helpers);
}

export function closeFullView() {
    mounted?.stop();
    mounted = null;
}
