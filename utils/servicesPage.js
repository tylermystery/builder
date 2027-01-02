// Small things the service pages and the delivery order page share.
import { CREDENTIALS, JOB_WORDS, SERVICES, SHOWN_FROM } from './services.mjs';
import { el, facts, money } from './deliveryPage.js';

export const starsText = stars => '★'.repeat(stars) + '☆'.repeat(5 - stars);
export const starsNode = stars => { const node = el('span', { className: 'dl-stars', title: `${stars} out of 5` }, starsText(stars)); node.setAttribute('role', 'img'); node.setAttribute('aria-label', `${stars} out of 5 stars`); return node; };
/** "4.8 ★ (12 ratings)", or why there is no number yet. */
export const ratingText = ({ count, average }) => (average != null ? `${average.toFixed(1)} ★ (${count} ${count === 1 ? 'rating' : 'ratings'})` : count ? `New: ${count} of ${SHOWN_FROM} ratings so far` : 'No ratings yet');
export const dayText = value => new Date(value).toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' });
export const whenText = value => new Date(value).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
export const credentialNames = keys => keys.map(key => CREDENTIALS[key]?.name).filter(Boolean).join(', ');
export const PAID_BY = ['Venmo', 'Cash App', 'Zelle', 'Cash', 'Check', 'Card', 'Other'];

/** Stars and a comment. `send({ stars, comment })` resolves once it is saved, or throws why not. */
export function rateForm(name, send) {
    const words = ['Poor', 'Not great', 'OK', 'Good', 'Great'];
    const error = el('p', { className: 'dl-error' });
    error.setAttribute('role', 'alert');
    const form = el('form', { className: 'dl-rate' }, el('fieldset', {}, el('legend', {}, `How was ${name}?`), el('div', { className: 'dl-star-row' }, words.map((word, index) => el('label', { className: 'dl-choice' }, el('input', { type: 'radio', name: 'stars', value: index + 1, required: true }), el('span', {}, `${index + 1} ★`, el('small', {}, word)))))),
        el('label', {}, 'Anything to add?', el('small', {}, `Optional. ${name} sees it, and so can others. Your name isn’t shown.`), el('textarea', { name: 'comment', rows: 2, maxLength: 1000 })), error, el('button', { className: 'dl-button' }, 'Send rating'));
    form.addEventListener('submit', async event => {
        event.preventDefault();
        const button = form.querySelector('button');
        button.disabled = true;
        error.textContent = '';
        try { await send({ stars: Number(form.elements.stars.value), comment: form.elements.comment.value }); } catch (failure) { error.textContent = failure.message; button.disabled = false; }
    });
    return form;
}

/** A job as both sides see it. */
export function jobCard(job, person, label, actions) {
    const open = ['requested', 'offered', 'booked'].includes(job.status);
    return el('section', { className: `dl-card${job.status === 'booked' ? ' dl-on' : ''}` },
        el('div', { className: 'dl-head' }, el('h3', {}, job.title), el('span', { className: `dl-tag${['booked', 'done'].includes(job.status) ? ' is-good' : ''}` }, JOB_WORDS[job.status])),
        facts([[label, person.name], ['Call', person.phone && el('a', { href: `tel:${person.phone.replace(/[^\d+]/g, '')}` }, person.phone)], ['Email', person.email && el('a', { href: `mailto:${person.email}` }, person.email)],
            ['Service', SERVICES[job.service]?.name], ['When', `${whenText(job.startsAt)}, ${job.hours} ${job.hours === 1 ? 'hour' : 'hours'}`], ['Where', job.location], ['Details', job.details],
            ['Price', job.priceCents != null ? money(job.priceCents) : open && job.estimateCents != null ? `${money(job.estimateCents)} at the listed rate` : ''], ['Message', job.message], ['Payment', job.paidAt ? `Paid: ${job.paidHow}` : job.status === 'done' ? `Due by ${dayText(new Date(job.finishedAt).getTime() + 30 * 86400000)}` : '']]),
        el('div', { className: 'dl-actions' }, actions));
}

/** "How was it paid?" and a button. */
export function paidControls(record, label) {
    const how = el('select', { ariaLabel: 'How it was paid' }, PAID_BY.map(name => el('option', {}, name)));
    return [how, el('button', { type: 'button', className: 'dl-button is-plain', onclick: () => record(how.value) }, label)];
}

/** A page that shows one thing at a time, runs one request at a time and says what happened. */
export function pageKit(page) {
    const toast = el('div', { className: 'dl-toast' });
    toast.setAttribute('role', 'status');
    document.body.append(toast);
    let timer;
    let busy = false;
    const say = text => { toast.textContent = text; clearTimeout(timer); if (text) timer = setTimeout(() => { toast.textContent = ''; }, 7000); };
    return {
        say,
        async run(work, done = '') {
            if (busy) return false;
            busy = true;
            page.inert = true;
            try { await work(); say(done); return true; } catch (error) { say(error.message); return false; } finally { busy = false; page.inert = false; }
        },
        button: (label, onclick, plain = false) => el('button', { type: 'button', className: `dl-button${plain ? ' is-plain' : ''}`, onclick }, label),
    };
}
