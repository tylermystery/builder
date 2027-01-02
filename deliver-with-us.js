// /deliver-with-us: sign up to deliver, say when you're available, and take deliveries nearby.
// Platform publishers approve people here.
import { MAX_RADIUS, MODES, orderWords } from './utils/delivery.mjs';
import { callDelivery, clockTime, el, facts, keepFresh, mapLink, money } from './utils/deliveryPage.js';

const page = document.getElementById('page');
const toast = el('div', { className: 'dl-toast' });
toast.setAttribute('role', 'status');
document.body.append(toast);
let data = null;
let busy = false;
let editing = false;
let watching = null;
let lastSent = 0;
let known = null; // offers already seen, so a new one is announced once
let toastTimer;

const say = text => { toast.textContent = text; clearTimeout(toastTimer); if (text) toastTimer = setTimeout(() => { toast.textContent = ''; }, 6000); };
const send = body => callDelivery('delivery-team', { body });

async function act(body, done = '') {
    if (busy) return false;
    busy = true;
    page.inert = true;
    try { data = await send(body); draw(); say(done); return true; } catch (error) { say(error.message); void refresh(); return false; } finally { busy = false; page.inert = false; }
}
const button = (label, onclick, plain = false) => el('button', { type: 'button', className: `dl-button${plain ? ' is-plain' : ''}`, onclick }, label);
const phoneLink = phone => phone && el('a', { href: `tel:${phone.replace(/[^\d+]/g, '')}` }, phone);
const addressLink = address => address && el('a', { href: mapLink(address), target: '_blank', rel: 'noopener noreferrer' }, address);

// ---- Location: sent only while sharing is on and this page is open -------------------

const wantsSharing = () => localStorage.getItem('deliveryShareLocation') === '1';
function stopWatching() { if (watching !== null) navigator.geolocation.clearWatch(watching); watching = null; }
function watchLocation() {
    if (watching !== null || !navigator.geolocation || !data?.me?.availableUntil || !wantsSharing()) return;
    let first = true;
    watching = navigator.geolocation.watchPosition(({ coords }) => {
        if (Date.now() - lastSent < 30000) return;
        lastSent = Date.now();
        send({ action: 'location', lat: coords.latitude, lng: coords.longitude }).then(() => { if (first) { first = false; void refresh(); } }, () => {});
    }, error => {
        if (error.code !== error.PERMISSION_DENIED) return;
        stopWatching();
        localStorage.removeItem('deliveryShareLocation');
        say('Your browser didn’t allow location. Deliveries are matched from your starting point instead.');
        draw();
    }, { enableHighAccuracy: true, maximumAge: 20000, timeout: 60000 });
}
async function share(on) {
    if (on) { localStorage.setItem('deliveryShareLocation', '1'); lastSent = 0; watchLocation(); draw(); return; }
    localStorage.removeItem('deliveryShareLocation');
    stopWatching();
    await send({ action: 'location', lat: null }).catch(error => say(error.message));
    void refresh();
}

// ---- Parts --------------------------------------------------------------------------

function detailsForm(me) {
    const field = (label, props, hint) => el('label', {}, label, hint && el('small', {}, hint), el('input', { required: true, ...props }));
    const radius = el('input', { name: 'radius', type: 'number', min: 0.5, max: MAX_RADIUS, step: 0.5, required: true, value: me?.radius ?? MODES.bike.radius });
    let touched = Boolean(me);
    radius.addEventListener('input', () => { touched = true; });
    const modes = el('fieldset', {}, el('legend', {}, 'How you’ll travel'), el('div', { className: 'dl-choices' }, Object.entries(MODES).map(([key, { name }]) => el('label', { className: 'dl-choice' }, el('input', { type: 'radio', name: 'mode', value: key, checked: (me?.mode || 'bike') === key }), name))));
    modes.addEventListener('change', event => { if (!touched) radius.value = MODES[event.target.value].radius; });
    const form = el('form', { className: 'dl-card' }, el('h2', {}, me ? 'Your details' : 'Sign up to deliver'),
        el('div', { className: 'dl-pair' }, field('Name', { name: 'name', autocomplete: 'name', maxLength: 100, value: me?.name || data.suggestedName || '' }), field('Phone', { name: 'phone', type: 'tel', autocomplete: 'tel', maxLength: 30, value: me?.phone || '' })),
        modes,
        field('Where you usually start', { name: 'start', maxLength: 200, placeholder: '94607, or a street corner and city', value: me?.startLabel || '' }, 'A ZIP code or a corner is enough. Only platform publishers see it.'),
        el('label', {}, 'How far you’ll go from there, in miles', el('small', {}, 'Both the shop and the customer have to be within this distance.'), radius),
        el('label', {}, 'About you', el('small', {}, 'Optional: when you’re usually free, experience, what you can carry'), el('textarea', { name: 'about', rows: 3, maxLength: 500, value: me?.about || '' })),
        !me && el('label', { className: 'dl-choice' }, el('input', { type: 'checkbox', name: 'adult', required: true }), 'I’m 18 or older, and I have the license and insurance my way of travelling needs.'),
        el('div', { className: 'dl-actions' }, el('button', { className: 'dl-button' }, me ? 'Save' : 'Sign up'), me && button('Cancel', () => { editing = false; draw(); }, true)));
    form.addEventListener('submit', async event => {
        event.preventDefault();
        const { elements } = form;
        const values = Object.fromEntries(['name', 'phone', 'mode', 'start', 'radius', 'about'].map(name => [name, elements[name].value]));
        const was = editing;
        editing = false;
        if (!await act({ action: 'save', ...values, radius: Number(values.radius), adult: elements.adult?.checked }, me ? 'Saved.' : '')) editing = was || !me;
    });
    return form;
}

function availability(me) {
    const sharing = el('label', { className: 'dl-choice', style: 'margin-top:16px' }, el('input', { type: 'checkbox', checked: wantsSharing(), onchange: event => void share(event.target.checked) }),
        el('span', {}, 'Share my location while I’m available', el('small', {}, 'Finds deliveries near where you are now and keeps arrival times right. It works while this page is open. Only your latest position is kept; customers and shops never see it.')));
    if (me.availableUntil) {
        return el('section', { className: 'dl-card dl-on' }, el('h2', {}, `You’re available until ${clockTime(me.availableUntil)}`),
            el('p', {}, data.shopsInReach.length ? `In reach: ${data.shopsInReach.join(', ')}.` : 'No shop that delivers is in reach of where you are. Try a longer distance or another starting point.'),
            button('Stop for now', async () => { stopWatching(); await act({ action: 'available', hours: 0 }, 'You’re off. Finish any delivery you already took.'); }, true), sharing);
    }
    return el('section', { className: 'dl-card' }, el('h2', {}, 'Ready to deliver?'), el('p', { className: 'dl-soft' }, 'Choose how long you’re available. It turns off by itself.'),
        el('div', { className: 'dl-actions', style: 'margin-top:0' }, [1, 2, 4, 8].map(hours => button(`${hours} ${hours === 1 ? 'hour' : 'hours'}`, async () => { if (await act({ action: 'available', hours }, 'You’re available.')) { lastSent = 0; watchLocation(); } }, hours !== 2))), sharing);
}

const earnings = order => el('span', { className: 'dl-earn' }, money(order.earnCents), order.tipCents ? el('span', { className: 'dl-small' }, ` with ${money(order.tipCents)} tip`) : '');
const offerCard = order => el('section', { className: 'dl-card' }, el('div', { className: 'dl-head' }, el('h3', {}, order.shop.name), earnings(order)),
    facts([['Pick up', order.shop.address], ['Then', `${order.miles} miles to the customer`], ['Items', String(order.items)]]),
    el('div', { className: 'dl-actions' }, el('button', { type: 'button', className: 'dl-button', disabled: data.full, onclick: () => act({ action: 'take', orderId: order.id }, 'It’s yours. The address is on this page.') }, 'Take this delivery')));

function jobCard(order) {
    const going = order.status === 'on_the_way';
    return el('section', { className: 'dl-card dl-on' }, el('div', { className: 'dl-head' }, el('h3', {}, going ? `Bring it to ${order.customer.name}` : `Pick up at ${order.shop.name}`), earnings(order)),
        ...(order.collectCents ? [el('p', { className: 'dl-note' }, `Collect ${money(order.collectCents)} from the customer and give it to the shop.`)] : []),
        facts([
            ...(going ? [] : [['Shop', addressLink(order.shop.address)], ['At the shop', order.shop.pickupNote], ['Order', order.code], ['Ready', order.ready ? 'Yes' : 'Not marked ready yet']]),
            ['Deliver to', addressLink(order.customer.address)], ['Customer', order.customer.name], ['Call', phoneLink(order.customer.phone)], ['Note', order.note],
            ['Items', order.lines.map(line => `${line.quantity} × ${line.name}`).join('\n')], ['Expected', order.etaAt && `around ${clockTime(order.etaAt)}`],
        ]),
        el('div', { className: 'dl-actions' }, going ? button('Delivered', () => act({ action: 'delivered', orderId: order.id }, 'Delivered. Thank you!')) : button('I picked it up', () => act({ action: 'picked-up', orderId: order.id }, 'On your way.')),
            !going && button('I can’t do it', () => { if (confirm('Hand this delivery back? It is offered to someone else.')) void act({ action: 'give-back', orderId: order.id }, 'Handed back.'); }, true)));
}

function peopleList(people) {
    const words = { pending: 'Waiting', approved: 'Approved', declined: 'Declined', paused: 'Paused' };
    const decide = (person, status, label, plain) => button(label, () => act({ action: 'decide', userId: person.userId, status }), plain);
    return el('section', { className: 'dl-card dl-people' }, el('h2', {}, 'People who deliver'), el('p', { className: 'dl-soft' }, 'You see this as a platform publisher. Once approved, someone can deliver for every shop in reach and sees customers’ addresses for the orders they take.'),
        people.length ? people.map(person => el('div', { className: 'dl-card' }, el('div', { className: 'dl-head' }, el('h3', {}, person.name), el('span', { className: `dl-tag${person.status === 'approved' ? ' is-good' : ''}` }, person.availableUntil ? 'Available now' : words[person.status])),
            facts([['Email', person.email], ['Phone', phoneLink(person.phone)], ['Travels by', MODES[person.mode].name], ['Area', `${person.startLabel}, up to ${person.radius} miles`], ['About', person.about]]),
            el('div', { className: 'dl-actions' }, person.status !== 'approved' && decide(person, 'approved', 'Approve'), person.status === 'pending' && decide(person, 'declined', 'Decline', true), person.status === 'approved' && decide(person, 'paused', 'Pause', true)))) : el('p', {}, 'Nobody has signed up yet.'));
}

function draw() {
    const { me } = data;
    const parts = [];
    if (!me || editing) {
        if (!me) parts.push(el('h1', {}, 'Deliver for shops near you'), el('p', { className: 'dl-lead' }, 'Bring orders from small neighborhood shops to people nearby. Choose how you travel, how far you go and when you’re available. You keep the delivery fee and the whole tip, and the shop pays you.'));
        else parts.push(el('h1', {}, 'Deliver with us'));
        parts.push(detailsForm(me));
    } else if (me.status !== 'approved') {
        const [title, text] = { pending: ['Thanks, you’re on the list', 'We look at each person before they start. You’ll get an email when you’re approved.'], declined: ['You’re not approved to deliver', 'If you think that’s a mistake, write to support@whatthefun.wtf.'], paused: ['Your deliveries are paused', 'Write to support@whatthefun.wtf to start again.'] }[me.status];
        parts.push(el('h1', {}, title), el('p', { className: 'dl-lead' }, text), button('Change my details', () => { editing = true; draw(); }, true), el('div', { style: 'height:24px' }));
    } else {
        parts.push(el('h1', {}, 'Your deliveries'), ...data.jobs.map(jobCard), availability(me));
        if (me.availableUntil) parts.push(el('h2', { style: 'margin-top:28px' }, 'Deliveries you can take'), ...(data.full ? [el('p', { className: 'dl-note' }, 'Finish one of yours before taking another.')] : []), ...(data.offers.length ? data.offers.map(offerCard) : [el('p', { className: 'dl-soft' }, 'None right now. New ones show up here and are emailed to you.')]));
        parts.push(el('section', { className: 'dl-card', style: 'margin-top:28px' }, el('h2', {}, 'What you’ve earned'), facts([['To be paid by shops', money(data.earned.owed)], ['Paid', money(data.earned.paid)], ['Deliveries', String(data.earned.deliveries)]]),
            data.done.length ? el('details', { style: 'margin-top:12px' }, el('summary', {}, 'Last 30 days'), data.done.map(order => el('p', { className: 'dl-small', style: 'margin:8px 0 0' }, `${new Date(order.deliveredAt).toLocaleDateString()} · ${order.shop?.name || order.storeName} · ${money(order.earnCents)} · ${order.paidOut ? 'paid' : 'not paid yet'}`))) : null),
        el('section', { className: 'dl-card' }, el('h2', {}, 'How you deliver'), facts([['Travelling by', MODES[me.mode].name], ['From', me.sharing ? 'Your location now' : me.startLabel], ['Distance', `up to ${me.radius} miles`]]), el('div', { className: 'dl-actions' }, button('Change', () => { editing = true; draw(); }, true))));
    }
    if (data.people) parts.push(peopleList(data.people));
    page.replaceChildren(...parts);

    const fresh = (data.offers || []).filter(({ id }) => known && !known.has(id));
    known = new Set((data.offers || []).map(({ id }) => id));
    if (fresh.length) { say(`New delivery: ${money(fresh[0].earnCents)} from ${fresh[0].shop.name}`); navigator.vibrate?.(200); }
    document.title = `${known.size ? `(${known.size}) ` : ''}Deliver with us · WTFun`;
}

/** Reads again without disturbing a form someone is filling in. */
async function refresh() {
    if (busy || editing || !data?.me) return;
    const next = await callDelivery('delivery-team').catch(() => null);
    if (!next || busy || editing || JSON.stringify(next) === JSON.stringify(data)) return;
    data = next;
    if (!data.me?.availableUntil) stopWatching();
    draw();
}

callDelivery('delivery-team').then(result => {
    data = result;
    draw();
    watchLocation();
    keepFresh(refresh, 15);
}, error => {
    page.replaceChildren(el('h1', {}, 'Deliver for shops near you'), ...(error.status === 401
        ? [el('p', { className: 'dl-lead' }, 'Bring orders from small neighborhood shops to people nearby, on foot, by bike or by car. You choose when and how far, and keep the delivery fee and the whole tip.'),
            el('a', { className: 'dl-button', href: '/?view=account' }, 'Sign in to start'), el('p', { className: 'dl-small', style: 'margin-top:12px' }, 'After signing in, come back to this page.')]
        : [el('p', { role: 'alert' }, error.message)]));
});
