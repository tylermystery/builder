// /work-with-us: become a certified provider, set rates, answer job requests and see ratings.
// ?service= opens that service's application. ?view=review is where platform publishers certify people.
import { AGREEMENT, CHECKS, credentialsFor, CREDENTIALS, JOB_TERMS, rateText, RENEW_DAYS, SERVICES } from './utils/services.mjs';
import { MODES } from './utils/delivery.mjs';
import { callDelivery, el, facts, keepFresh, money } from './utils/deliveryPage.js';
import { dayText, jobCard, pageKit, paidControls, ratingText, starsNode } from './utils/servicesPage.js';

const page = document.getElementById('page');
const params = new URLSearchParams(location.search);
const { run, button } = pageKit(page);
const call = (body, query) => callDelivery('service-work', { body, query });
let data = null;
let open = null; // the form that is open: { kind: 'details' | 'apply' | 'listing', service }

const act = (body, done) => run(async () => { data = await call(body); open = null; draw(); }, done);
const show = form => { open = form; draw(); page.querySelector('[data-open-form]')?.scrollIntoView({ block: 'start' }); };
const field = (label, props, hint) => el('label', {}, label, hint && el('small', {}, hint), el('input', { required: true, ...props }));
const onSubmit = (form, work) => { form.addEventListener('submit', event => { event.preventDefault(); void work(form.elements); }); form.dataset.openForm = ''; return form; };
const cancelButton = () => button('Cancel', () => { open = null; draw(); }, true);

// ---- Forms --------------------------------------------------------------------------

function detailsForm() {
    const me = data.me || data.suggested;
    return onSubmit(el('form', { className: 'dl-card' }, el('h2', {}, data.me ? 'Your details' : 'Start with your details'),
        el('div', { className: 'dl-pair' }, field('Full name', { name: 'name', autocomplete: 'name', maxLength: 100, value: me?.name || data.suggestedName }), field('Phone', { name: 'phone', type: 'tel', autocomplete: 'tel', maxLength: 30, value: me?.phone || '' })),
        el('p', { className: 'dl-small' }, 'People see your first name. They get your full name, phone and email once a job is booked.'),
        field('Where you’re based', { name: 'area', maxLength: 200, placeholder: 'ZIP code, or city and state', value: me?.area || '' }, 'Shown on your page, so leave out your street address.'),
        field('How far you’ll travel for a job, in miles', { name: 'travelMiles', type: 'number', min: 0.5, max: 100, step: 0.5, value: me?.travelMiles || 15 }),
        el('div', { className: 'dl-actions' }, el('button', { className: 'dl-button' }, data.me ? 'Save' : 'Continue'), data.me && cancelButton())),
    ({ name, phone, area, travelMiles }) => act({ action: 'save', name: name.value, phone: phone.value, area: area.value, travelMiles: Number(travelMiles.value) }, 'Saved.'));
}

const agreementForm = () => onSubmit(el('form', { className: 'dl-card' }, el('h2', {}, AGREEMENT.title), el('p', { className: 'dl-soft' }, 'You work for yourself, and whoever books you hires you. Read this before you sign.'),
    el('ol', { className: 'dl-terms' }, AGREEMENT.points.map(point => el('li', {}, point))),
    el('details', { style: 'margin-bottom:16px' }, el('summary', {}, 'Terms of each job you take'), el('ul', { className: 'dl-terms', style: 'margin-top:10px' }, JOB_TERMS.points.map(point => el('li', {}, point)))),
    field('Type your full name to sign', { name: 'signedName', maxLength: 100, autocomplete: 'off' }), el('button', { className: 'dl-button' }, 'Sign the agreement')),
({ signedName }) => act({ action: 'sign', version: AGREEMENT.version, signedName: signedName.value }, 'Signed. Now choose a service.'));

function applyForm(service) {
    const { name, ask, confirm: points, references } = SERVICES[service];
    const before = data.certifications.find(item => item.service === service);
    const paper = ({ key, name: title, when, must }) => {
        const had = before?.credentials.find(item => item.key === key);
        return el('div', { className: 'dl-pair' }, el('label', {}, title, el('small', {}, when), el('input', { name: `paper-${key}`, required: must, maxLength: 120, placeholder: 'Issued by', value: had?.details || '' })), el('label', {}, 'Ends on', el('small', {}, 'The date on it'), el('input', { name: `ends-${key}`, type: 'date', required: must, value: had?.expires || '' })));
    };
    const reference = index => { const had = before?.references[index]; const required = index < references; return el('div', { className: 'dl-pair' }, el('label', {}, `Name${required ? '' : ' (optional)'}`, el('input', { name: `ref-name-${index}`, required, maxLength: 100, value: had?.name || '' })), el('label', {}, 'Phone or email', el('input', { name: `ref-contact-${index}`, required, maxLength: 200, value: had?.contact || '' }))); };
    return onSubmit(el('form', { className: 'dl-card' }, el('h2', {}, before?.certifiedUntil ? `Renew: ${name}` : `Get certified: ${name}`),
        before?.note && el('p', { className: 'dl-note' }, `From the reviewer: ${before.note}`),
        el('label', {}, 'Your experience', el('small', {}, ask), el('textarea', { name: 'experience', rows: 5, required: true, minLength: 20, maxLength: 2000, value: before?.experience || '' })),
        el('h3', { style: 'margin:8px 0 6px' }, 'Licenses and insurance'), el('p', { className: 'dl-small' }, 'Fill in what you have. A reviewer asks to see the originals. Don’t type license numbers; we don’t keep copies.'), credentialsFor(service).map(paper),
        el('h3', { style: 'margin:8px 0 6px' }, references === 1 ? 'Someone who can speak for you' : 'People who can speak for you'), el('p', { className: 'dl-small' }, 'Someone you’ve worked with or for, not family. Ask them first; we’ll contact at least one.'), Array.from({ length: Math.max(2, references) }, (_, index) => reference(index)),
        el('h3', { style: 'margin:8px 0 6px' }, 'Please confirm'), el('ul', { className: 'dl-terms' }, points.map(point => el('li', {}, point))), el('label', { className: 'dl-choice' }, el('input', { type: 'checkbox', name: 'confirm', required: true }), 'Yes, all of this is true for me.'),
        el('div', { className: 'dl-actions' }, el('button', { className: 'dl-button' }, 'Send for review'), cancelButton())),
    fields => act({
        action: 'apply', service, experience: fields.experience.value, confirm: fields.confirm.checked,
        credentials: credentialsFor(service).map(({ key }) => ({ key, details: fields[`paper-${key}`].value, expires: fields[`ends-${key}`].value })),
        references: Array.from({ length: Math.max(2, references) }, (_, index) => ({ name: fields[`ref-name-${index}`].value, contact: fields[`ref-contact-${index}`].value })),
    }, 'Sent. Someone from WTFun will contact you to talk and check your ID.'));
}

const listingForm = item => onSubmit(el('form', { className: 'dl-card' }, el('h2', {}, `Your page: ${SERVICES[item.service].name}`),
    el('label', {}, 'What people read about you', el('textarea', { name: 'about', rows: 4, maxLength: 1000, value: item.about })),
    el('div', { className: 'dl-pair' }, field('Your rate, $', { name: 'rate', type: 'number', min: 0, max: 50000, step: 0.01, required: false, value: item.rateCents == null ? '' : item.rateCents / 100 }, 'Leave empty to price each job'), el('label', {}, 'Charged', el('small', {}, 'For a job, it’s the whole price'), el('select', { name: 'unit' }, [['hour', 'By the hour'], ['job', 'Per job']].map(([value, label]) => el('option', { value, selected: item.rateUnit === value }, label))))),
    el('label', { className: 'dl-choice' }, el('input', { type: 'checkbox', name: 'listed', checked: item.listed }), el('span', {}, 'Show me to people looking for this', el('small', {}, 'Turn it off when you’re not taking work'))),
    el('div', { className: 'dl-actions' }, el('button', { className: 'dl-button' }, 'Save'), cancelButton())),
({ about, rate, unit, listed }) => act({ action: 'listing', service: item.service, about: about.value, rateCents: rate.value === '' ? null : Math.round(Number(rate.value) * 100), rateUnit: unit.value, listed: listed.checked }, 'Saved.'));

// ---- My page ------------------------------------------------------------------------

function serviceCard(service) {
    const { name, short, hire } = SERVICES[service];
    const item = data.certifications.find(entry => entry.service === service);
    if (open?.service === service && open.kind === 'apply') return applyForm(service);
    if (open?.service === service && open.kind === 'listing') return listingForm(item);
    const apply = (label, plain) => button(label, () => show({ kind: 'apply', service }), plain);
    const certified = item?.certifiedUntil;
    const soon = certified && new Date(certified) - Date.now() < RENEW_DAYS * 86400000;
    const word = !item ? '' : certified ? (item.status === 'submitted' ? 'Certified, renewal in review' : 'Certified') : { submitted: 'In review', returned: 'Needs something more', declined: 'Not certified', suspended: 'Paused', certified: 'Ended' }[item.status];
    return el('section', { className: 'dl-card' }, el('div', { className: 'dl-head' }, el('h3', {}, name), word && el('span', { className: `dl-tag${certified ? ' is-good' : ''}` }, word)), el('p', { className: 'dl-soft' }, short),
        item?.note && el('p', { className: 'dl-note' }, `From the reviewer: ${item.note}`),
        item?.status === 'submitted' && !certified && el('p', {}, 'Someone from WTFun will contact you to talk, check your ID and see any license or insurance you listed.'),
        certified && facts([['Until', dayText(certified)], ['Rating', ratingText(item.rating)], ...(hire ? [['Rate', rateText(item)], ['Listed', item.listed ? 'Yes' : 'No, people can’t find you']] : [])]),
        el('div', { className: 'dl-actions' }, !item && apply('Get certified'), item?.status === 'returned' && apply('Change and send again'), item && !certified && item.status === 'certified' && apply('Renew'),
            certified && hire && button('Edit my page and rate', () => show({ kind: 'listing', service })), certified && item.status === 'certified' && apply(soon ? 'Renew now' : 'Update my papers', !soon),
            certified && hire && item.listed && el('a', { className: 'dl-button is-plain', href: `/providers?id=${data.me.publicId}&service=${service}` }, 'See my page'), service === 'delivery' && item && el('a', { className: `dl-button${certified ? '' : ' is-plain'}`, href: '/deliver-with-us' }, 'Delivery settings')));
}

function jobActions(job) {
    const decline = () => button('Turn it down', () => { const message = prompt('Anything to tell them? You can leave this empty.'); if (message !== null) void act({ action: 'decline', id: job.id, message }, 'Turned down.'); }, true);
    if (job.status === 'requested') {
        const price = el('input', { type: 'number', min: 0, step: 0.01, required: true, value: job.estimateCents == null ? '' : job.estimateCents / 100 });
        const message = el('input', { maxLength: 500 });
        const submit = el('button', { className: 'dl-button' });
        const label = () => { submit.textContent = job.estimateCents != null && price.value !== '' && Math.round(price.value * 100) <= job.estimateCents ? 'Take the job' : 'Send this price'; };
        price.addEventListener('input', label);
        label();
        const form = el('form', { style: 'width:100%' }, el('div', { className: 'dl-pair' }, el('label', {}, 'Your price for the whole job, $', el('small', {}, job.estimateCents == null ? 'They agree to it before it’s booked' : 'Above your listed rate, they agree first'), price), el('label', {}, 'Message', el('small', {}, 'Optional'), message)), el('div', { className: 'dl-actions', style: 'margin-top:0' }, submit, decline()));
        form.addEventListener('submit', event => { event.preventDefault(); void act({ action: 'accept', id: job.id, priceCents: Math.round(Number(price.value) * 100), message: message.value }, submit.textContent === 'Take the job' ? 'Booked. Their phone and email are on this page.' : 'Price sent. It’s booked once they agree.'); });
        return [form];
    }
    return [
        job.status === 'offered' && decline(),
        job.status === 'booked' && !job.started && button('Cancel booking', () => { if (confirm(`Cancel “${job.title}”? ${job.client.name} is told, and can’t easily replace you.`)) void act({ action: 'cancel', id: job.id }, 'Cancelled.'); }, true),
        job.status === 'booked' && job.started && button('It’s done', () => act({ action: 'done', id: job.id }, 'Marked as done.')),
        ['booked', 'done'].includes(job.status) && !job.paidAt && paidControls(how => act({ action: 'paid', id: job.id, how }, 'Payment recorded.'), 'I was paid'),
    ].flat();
}

function ratingsPart() {
    return el('section', { className: 'dl-card dl-part' }, el('h2', {}, 'Your ratings'), data.ratings.map(item => {
        const answer = el('input', { maxLength: 500, ariaLabel: 'Your answer' });
        return el('div', { className: 'dl-quote' }, starsNode(item.stars), el('span', { className: 'dl-small' }, ` ${SERVICES[item.service]?.name}, ${dayText(item.at)}`), item.comment && el('p', {}, item.comment), item.reply ? el('p', { className: 'dl-soft' }, `You answered: ${item.reply}`)
            : item.comment && el('details', { style: 'margin-top:8px' }, el('summary', {}, 'Answer'), el('p', { className: 'dl-small' }, 'Everyone can read it, and you can answer once.'), answer, el('div', { className: 'dl-actions' }, button('Post answer', () => act({ action: 'reply', ratingId: item.id, reply: answer.value }, 'Posted.'), true))));
    }));
}

function draw() {
    const { me, jobs, ratings, earned } = data;
    const review = data.reviewer ? [el('p', {}, el('a', { className: 'dl-button is-plain', href: '/work-with-us?view=review' }, 'Review providers'))] : [];
    const head = [el('h1', {}, me?.signed ? 'Your services' : 'Offer your services'), ...review];
    if (!me || !me.signed) {
        page.replaceChildren(...head, el('p', { className: 'dl-lead' }, 'Host events, teach, perform, serve food, help set up or deliver. You set your rates, choose your jobs and are paid directly.'),
            el('ol', { className: 'dl-steps', style: 'grid-template-columns:repeat(4,1fr)' }, ['Your details', 'Agreement', 'Apply', 'Talk and ID check'].map((label, index) => el('li', { className: index < (me?.area ? 2 : 1) ? 'is-done' : '' }, label))),
            me?.area && open?.kind !== 'details' ? agreementForm() : detailsForm());
        return;
    }
    const isOpen = ({ status }) => ['requested', 'offered', 'booked'].includes(status);
    const card = job => jobCard(job, job.client, 'From', jobActions(job));
    const past = jobs.filter(job => !isOpen(job));
    const order = Object.keys(SERVICES).sort((a, b) => data.certifications.some(({ service }) => service === b) - data.certifications.some(({ service }) => service === a));
    page.replaceChildren(...head,
        ...(jobs.length ? [el('h2', {}, 'Jobs'), ...(jobs.some(isOpen) ? jobs.filter(isOpen).map(card) : [el('p', { className: 'dl-soft' }, 'No open jobs.')]), past.length ? el('details', { style: 'margin-bottom:20px' }, el('summary', { style: 'margin-bottom:12px' }, `Earlier jobs (${past.length})`), past.map(card)) : '', el('p', { className: 'dl-soft' }, `Paid this year: ${money(earned.year)}. Still to be paid: ${money(earned.owed)}. You take care of your own taxes.`)] : []),
        el('h2', { className: jobs.length ? 'dl-part' : '' }, 'Services'), el('p', { className: 'dl-soft' }, 'Each service is certified by itself, for up to a year.'), ...order.map(serviceCard),
        ...(ratings.length ? [ratingsPart()] : []),
        open?.kind === 'details' ? detailsForm() : el('section', { className: 'dl-card dl-part' }, el('h2', {}, 'Your details'), facts([['Name', me.name], ['Phone', me.phone], ['Based in', me.area], ['Travels', `up to ${me.travelMiles} miles`]]), el('div', { className: 'dl-actions' }, button('Change', () => show({ kind: 'details' }), true))));
}

// ---- Reviewing people ---------------------------------------------------------------

const REVIEW_TABS = { waiting: 'To review', certified: 'Certified', ending: 'Ending soon', other: 'Not certified' };
const ACTIONS = { submitted: 'Applied', certified: 'Certified', returned: 'Sent back', declined: 'Declined', suspended: 'Paused' };

async function showReview() {
    let pageNumber = 0;
    let view = null;
    const load = body => run(async () => { view = await call(body && { ...body, show: view.show, page: pageNumber }, body ? undefined : { view: 'review', show: view?.show || 'waiting', page: pageNumber }); drawReview(); });
    const goTo = (key, number = 0) => { view.show = key; pageNumber = number; void load(); };

    function personCard(person) {
        const { name, hire } = SERVICES[person.service] || { name: person.service };
        const box = (key, label) => el('label', { className: 'dl-choice' }, el('input', { type: 'checkbox', name: key }), label);
        const note = el('textarea', { rows: 2, maxLength: 1000 });
        const decide = (decision, extra) => load({ action: 'decide', userId: person.userId, service: person.service, submittedAt: person.submittedAt, decision, note: note.value, ...extra });
        const checks = el('form', {}, person.credentials.map(({ key, details, expires }) => box(`seen-${key}`, `I saw the original: ${CREDENTIALS[key]?.name}, ${details}, ends ${dayText(`${expires}T12:00`)}`)), Object.entries(CHECKS).map(([key, label]) => box(key, label)),
            el('label', { style: 'margin-top:14px' }, 'Note to them', el('small', {}, 'They see it. Needed unless you certify them.'), note),
            el('div', { className: 'dl-actions' }, el('button', { className: 'dl-button' }, 'Certify for a year'), button('Send back', () => decide('return'), true), button('Decline', () => { if (confirm(`Decline ${person.name}?`)) void decide('decline'); }, true)));
        checks.addEventListener('submit', event => {
            event.preventDefault();
            void decide('certify', { checks: Object.fromEntries(Object.keys(CHECKS).map(key => [key, checks.elements[key].checked])), seen: person.credentials.filter(({ key }) => checks.elements[`seen-${key}`].checked).map(({ key }) => key) });
        });
        const later = el('div', {}, el('label', {}, 'Note to them', el('small', {}, 'They see it'), note), el('div', { className: 'dl-actions' }, person.certifiedUntil && button('Pause certification', () => { if (confirm(`Pause ${person.name}? They can’t take new work.`)) void decide('suspend'); }, true), ['declined', 'suspended'].includes(person.status) && button('Let them apply again', () => decide('return'), true)));
        return el('section', { className: 'dl-card' }, el('div', { className: 'dl-head' }, el('h3', {}, person.name), el('span', { className: `dl-tag${person.certifiedUntil ? ' is-good' : ''}` }, person.certifiedUntil ? `${name}, until ${dayText(person.certifiedUntil)}` : name)),
            facts([['Phone', el('a', { href: `tel:${person.phone.replace(/[^\d+]/g, '')}` }, person.phone)], ['Email', el('a', { href: `mailto:${person.email}` }, person.email)], ['Based in', person.area], ['Travels by', person.travel && `${MODES[person.travel.mode]?.name}, up to ${person.travel.radius} miles`], ['Experience', person.experience],
                ['References', person.references.map(item => `${item.name}, ${item.contact}`).join('\n')], ['Papers', person.credentials.map(item => `${CREDENTIALS[item.key]?.name}, ${item.details}, ends ${dayText(`${item.expires}T12:00`)}${item.seen ? ' (seen)' : ''}`).join('\n')], ['Rating', person.rating.count ? ratingText(person.rating) : ''], ['Jobs done', hire && person.jobs ? String(person.jobs) : ''],
                ['History', person.history.map(item => `${dayText(item.at)}: ${ACTIONS[item.action] || item.action}${item.note ? `. ${item.note}` : ''}`).join('\n')], ['Agreement', person.signed ? '' : 'Not signed yet, so they can’t take work']]),
            person.status === 'submitted' ? el('div', { style: 'margin-top:18px' }, checks) : person.certifiedUntil || ['declined', 'suspended'].includes(person.status) ? el('details', { style: 'margin-top:14px' }, el('summary', { style: 'margin-bottom:10px' }, 'Change'), later) : null);
    }

    function drawReview() {
        const tab = ([key, label]) => { const node = el('button', { type: 'button', onclick: () => goTo(key) }, `${label} (${view.counts[key]})`); if (key === view.show) node.setAttribute('aria-current', 'page'); return node; };
        page.replaceChildren(el('p', { style: 'margin:0' }, el('a', { href: '/work-with-us' }, 'Your services')), el('h1', {}, 'Review providers'), el('p', { className: 'dl-lead' }, 'Once certified, someone can take work for that service. People who deliver see customers’ addresses for the orders they take.'),
            ...(view.low.length ? [el('section', { className: 'dl-card' }, el('h2', {}, `Low ratings to look at (${view.low.length})`), view.low.map(item => el('div', { className: 'dl-quote' }, el('strong', {}, item.name), ' ', starsNode(item.stars), el('span', { className: 'dl-small' }, ` ${SERVICES[item.service]?.name}, ${dayText(item.at)}, ${item.phone}`), item.comment && el('p', {}, item.comment),
                el('div', { className: 'dl-actions' }, button('Keep it', () => load({ action: 'looked-at', ratingId: item.id }), true), button('Hide it', () => { if (confirm('Hide this rating? Only for abuse or a mistake; it stops counting.')) void load({ action: 'looked-at', ratingId: item.id, hide: true }); }, true))))) ] : []),
            el('div', { className: 'dl-tabs' }, Object.entries(REVIEW_TABS).map(tab)), ...(view.people.length ? view.people.map(personCard) : [el('p', { className: 'dl-soft' }, 'Nobody here.')]),
            el('div', { className: 'dl-actions' }, pageNumber > 0 && button('Previous', () => goTo(view.show, pageNumber - 1), true), view.more && button('Next', () => goTo(view.show, pageNumber + 1), true)));
    }
    view = await call(null, { view: 'review', show: 'waiting', page: 0 });
    drawReview();
}

async function start() {
    if (params.get('view') === 'review') { document.title = 'Review providers · WTFun'; await showReview(); return; }
    data = await call();
    const service = params.get('service');
    const item = data.certifications.find(entry => entry.service === service);
    if (Object.hasOwn(SERVICES, service || '') && (!item || ['returned', 'certified'].includes(item.status))) open = { kind: 'apply', service };
    draw();
    keepFresh(async () => {
        if (open || page.inert || !data.me?.signed || (page.contains(document.activeElement) && document.activeElement.matches('input, textarea, select'))) return;
        const next = await call().catch(() => null);
        if (next && !open && !page.inert && JSON.stringify(next) !== JSON.stringify(data)) { data = next; draw(); }
    }, 45);
}

start().catch(error => page.replaceChildren(el('h1', {}, 'Offer your services'), ...(error.status === 401
    ? [el('p', { className: 'dl-lead' }, 'Host events, teach, perform, serve food, help set up or deliver. Get certified once for each service, then set your rates, choose your jobs and be paid directly.'), el('a', { className: 'dl-button', href: '/?view=account' }, 'Sign in to start'), el('p', { className: 'dl-small', style: 'margin-top:12px' }, 'After signing in, come back to this page.')]
    : [el('p', { role: 'alert' }, error.message)])));
