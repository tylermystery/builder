// /api/phone-texts: signing up for chats by text (text-updates.html). Signed in only.
//
//   GET                              { phone, on, stopped, approved }; only the number's last digits
//   POST { action: 'start', phone, birthDate: { year, month, day }, consent: true }   text a code to it
//   POST { action: 'confirm', code }                 it is theirs: texts are on
//   POST { action: 'on', birthDate, consent: true } | 'off' | 'remove'
//
// Texts are for people who are 21 or older. The date of birth is checked and not kept.
import roster from './utils/plan-email-invites.mjs';
import { isOldEnough, readBirthDate } from '../../utils/ageGate.mjs';
import { CONSENT, WELCOME, cleanPhone, createVerify, getsTexts, numberKey, personKey, sendText, textRecords, textsReady, twilio } from './utils/phone-texts.mjs';

const HOUR = 3600000;
const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

export function createPhoneTextsHandler({ records = textRecords, authenticate = roster.getActor, call = twilio, ready = textsReady, now = Date.now } = {}) {
    const verify = createVerify({ records, call });

    /** Codes cost money, and a number may be someone else's: a few an hour for each person and number. */
    async function limit(key, most) {
        let over = false;
        await records.change(`tries/${key}`, before => {
            const recent = (before?.at || []).filter(at => now() - at < HOUR);
            over = recent.length >= most;
            return over ? undefined : { at: [...recent, now()] };
        });
        if (over) fail(429, 'Too many codes were asked for. Try again in an hour.');
    }

    const show = async person => ({ phone: person?.phone ? `(•••)\u00a0•••-${person.phone.slice(-4)}` : null, on: getsTexts(person), stopped: Boolean(person?.stopped), approved: Boolean(await ready({ records })) });

    /** When they showed they are 21. Checked before anything is texted. */
    function checkAge(birthDate) {
        const date = readBirthDate(birthDate || {}, new Date(now()));
        if (!date) fail(400, 'Enter your full date of birth.');
        if (!isOldEnough(date, new Date(now()))) fail(403, 'You need to be 21 or older to get texts.');
        return new Date(now()).toISOString();
    }

    async function start(actor, { phone, birthDate, consent }) {
        const adultAt = checkAge(birthDate);
        if (consent !== true) fail(400, 'Tick the box to agree to texts first.');
        const number = cleanPhone(phone);
        if (!number) fail(400, 'Enter a US or Canadian mobile number with its area code.');
        await verify.service();
        await limit(`user-${actor.id}`, 5);
        await limit(numberKey(number).slice(7), 5);
        const problem = await verify.send(number);
        if (problem) fail(problem.status, problem.message);
        await records.change(`pending/${actor.id}`, () => ({ phone: number, at: now(), adultAt, consent: { at: new Date(now()).toISOString(), text: CONSENT } }));
        return { sent: true };
    }

    async function confirm(actor, { code }) {
        const pending = await records.read(`pending/${actor.id}`);
        if (!pending?.adultAt || now() - pending.at > HOUR) fail(400, 'That code has expired. Ask for a new one.');
        if (!/^\d{6}$/.test(String(code || '').trim())) fail(400, 'Enter the 6 digits from the text.');
        const wrong = await verify.check(pending.phone, String(code).trim());
        if (wrong) fail(400, wrong);
        // One number belongs to one person: whoever proved it last.
        const before = await records.read(numberKey(pending.phone));
        if (before && before.userId !== actor.id) await records.change(personKey(before.userId), person => person?.phone === pending.phone ? { ...person, phone: null, on: false, chats: [] } : undefined);
        const old = (await records.read(personKey(actor.id)))?.phone;
        await records.change(numberKey(pending.phone), () => ({ userId: actor.id }));
        if (old && old !== pending.phone) await records.remove(numberKey(old));
        const service = await ready({ records });
        const person = await records.change(personKey(actor.id), was => ({ ...was, phone: pending.phone, on: true, verifiedAt: new Date(now()).toISOString(), adultAt: pending.adultAt, consent: pending.consent, welcomed: Boolean(service),
            stopped: old === pending.phone && Boolean(was?.stopped), chats: old === pending.phone ? was?.chats || [] : [] }));
        await records.remove(`pending/${actor.id}`);
        if (service) await sendText(actor.id, pending.phone, WELCOME, { service, records, call });
        return show(await records.read(personKey(actor.id)) || person);
    }

    async function change(actor, { action, birthDate, consent }) {
        const before = await records.read(personKey(actor.id));
        if (!before?.phone) fail(400, 'Add your number first.');
        if (action === 'remove') {
            await records.remove(numberKey(before.phone));
            await records.remove(personKey(actor.id));
            return show(null);
        }
        let adultAt;
        if (action === 'on') {
            adultAt = checkAge(birthDate);
            if (consent !== true) fail(400, 'Tick the box to agree to texts first.');
            if (before.stopped) fail(409, 'You stopped our texts by replying STOP. Text START to the same number to get them again.');
        }
        return show(await records.change(personKey(actor.id), person => ({ ...person, on: action === 'on', ...(action === 'on' && { adultAt, consent: { at: new Date(now()).toISOString(), text: CONSENT } }) })));
    }

    return async function phoneTexts(request) {
        if (!['GET', 'POST'].includes(request.method)) return json(405, { error: 'Method not allowed.' });
        try {
            const actor = authenticate(request);
            if (!actor) fail(401, 'Sign in to get texts.');
            if (request.method === 'GET') return json(200, await show(await records.read(personKey(actor.id))));
            const body = await request.json().catch(() => null) || {};
            if (body.action === 'start') return json(200, await start(actor, body));
            if (body.action === 'confirm') return json(200, await confirm(actor, body));
            if (['on', 'off', 'remove'].includes(body.action)) return json(200, await change(actor, body));
            return json(400, { error: 'Unknown request.' });
        } catch (error) {
            if (error.status) return json(error.status, { error: error.message });
            console.error('phone-texts failed:', error?.message || error);
            return json(503, { error: 'Texts can’t be set up right now. Please try again.' });
        }
    };
}

export default createPhoneTextsHandler();
export const config = { path: '/api/phone-texts' };
