// The full-screen view of an activity: the item window laid out as a page that sells it.
// The booking side is the item window's own (price, options, schedule, Add to Plan), so nothing
// about booking is duplicated here. This adds the opening, the story beside it and the closing
// band, and keeps them in step with what modal.js writes into the window.
//
// A published event uses the same page with its own words, look and plan (eventPage.js).
//
// The address says whether it is open (?full=1), so it can be linked to, shared and reloaded.
import { brandStory, fillWith, splitTraits } from '../utils/brandStory.mjs';
import { getBaseCloudinaryUrl, playableClip } from '../utils/imageOptimizer.js';
import { homeStoreId } from '../utils/appRoot.js';
import { loadClientWords } from './clientQuotes.js';
import { eventWardrobe, readEventPage } from './eventPage.js';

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

/** An event's photos side by side, whatever their shape: swipe, scroll or use the arrows. */
function photoRow(gallery) {
    gallery.classList.add('fv-row');
    const arrow = (label, path, step) => {
        const button = el('button', { type: 'button', className: 'fv-row-arrow', ariaLabel: label, onclick: () => {
            // The next photo that starts beyond the edge, or the last one before it.
            const starts = [...gallery.children].map(photo => photo.offsetLeft - gallery.offsetLeft);
            const at = gallery.scrollLeft;
            const to = step > 0 ? starts.find(start => start > at + 8) : starts.findLast(start => start < at - 8);
            gallery.scrollTo({ left: to ?? (step > 0 ? gallery.scrollWidth : 0), behavior: scrollBehavior() });
        } });
        button.innerHTML = `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
        return button;
    };
    const back = arrow('Previous photos', 'M15 5l-7 7 7 7', -1);
    const next = arrow('More photos', 'M9 5l7 7-7 7', 1);
    const arrows = el('div', { className: 'fv-row-arrows', hidden: true }, back, next);
    const measure = () => {
        const room = gallery.scrollWidth - gallery.clientWidth;
        arrows.hidden = gallery.hidden || room < 4;
        back.disabled = gallery.scrollLeft < 4;
        next.disabled = gallery.scrollLeft > room - 4;
    };
    gallery.addEventListener('scroll', measure, { passive: true });
    gallery.addEventListener('load', measure, true); // a photo's width is known once it loads
    const sized = new ResizeObserver(measure);
    sized.observe(gallery);
    return { node: el('div', { role: 'group', ariaLabel: 'Photos', className: 'fv-photo-row' }, gallery, arrows), measure, stop: () => sized.disconnect() };
}

function scrollBehavior() {
    return matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
}

function mount(record, { brand, ask, openPhoto, plan, headline }) {
    const content = overlay().querySelector('.modal-content');
    const card = content.querySelector('.modal-sidebar-column');
    const event = record.fields['Item Type'] === 'Event' ? readEventPage(record, plan) : null;
    // A brand's storewide words are about booking its activities, not about coming to an event.
    const story = event ? null : brandStory(brand);
    const onBrandSite = Boolean(story) && homeStoreId() === brand.storeId;
    const site = path => onBrandSite ? path : `${brand.siteUrl}${path}`;
    const away = onBrandSite ? {} : { target: '_blank', rel: 'noopener' };
    if (story?.font && !document.querySelector('link[data-full-view-font]')) {
        document.head.append(el('link', { rel: 'stylesheet', href: story.font, data: { fullViewFont: '' } }));
    }
    overlay().dataset.look = story?.look || '';
    if (event) overlay().dataset.event = event.ended ? 'ended' : event.ticket ? 'ticket' : 'rsvp';

    const toBooking = () => {
        card.scrollIntoView({ behavior: scrollBehavior(), block: 'start' });
        card.classList.remove('fv-pointed');
        void card.offsetWidth; // restart the highlight when pressed again
        card.classList.add('fv-pointed');
        const first = event ? card.querySelector('.modal-rsvp-primary .rsvp-btn') : byId('modal-add-to-plan-btn');
        (first?.offsetParent ? first : card).focus({ preventScroll: true });
    };
    const ticketLink = () => el('a', { className: 'fv-button fv-button-main', textContent: 'Get tickets', href: event.ticket.href });
    const planButton = () => event?.ended ? null : event?.ticket ? ticketLink() : el('button', { type: 'button', className: 'fv-button fv-button-main', textContent: event ? 'RSVP' : 'Plan this event', onclick: toBooking });
    const askButton = () => story
        ? el('a', { className: 'fv-button', textContent: 'Ask a question', href: `${site(story.contact)}?${new URLSearchParams({ about: record.fields.Name || '' })}`, ...away })
        : el('button', { type: 'button', className: 'fv-button', textContent: 'Ask a question', onclick: ask });

    const title = el('p', { className: 'fv-title', role: 'heading', ariaLevel: '1' });
    const traits = el('p', { className: 'fv-traits' });
    const facts = el('ul', { className: 'fv-facts' });
    const tagline = event && el('p', { className: 'fv-tagline' });
    const heroPhoto = el('div', { className: 'fv-photo' });
    const brandName = story
        ? el('a', { className: 'fv-brand', textContent: brand.name, href: site('/'), ...away })
        : event?.presenter ? el('a', { className: 'fv-brand', textContent: event.presenter.name, href: event.presenter.href })
            : el('span', { className: 'fv-brand', textContent: brand.name });
    const when = event && (event.day || event.time) && el('div', { className: 'fv-when' },
        event.day && el('span', { className: 'fv-date', ariaHidden: 'true' }, el('span', { textContent: event.day.month }), el('b', { textContent: event.day.day })),
        el('p', {}, event.day && el('strong', { textContent: event.day.full }), event.time && el('span', { textContent: event.time }), event.place && el('span', { textContent: event.place })));
    const hero = el('header', { className: 'fv-hero' },
        heroPhoto,
        el('div', { className: 'fv-opening' }, brandName, title, tagline, when, traits, facts, el('div', { className: 'fv-buttons' }, planButton(), askButton())));

    const lead = el('div', { className: 'fv-lead' });
    const gallery = el('div', { className: 'fv-gallery', hidden: true });
    const allPhotos = el('button', { type: 'button', className: 'fv-all-photos', hidden: true });
    const clipToggle = el('button', { type: 'button', className: 'fv-clip-toggle', hidden: true });
    const quotes = el('div');
    const faqs = el('div');
    const included = story && section('What’s included', 'fv-included',
        el('ul', {}, ...story.included.map(text => el('li', { textContent: text }))),
        el('p', { className: 'fv-terms' }, `${story.terms.join(' ')} `, el('a', { textContent: 'Booking policy', href: site(story.policy), ...away })));
    const carousel = event && photoRow(gallery);
    // An event's parts can be put in another order, or left out (utils/eventPageDesign.mjs).
    const parts = event && { plan: el('div'), ideas: el('div'), photos: el('div', {}, carousel.node, allPhotos, clipToggle), words: el('div', {}, quotes, faqs) };
    const main = el('div', { className: 'fv-story' }, lead, ...(event ? Object.values(parts) : [gallery, allPhotos, clipToggle, quotes, included, faqs]));

    const lastLine = el('p', { className: 'fv-closing-line', textContent: !event ? 'Want to talk it through first?' : event.ended ? 'You missed this one. Ask about the next.' : 'See you there?' });
    const closing = el('footer', { className: 'fv-closing' },
        lastLine,
        el('div', { className: 'fv-buttons' }, event && planButton(), askButton(), story && el('a', { className: 'fv-button', href: story.tel, textContent: `Call or text ${story.phone}` })),
        story && el('p', { className: 'fv-credit', textContent: `${brand.name}, powered by WTFun` }));

    const barPrice = el('span', { className: 'fv-bar-price' });
    const bar = el('div', { className: 'fv-bar' }, barPrice, planButton());

    content.prepend(hero, main);
    content.append(closing);
    overlay().append(bar);
    card.tabIndex = -1;
    const tickets = event?.ticket && !event.ended ? el('div', { className: 'fv-tickets' }, el('strong', { textContent: event.ticket.label }), ticketLink()) : null;
    if (tickets) card.append(tickets);

    /* ---------- What is planned, and who is coming (events) ---------- */
    let going = '';
    const showLineup = async (lineup, read, heading, note, ...actions) => {
        const place = el('div');
        lineup.append(place);
        const items = await read().catch(() => []);
        if (mounted?.recordId !== record.id || !items.length) return place.remove();
        place.replaceWith(section(heading, 'fv-planned', note && el('p', { textContent: note }),
            el('ul', {}, ...items.map(({ name, photo }) => el('li', { className: photo ? '' : 'is-plain' },
                photo && el('img', { src: largePhoto(photo, 'w_800,h_600'), alt: '', loading: 'lazy', decoding: 'async', onerror: ({ target }) => { target.parentNode.className = 'is-plain'; target.remove(); } }),
                el('span', { textContent: name })))), ...actions));
    };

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
    let openingPhotos = 0;
    let layout = 'side';
    // Without a photo in the opening, it is the first of the others.
    const placePhotos = () => {
        const without = !openingPhotos || layout === 'plain';
        hero.classList.toggle('fv-no-photo', without);
        const photo = heroPhoto.firstChild || gallery.querySelector('[data-lead]');
        if (!photo) return;
        photo.dataset.lead = '';
        photo.className = without ? 'fv-gallery-photo' : 'fv-photo-button';
        if (without && photo.parentNode !== gallery) gallery.prepend(photo);
        else if (!without && photo.parentNode !== heroPhoto) heroPhoto.replaceChildren(photo);
        gallery.hidden = !gallery.children.length;
        carousel?.measure();
    };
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
        openingPhotos = usable.length;
        placePhotos();
        const rest = usable.slice(1);
        const fill = photos => {
            const lead = gallery.querySelector('[data-lead]');
            gallery.replaceChildren(...(lead ? [lead] : []), ...photos.map((url, index) => picture(url, `${name}, photo ${index + 2}`)));
            gallery.hidden = !gallery.children.length;
            carousel?.measure();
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
            gallery.children[gallery.children.length - extra.length]?.focus({ preventScroll: true });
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
        facts.replaceChildren(...(event ? [event.ended ? 'This event has ended' : event.ticket ? event.ticket.label : now.price, design.hide.includes('going') ? '' : going, ...now.facts] : [headline || now.price, ...now.facts]).filter(Boolean).map(text => el('li', { textContent: text })));
        barPrice.textContent = event ? [event.day?.short, event.ended ? 'Ended' : event.ticket?.label || now.price].filter(Boolean).join(' · ') : now.price;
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

    /* ---------- What its collaborators chose ---------- */
    const wardrobe = event && eventWardrobe(overlay(), [hero, closing], event.planId);
    const standardLine = lastLine.textContent;
    let design = event?.design;
    /** Show a look and a design: what is saved, or what is being tried in the editor. */
    const showDesign = choices => {
        design = choices.design;
        wardrobe.wear(choices.style, choices.sway, design.pattern);
        layout = overlay().dataset.layout = design.layout;
        overlay().dataset.titleSize = design.title;
        tagline.textContent = design.tagline;
        tagline.hidden = !design.tagline;
        lastLine.textContent = event.ended ? standardLine : design.closing || standardLine;
        const order = design.order.map(id => parts[id]);
        if (order.some((node, index) => main.children[index + 1] !== node)) main.append(...order);
        for (const [id, node] of Object.entries(parts)) node.hidden = design.hide.includes(id);
        placePhotos();
        queue();
    };
    if (event) showDesign(event);

    /* ---------- Clients' words ---------- */
    void loadClientWords(record).then(words => {
        if (mounted?.recordId !== record.id) return;
        if (event) words = Object.fromEntries(['quotes', 'faqs'].map(key => [key, words[key].filter(entry => !entry.general)])); // only what is about this event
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

    let editing = null;
    mounted = {
        recordId: record.id,
        main,
        stop() {
            watcher.disconnect();
            inView.disconnect();
            clips.disconnect();
            carousel?.stop();
            cancelAnimationFrame(queued);
            [hero, main, closing, bar].forEach(node => node.remove());
            tickets?.remove();
            editing?.stop();
            wardrobe?.undress();
            for (const key of ['event', 'layout', 'titleSize']) delete overlay().dataset[key];
            card.classList.remove('fv-pointed');
            card.removeAttribute('tabindex');
        },
    };
    sync();
    if (event) {
        void showLineup(parts.plan, event.confirmed, event.ended ? 'What was planned' : 'What’s happening');
        // Ideas are for people to weigh in on, so they go once the day is over.
        if (!event.ended) void showLineup(parts.ideas, event.ideas, 'Still taking shape', 'These are ideas, not promises yet. Tell us which ones you would love to see.',
            el('button', { type: 'button', className: 'fv-all-photos', textContent: 'Share a thought', onclick: ask }));
        if (!event.ended) void event.going().then(label => {
            if (mounted?.recordId !== record.id || !label) return;
            going = label;
            sync();
        });
        // Its collaborators can change the page while looking at it.
        if (event.planId && localStorage.getItem('jwt')) void import('./eventPageEditor.js').then(async ({ offerPageEditor }) => {
            const offer = await offerPageEditor({ overlay: overlay(), event, showDesign });
            if (mounted?.recordId === record.id && mounted.main === main) editing = offer; else offer?.stop();
        }).catch(error => console.warn('[Event page] The editor is unavailable', error));
    }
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
