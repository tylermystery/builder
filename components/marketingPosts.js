// "Weekly post" on the store dashboard: choose an activity, its photos and a client's quote, and get
// a post written for each network. A person edits and approves it, then copies it and saves the
// photos. Nothing is sent to a network from here.
import { MAX_POST_PHOTOS, PLATFORMS, checkPost, lastPosted, photoFor, trackedLink, weekStatus } from '../utils/marketingPosts.mjs';

const endpoint = '/api/marketing-posts';
const PHOTOS_AT_ONCE = 12;
const day = value => new Date(value).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });

function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter(child => child !== null && child !== undefined && child !== false));
    return node;
}
const button = (label, onclick, className = 'btn-secondary') => el('button', { type: 'button', textContent: label, onclick, className });

export function mountMarketingPosts(container, { storeId } = {}) {
    let data = null;
    let choice = null; // { itemId, photos: [url], quote, note, options: { photos, quotes } | null, error }
    let busy = false;
    let turn = 0;
    const edits = new Map(); // words typed but not saved, by post
    const open = new Set(); // earlier posts opened on this page
    const status = el('p', { className: 'post-maker-status' });
    status.setAttribute('role', 'status');
    const body = el('div', { className: 'post-maker-body' });
    container.replaceChildren(el('div', { className: 'post-maker' }, status, body));
    const say = (message, error = false) => {
        status.textContent = message;
        status.classList.toggle('is-error', error);
    };

    async function request(payload, query = {}) {
        const token = localStorage.getItem('jwt');
        if (!token) throw new Error('Sign in as a store publisher to make posts.');
        let response;
        try {
            response = await fetch(payload ? endpoint : `${endpoint}?${new URLSearchParams({ storeId, ...query })}`, {
                method: payload ? 'POST' : 'GET',
                headers: { Authorization: `Bearer ${token}`, ...(payload ? { 'Content-Type': 'application/json' } : {}) },
                body: payload ? JSON.stringify({ ...payload, storeId }) : undefined,
            });
        } catch {
            throw new Error('Could not connect. Check your connection and try again.');
        }
        const result = await response.json().catch(() => null);
        if (!response.ok || !result) throw new Error(result?.error || 'The post maker is temporarily unavailable. Try again shortly.');
        return result;
    }

    async function load() {
        data = await request();
        render();
        if (!choice && data.items.length) await pick(data.items[0].id);
    }

    /** Runs one change. What was typed stays put if it's refused. */
    async function run(message, payload, done = '') {
        if (busy) return null;
        busy = true;
        container.inert = true;
        say(message);
        try {
            const { post } = await request(payload);
            if (payload.postId) edits.delete(payload.postId);
            if (payload.replaces) edits.delete(payload.replaces);
            data = await request();
            render();
            say(done);
            return post || true;
        } catch (error) {
            say(error.message, true);
            status.scrollIntoView?.({ block: 'center' });
            return null;
        } finally {
            busy = false;
            container.inert = false;
        }
    }

    /** Shows an activity's photos and quotes to choose from. */
    async function pick(itemId) {
        const mine = ++turn;
        choice = { itemId, photos: [], quote: null, note: choice?.note || '', options: null, error: '' };
        renderMaker();
        try {
            const options = await request(null, { itemId });
            if (mine !== turn) return;
            choice.options = options;
            choice.quote = options.quotes[0]?.text || null;
        } catch (error) {
            if (mine !== turn) return;
            choice.error = error.message;
        }
        renderMaker();
    }

    const maker = el('div', { className: 'post-maker-new' });

    function photoPicker() {
        const { photos } = choice.options;
        if (!photos.length) return el('p', { className: 'post-maker-hint', textContent: 'This activity has no photos in the media library yet. Add some, or choose another activity.' });
        const count = el('small', {});
        const grid = el('div', { className: 'post-maker-photos' });
        const name = data.items.find(item => item.id === choice.itemId)?.name;
        const boxes = [];
        const refresh = () => {
            count.textContent = `${choice.photos.length} of ${MAX_POST_PHOTOS} chosen. The first one you choose goes first.`;
            for (const { box, badge, url } of boxes) {
                const place = choice.photos.indexOf(url);
                box.checked = place >= 0;
                box.disabled = place < 0 && choice.photos.length >= MAX_POST_PHOTOS;
                badge.textContent = place >= 0 ? String(place + 1) : '';
            }
        };
        const more = button('Show more photos', () => show(PHOTOS_AT_ONCE), 'btn-link');
        function show(number) {
            for (const url of photos.slice(boxes.length, boxes.length + number)) {
                const box = el('input', { type: 'checkbox' });
                box.setAttribute('aria-label', `Photo ${boxes.length + 1} of ${name}`);
                const badge = el('span', { className: 'post-maker-badge' });
                box.onchange = () => {
                    choice.photos = box.checked ? [...choice.photos, url] : choice.photos.filter(entry => entry !== url);
                    refresh();
                };
                const image = el('img', { src: photoFor(url, 'instagram', { width: 240 }), alt: '', loading: 'lazy', width: 240, height: 300 });
                grid.append(el('label', {}, box, image, badge));
                boxes.push({ box, badge, url });
            }
            more.hidden = boxes.length >= photos.length;
            refresh();
        }
        show(PHOTOS_AT_ONCE);
        return el('div', {}, grid, el('div', { className: 'post-maker-row' }, count, more));
    }

    function quotePicker() {
        const group = `post-quote-${storeId}`;
        const option = (value, ...label) => {
            const radio = el('input', { type: 'radio', name: group, checked: choice.quote === value, onchange: () => { choice.quote = value; } });
            return el('label', {}, radio, el('span', {}, ...label));
        };
        return el('div', { className: 'post-maker-quotes' },
            ...choice.options.quotes.map(quote => option(quote.text, `“${quote.text}”`, el('small', { textContent: `${quote.credit}${quote.general ? ' · about your company, not this activity' : ''}` }))),
            option(null, choice.options.quotes.length ? 'No quote this time' : 'No approved quotes yet. The post is written without one.'));
    }

    function renderMaker() {
        const select = el('select', { id: 'post-maker-item', onchange: () => { void pick(select.value); } }, ...data.items.map(item =>
            el('option', { value: item.id, selected: item.id === choice.itemId, textContent: `${item.name} (${item.lastPosted ? `last shared ${day(item.lastPosted)}` : 'not shared yet'}${item.quotes ? ', has its own quote' : ''})` })));
        const note = el('input', { type: 'text', id: 'post-maker-note', maxLength: 300, value: choice.note, placeholder: 'For example: we have dates open in March', oninput: () => { choice.note = note.value; } });
        const write = button('Write the posts', async () => {
            if (!choice.photos.length) {
                say('Choose at least one photo first.', true);
                status.scrollIntoView?.({ block: 'center' });
                return;
            }
            const post = await run('Writing three posts. This takes about 15 seconds…', { action: 'draft', itemId: choice.itemId, photos: choice.photos, quote: choice.quote, note: choice.note }, 'Your posts are ready to check.');
            if (!post) return;
            choice.photos = [];
            choice.note = '';
            renderMaker();
            show(post);
        }, 'btn-primary');
        write.disabled = !choice.options?.photos.length;
        const step = (title, ...content) => el('fieldset', {}, el('legend', { textContent: title }), ...content);
        maker.replaceChildren(
            el('label', { htmlFor: select.id }, el('strong', { textContent: 'Activity' }), el('small', { textContent: 'The one that has waited longest comes first.' })), select,
            ...(choice.error ? [el('p', { className: 'is-error', textContent: choice.error }), button('Try again', () => pick(choice.itemId))]
                : !choice.options ? [el('p', { className: 'post-maker-hint', textContent: 'Loading photos and quotes…' })]
                    : [step('Photos', photoPicker()), step('Client quote', quotePicker()),
                        el('label', { htmlFor: note.id }, el('strong', { textContent: 'Anything to mention?' }), el('small', { textContent: 'Optional. Only write what’s true: it goes in the post.' })), note,
                        el('div', { className: 'post-maker-row' }, write)]));
    }

    async function copy(text, from) {
        const label = from.dataset.label || from.textContent;
        from.dataset.label = label;
        try {
            await navigator.clipboard.writeText(text);
            from.textContent = 'Copied';
        } catch {
            from.textContent = 'Couldn’t copy. Select the words instead';
        }
        setTimeout(() => { from.textContent = label; }, 2500);
    }

    const shareLink = (post, id) => trackedLink(post.link, post.campaign, id);

    function network(post, network_, words, changed) {
        const { id, name, limit, bioLink, width, height } = network_;
        const approved = post.status === 'approved';
        const area = el('textarea', { value: words[id], rows: 14, readOnly: approved });
        area.setAttribute('aria-label', `${name} post`);
        const count = el('small', {});
        const notes = el('ul', { className: 'post-maker-checks' });
        const refresh = () => {
            count.textContent = `${area.value.length.toLocaleString('en-US')} of ${limit.toLocaleString('en-US')} characters`;
            const found = approved ? [] : checkPost(area.value, { platformId: id, quote: post.quote, facts: `${post.facts} ${post.note}` });
            notes.replaceChildren(...found.map(({ message, stop }) => el('li', { className: stop ? 'is-stop' : '' }, el('strong', { textContent: stop ? 'Fix: ' : 'Check: ' }), message)));
        };
        area.oninput = () => { words[id] = area.value; refresh(); changed(); };
        refresh();
        const files = post.photos.map((url, index) => el('a', { href: photoFor(url, id, { name: `${post.campaign}-${id}-${index + 1}` }), textContent: post.photos.length > 1 ? `Photo ${index + 1}` : 'Photo', target: '_blank', rel: 'noopener' }));
        const sharedAt = post.posted?.[id];
        return el('div', { className: 'post-maker-network' }, el('h4', { textContent: name }),
            el('img', { src: photoFor(post.photos[0], id, { width: 480 }), alt: `First photo as ${name} shows it`, loading: 'lazy', width, height }),
            area, count, notes,
            approved && el('div', { className: 'post-maker-use' },
                button('Copy the words', event => copy(area.value, event.currentTarget), 'btn-primary'),
                bioLink && button('Copy the link for your bio', event => copy(shareLink(post, id), event.currentTarget)),
                el('p', {}, el('strong', { textContent: 'Save ' }), ...files.flatMap((file, index) => (index ? [' · ', file] : [file]))),
                sharedAt ? el('p', { className: 'post-maker-shared' }, `Shared ${day(sharedAt)} `, button('Undo', () => run('Saving…', { action: 'shared', postId: post.id, version: post.version, platform: id, done: false }), 'btn-link'))
                    : button(`I shared this on ${name}`, () => run('Saving…', { action: 'shared', postId: post.id, version: post.version, platform: id }, `Marked as shared on ${name}.`))));
    }

    function editor(post) {
        const words = edits.get(post.id) || { ...post.texts };
        const target = { postId: post.id, version: post.version };
        const save = button('Save changes', () => run('Saving…', { action: 'save', ...target, texts: words }, 'Saved.'));
        save.disabled = !edits.has(post.id);
        const changed = () => { edits.set(post.id, words); save.disabled = false; };
        const columns = el('div', { className: 'post-maker-networks' }, ...PLATFORMS.map(entry => network(post, entry, words, changed)));
        if (post.status === 'approved') {
            return el('div', {}, columns, el('div', { className: 'post-maker-row' },
                !lastPosted(post) && button('Edit again', () => run('Opening…', { action: 'reopen', ...target }, 'You can change this post again. It needs approving afterwards.'))));
        }
        const allowed = el('input', { type: 'checkbox' });
        const approve = button('Approve these posts', async () => {
            if (!allowed.checked) {
                say('Tick the box about the people in the photos first.', true);
                allowed.focus();
                return;
            }
            const done = await run('Approving…', { action: 'approve', ...target, texts: words, photosAllowed: true }, 'Approved. Copy the words, save the photos, and post them.');
            if (done) show(post);
        }, 'btn-primary');
        return el('div', {}, columns,
            el('label', { className: 'post-maker-allowed' }, allowed, el('span', { textContent: `Everyone who can be recognized in ${post.photos.length === 1 ? 'the photo' : `all ${post.photos.length} photos`} agreed to be shown, with a parent’s OK for any children.` })),
            el('div', { className: 'post-maker-row' }, approve, save,
                button('Write it again', async () => {
                    if (edits.has(post.id) && !confirm('Write new posts? Your changes to these ones are lost.')) return;
                    const next = await run('Writing three new posts. This takes about 15 seconds…', { action: 'draft', itemId: post.itemId, photos: post.photos, quote: post.quote?.text || null, note: post.note, replaces: post.id }, 'New posts are ready to check.');
                    if (next) show(next);
                }),
                button('Delete', () => { if (confirm('Delete this draft?')) void run('Deleting…', { action: 'remove', postId: post.id }, 'Draft deleted.'); }, 'btn-link')));
    }

    const state = post => {
        const shared = PLATFORMS.filter(({ id }) => post.posted?.[id]).map(({ name }) => name);
        return post.status === 'draft' ? 'Draft' : shared.length ? `Shared on ${shared.join(', ')}` : 'Approved, not shared yet';
    };

    /** Brings one post's card into view. */
    function show(post) {
        const card = body.querySelector(`[data-post="${post.id}"]`);
        if (!card) return;
        card.open = true;
        card.scrollIntoView({ block: 'start', behavior: 'smooth' });
        card.querySelector('summary').focus({ preventScroll: true });
    }

    function card(post) {
        const finished = PLATFORMS.every(({ id }) => post.posted?.[id]);
        const details = el('details', { className: 'post-maker-card', open: open.has(post.id) || !finished },
            el('summary', {}, el('strong', { textContent: post.itemName }), el('span', { textContent: `${state(post)} · ${day(lastPosted(post) || post.updatedAt)}` })));
        details.dataset.post = post.id;
        // Built when it's opened, so a long history doesn't load every photo.
        const fill = () => { if (details.open && !details.querySelector('.post-maker-networks')) details.append(editor(post)); };
        details.ontoggle = () => { if (details.open) open.add(post.id); else open.delete(post.id); fill(); };
        fill();
        return details;
    }

    function render() {
        const unfinished = data.posts.filter(post => !PLATFORMS.every(({ id }) => post.posted?.[id]));
        const finished = data.posts.filter(post => !unfinished.includes(post));
        body.replaceChildren(
            ...(data.practice ? [el('p', { className: 'post-maker-notice', textContent: 'This is a preview of the site. Posts you make here are for practice and don’t appear on the live site.' })] : []),
            el('p', { textContent: weekStatus(data.posts) }),
            ...(unfinished.length ? [el('div', { className: 'post-maker-list' }, ...unfinished.map(card))] : []),
            el('h4', { textContent: 'Make a post' }),
            data.items.length ? maker : el('p', { className: 'post-maker-hint', textContent: 'This store has no activities yet.' }),
            ...(finished.length ? [el('h4', { textContent: 'Shared posts' }), el('div', { className: 'post-maker-list' }, ...finished.map(card))] : []));
        if (choice) renderMaker();
    }

    say('Loading…');
    load().then(() => { if (status.textContent === 'Loading…') say(''); }, error => {
        say(error.message, true);
        if (localStorage.getItem('jwt')) body.replaceChildren(button('Try again', () => mountMarketingPosts(container, { storeId })));
    });
}

