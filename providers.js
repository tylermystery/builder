// /providers: find a certified provider, see one (?id=), ask to hire them, and follow requests (?view=requests).
// ?plan= fills a request in from a plan; it is opened from the plan's ☰ menu.
import { estimateFor, JOB_TERMS, rateText, SERVICES } from './utils/services.mjs';
import { callDelivery, el, facts, keepFresh, money } from './utils/deliveryPage.js';
import { credentialNames, dayText, jobCard, pageKit, paidControls, rateForm, ratingText, starsNode } from './utils/servicesPage.js';

const page = document.getElementById('page');
const params = new URLSearchParams(location.search);
const { run, button } = pageKit(page);
const call = (body, query) => callDelivery('services', { body, query });
const signedIn = () => Boolean(localStorage.getItem('jwt'));
const planId = params.get('plan');
const withPlan = query => `/providers?${new URLSearchParams({ ...query, ...(planId && { plan: planId }) })}`;
const practiceNote = () => el('p', { className: 'dl-note' }, 'This is a preview with its own practice records. Nobody is emailed.');
const signIn = text => [el('p', {}, text), el('a', { className: 'dl-button', href: '/?view=account' }, 'Sign in'), el('p', { className: 'dl-small', style: 'margin-top:12px' }, 'After signing in, come back to this page.')];
const tabs = current => el('nav', { className: 'dl-tabs', ariaLabel: 'Hiring' }, [['Find someone', withPlan({}), 'find'], ['Your requests', withPlan({ view: 'requests' }), 'requests']].map(([label, href, key]) => { const link = el('a', { href }, label); if (key === current) link.setAttribute('aria-current', 'page'); return link; }));
const hireable = Object.entries(SERVICES).filter(([, { hire }]) => hire);

// ---- Finding someone ----------------------------------------------------------------

async function showList() {
    const [service, near] = [params.get('service') || '', params.get('near') || ''];
    const list = el('ul', { className: 'dl-shops' });
    const note = el('p', { className: 'dl-small' });
    const more = button('Show more', () => run(() => load()), true);
    let next = 0;
    let place = null;
    async function load() {
        if (near && !place) place = await callDelivery('delivery', { query: { place: near } });
        const found = await call(null, { service, page: next, ...(place && { lat: place.lat, lng: place.lng }) });
        next += 1;
        list.append(...found.providers.map(person => el('li', {}, el('a', { href: withPlan({ id: person.publicId, service: person.service }) },
            el('div', {}, el('h2', { style: 'margin:0' }, person.name), el('div', { className: 'dl-small' }, [SERVICES[person.service].name, person.area, person.miles != null && `${person.miles} ${person.miles === 1 ? 'mile' : 'miles'} away`].filter(Boolean).join(' · ')), person.about && el('p', { style: 'margin:6px 0 0' }, person.about.length > 140 ? `${person.about.slice(0, 140).trim()}…` : person.about)),
            el('div', {}, el('strong', {}, rateText(person)), el('div', { className: 'dl-small' }, ratingText(person.rating)))))));
        if (!list.children.length) note.textContent = near || service ? 'Nobody certified matches that yet. Try another service or place.' : 'Nobody is certified yet. Check back soon.';
        else note.textContent = place ? `Near ${place.label}` : '';
        more.hidden = !found.more;
        return found;
    }
    const select = el('select', { name: 'service' }, el('option', { value: '' }, 'Any service'), hireable.map(([key, { name }]) => el('option', { value: key, selected: key === service }, name)));
    const filter = el('form', { className: 'dl-filter', action: '/providers' }, el('label', {}, 'Service', select), el('label', {}, 'Near', el('input', { name: 'near', value: near, maxLength: 200, placeholder: 'ZIP code or city' })), planId && el('input', { type: 'hidden', name: 'plan', value: planId }), el('button', { className: 'dl-button' }, 'Search'));
    const parts = [el('h1', {}, 'Certified hosts and services'), el('p', { className: 'dl-lead' }, 'Each person talked with us, showed ID and gave references. You hire and pay them directly, and they set their own rates.'), tabs('find'), filter];
    page.replaceChildren(...parts, note, list, more);
    more.hidden = true;
    try { if ((await load()).practice) list.before(practiceNote()); } catch (error) { note.textContent = error.message; }
    page.append(el('p', { className: 'dl-small dl-part' }, 'Want to be listed here? ', el('a', { href: '/work-with-us' }, 'Offer your services')));
}

// ---- One person ---------------------------------------------------------------------

function requestForm(person, plan) {
    const { services } = person;
    const chosen = () => services.find(({ service }) => service === form.elements.service.value);
    const field = (label, props, hint) => el('label', {}, label, hint && el('small', {}, hint), el('input', { required: true, ...props }));
    const total = el('p', { className: 'dl-estimate' });
    total.setAttribute('role', 'status');
    const error = el('p', { className: 'dl-error' });
    error.setAttribute('role', 'alert');
    const today = new Date();
    const min = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const form = el('form', { className: 'dl-card dl-part' }, el('h2', {}, `Ask ${person.name}`), plan && el('p', { className: 'dl-soft' }, `For your plan “${plan.name}”.`),
        el('label', {}, 'Service', el('select', { name: 'service' }, services.map(item => el('option', { value: item.service, selected: item.service === params.get('service') }, `${SERVICES[item.service].name}, ${rateText(item)}`)))),
        field('What’s the job?', { name: 'title', maxLength: 120, placeholder: 'Host a birthday scavenger hunt', value: plan?.name || '' }),
        el('div', { className: 'dl-pair' }, field('Date', { name: 'date', type: 'date', min, value: plan?.date || '' }), field('Starts at', { name: 'time', type: 'time', value: /^\d{2}:\d{2}$/.test(plan?.time || '') ? plan.time : '' })),
        field('How many hours', { name: 'hours', type: 'number', min: 0.5, max: 72, step: 0.5, value: plan?.hours || 2 }), field('Where', { name: 'location', maxLength: 200, value: plan?.location?.slice(0, 200) || '' }),
        el('label', {}, 'Details', el('small', {}, 'Group size, ages, what they should bring'), el('textarea', { name: 'details', rows: 4, maxLength: 2000 })),
        el('div', { className: 'dl-pair' }, field('Your name', { name: 'name', autocomplete: 'name', maxLength: 100 }), field('Your phone', { name: 'phone', type: 'tel', autocomplete: 'tel', maxLength: 30 })),
        el('p', { className: 'dl-small' }, `${person.name} sees your first name and the job now. You see each other’s full name, phone and email once it’s booked.`), total,
        el('details', { style: 'margin-bottom:12px' }, el('summary', {}, 'Terms of the job'), el('ul', { className: 'dl-terms', style: 'margin-top:10px' }, JOB_TERMS.points.map(point => el('li', {}, point)))),
        el('label', { className: 'dl-choice' }, el('input', { type: 'checkbox', name: 'agree', required: true }), 'I agree to the terms of the job. If the provider accepts at their listed rate, it’s booked.'),
        error, el('button', { className: 'dl-button dl-wide' }, 'Send request'));
    const draw = () => { const estimate = estimateFor(chosen(), Number(form.elements.hours.value) || 0); total.replaceChildren(...(estimate == null ? [`${person.name} names a price, and you decide.`] : [el('strong', {}, money(estimate)), 'at the listed rate. Any higher price comes back to you first.'])); };
    form.addEventListener('input', draw);
    draw();
    const id = crypto.randomUUID();
    form.addEventListener('submit', event => {
        event.preventDefault();
        const values = Object.fromEntries(['service', 'title', 'location', 'details', 'name', 'phone'].map(name => [name, form.elements[name].value]));
        error.textContent = '';
        void run(async () => {
            try {
                const starts = new Date(`${form.elements.date.value}T${form.elements.time.value}`);
                await call({ action: 'request', id, provider: params.get('id'), ...values, startsAt: starts.toISOString(), hours: Number(form.elements.hours.value), planId: plan?.id, agree: form.elements.agree.checked });
                location.assign(withPlan({ view: 'requests' }));
            } catch (failure) { error.textContent = failure.message; throw failure; }
        });
    });
    return form;
}

async function showPerson(id) {
    const person = await call(null, { provider: id });
    let plan = null;
    let planProblem = '';
    if (planId && signedIn()) await call(null, { planId }).then(answer => { plan = answer.plan; }, error => { planProblem = error.message; });
    document.title = `${person.name} · Certified on WTFun`;
    page.replaceChildren(el('p', { style: 'margin:0' }, el('a', { href: withPlan({}) }, 'Everyone')), el('h1', {}, person.name), el('p', { className: 'dl-lead' }, person.area), ...(person.practice ? [practiceNote()] : []),
        ...person.services.map(item => el('section', { className: 'dl-card' }, el('div', { className: 'dl-head' }, el('h2', { style: 'margin:0' }, SERVICES[item.service].name), el('span', { className: 'dl-tag is-good' }, `Certified until ${dayText(item.certifiedUntil)}`)), item.about && el('p', { className: 'dl-prose' }, item.about),
            facts([['Rate', rateText(item)], ['Rating', ratingText(item.rating)], ['Jobs done here', String(item.jobs)], ['Papers we saw', credentialNames(item.credentials)]]))),
        el('p', { className: 'dl-small' }, 'Certified means we saw their ID, talked with them and heard from a reference. It isn’t a criminal background check or a guarantee of their work.'),
        ...(person.comments.length ? [el('section', { className: 'dl-part' }, el('h2', {}, 'What people said'), person.comments.map(item => el('div', { className: 'dl-quote' }, starsNode(item.stars), el('span', { className: 'dl-small' }, ` ${SERVICES[item.service].name}, ${dayText(item.at)}`), el('p', {}, item.comment), item.reply && el('p', { className: 'dl-soft' }, `${person.name} answered: ${item.reply}`))))] : []),
        ...(planProblem ? [el('p', { className: 'dl-note' }, `${planProblem} You can still send a request without the plan.`)] : []),
        signedIn() ? requestForm(person, plan) : el('section', { className: 'dl-card dl-part' }, el('h2', {}, `Ask ${person.name}`), signIn('Sign in to send a request.')));
}

// ---- My requests --------------------------------------------------------------------

async function showRequests() {
    const head = [el('h1', {}, 'Your requests'), tabs('requests')];
    if (!signedIn()) { page.replaceChildren(...head, ...signIn('Sign in to see the people you’ve asked.')); return; }
    let shown = null;
    const act = (body, done) => run(async () => { draw(await call(body)); }, done);
    function actions(job) {
        const cancel = () => button(job.status === 'booked' ? 'Cancel booking' : 'Cancel request', () => { if (confirm(`Cancel “${job.title}”? ${job.provider.name} is told.`)) void act({ action: 'cancel', id: job.id }, 'Cancelled.'); }, true);
        return [
            job.status === 'offered' && button(`Agree to ${money(job.priceCents)}`, () => act({ action: 'agree', id: job.id, priceCents: job.priceCents }, 'Booked. Their phone and email are on this page.')),
            (['requested', 'offered'].includes(job.status) || (job.status === 'booked' && !job.started)) && cancel(),
            job.status === 'booked' && job.started && [button('It’s done', () => act({ action: 'done', id: job.id }, 'Marked as done.')), button('They didn’t come', () => { if (confirm(`Say that ${job.provider.name} didn’t come? WTFun looks into it.`)) void act({ action: 'no-show', id: job.id }, 'Thanks. We’ll look into it.'); }, true)],
            ['booked', 'done'].includes(job.status) && !job.paidAt && paidControls(how => act({ action: 'paid', id: job.id, how }, 'Payment recorded.'), 'I’ve paid'),
        ].flat();
    }
    function draw(data) {
        const text = JSON.stringify(data);
        if (text === shown) return;
        shown = text;
        page.replaceChildren(...head, ...(data.practice ? [practiceNote()] : []), ...(data.jobs.length ? data.jobs.map(job => {
            const card = jobCard(job, job.provider, 'Provider', actions(job));
            if (job.canRate) card.append(el('div', { style: 'margin-top:20px' }, rateForm(job.provider.name, async rating => { draw(await call({ action: 'rate', id: job.id, ...rating })); })));
            if (job.rating) card.append(el('p', { style: 'margin:14px 0 0' }, 'Your rating: ', starsNode(job.rating.stars), job.rating.comment ? ` ${job.rating.comment}` : ''), job.rating.reply ? el('p', { className: 'dl-soft' }, `${job.provider.name} answered: ${job.rating.reply}`) : '');
            return card;
        }) : [el('p', {}, 'You haven’t asked anyone yet.'), el('a', { className: 'dl-button', href: withPlan({}) }, 'Find someone')]));
    }
    draw(await call(null, { view: 'requests' }));
    keepFresh(() => { if (!page.inert && !page.contains(document.activeElement)) return call(null, { view: 'requests' }).then(draw, () => {}); return null; }, 45);
}

(params.get('view') === 'requests' ? showRequests() : params.get('id') ? showPerson(params.get('id')) : showList())
    .catch(error => page.replaceChildren(el('h1', {}, 'Certified hosts and services'), el('p', { role: 'alert' }, error.message), el('a', { className: 'dl-button', href: withPlan({}) }, 'See everyone')));
