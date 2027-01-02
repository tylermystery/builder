// /api/email-updates: how often someone is emailed about their plans.
//
//   GET ?t=…                    the page behind the link in every email; no sign-in needed
//   POST ?t=…                   its buttons ({ choice }), or a mail program's own unsubscribe button
//   … &for=tasks                the same for reminders before tasks are due, which are on or off
//   GET, signed in              { frequency, ask }: whether the app should ask now
//   POST { choice }, signed in  save it;  POST { later: true }  keep what it is and don't ask again
//
// Opening the link changes nothing by itself: mail filters open every link in an email.
import roster from './utils/plan-email-invites.mjs';
import { CHOICES, WHEN_OF, choiceOf, markAsked, readUpdatesToken, shouldAsk } from './utils/email-updates.mjs';
import { readSettings, saveAccountChoice, saveTaskReminders, taskReminders } from './utils/notification-settings.mjs';
import { WHEN } from '../../utils/notificationRules.mjs';
import { replyRecords } from './utils/reply-address.mjs';

const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export async function airtable(userId, body) {
    return fetch(`https://api.airtable.com/v0/${process.env.BASE_ID}/Users/${userId}`, {
        method: body ? 'PATCH' : 'GET', headers: { Authorization: `Bearer ${process.env.AIRTABLE_PAT}`, 'Content-Type': 'application/json' },
        ...(body && { body: JSON.stringify(body) }), signal: AbortSignal.timeout(8000)
    });
}

export async function loadUser(userId) {
    const response = await airtable(userId);
    if ([403, 404].includes(response.status)) return null;
    if (!response.ok) throw new Error(`Could not read the account (${response.status})`);
    return response.json();
}

export async function saveFrequency(userId, choice) {
    const fields = { NotificationFrequency: choice };
    let response = await airtable(userId, { fields });
    // Airtable refuses a choice its list doesn't have yet unless it may add it.
    if (response.status === 422) response = await airtable(userId, { fields, typecast: true });
    if (!response.ok) throw new Error(`Could not save the setting (${response.status})`);
}

const saveUser = async (user, choice) => saveAccountChoice(user.id, { when: WHEN_OF[choice], frequency: user.fields.NotificationFrequency }, legacy => saveFrequency(user.id, legacy));
/** What they have now: { when, choice }, `choice` being one of CHOICES or null. */
const now = async user => { const { when } = (await readSettings({ userIds: [user.id] })).choice(user); return { when, choice: choiceOf(when) }; };

/** Whether they are reminded of their tasks. */
const remindedNow = async user => { const settings = await readSettings({ userIds: [user.id] }); return taskReminders(settings.people.get(user.id), settings.choice(user)).on; };
const taskChoice = (token, on) => `<form method="post" action="/api/email-updates?t=${esc(token)}&amp;for=tasks"><button name="choice" value="${on ? 'off' : 'on'}"><strong>${on ? 'Turn off task reminders' : 'Turn task reminders on'}</strong><span>${on ? 'Everything else stays as it is' : 'About an hour before a task given to you is due'}</span></button></form>`;

function page({ status = 200, title, message = '', current, token, form = null }) {
    const options = form ?? (!token ? '' : `<form method="post" action="/api/email-updates?t=${esc(token)}">${Object.entries(CHOICES).map(([value, label]) =>
        `<button name="choice" value="${value}"${value === current ? ' aria-current="true"' : ''}><strong>${label}${value === current ? ' ✓' : ''}</strong><span>${WHEN[WHEN_OF[value]].about}</span></button>`).join('')}</form>`);
    return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><meta name="referrer" content="no-referrer"><title>Email updates</title><style>
:root{color-scheme:light dark}body{font:16px/1.5 system-ui,sans-serif;max-width:460px;margin:0 auto;padding:48px 20px;background:light-dark(#f6f6f9,#15171b);color:light-dark(#26262e,#dfe2e7)}
h1{font-size:1.5rem;margin:0 0 .5rem}form{display:grid;gap:10px;margin:24px 0}button{font:inherit;text-align:left;padding:14px 16px;border:1px solid light-dark(#d5d5de,#3a3e47);border-radius:12px;background:light-dark(#fff,#1f2228);color:inherit;cursor:pointer}
button:hover{border-color:#667eea}button[aria-current]{border:2px solid #667eea}button span{display:block;font-size:.875rem;color:light-dark(#5d5d6b,#a9aeb8)}a{color:light-dark(#4b5bd0,#9aa8ff)}</style></head>
<body><main><h1>${title}</h1><p role="status">${message}</p>${options}<p><a href="/">Open WhatTheFun</a></p></main></body></html>`,
    { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store', 'X-Frame-Options': 'DENY' } });
}

export function createEmailUpdatesHandler({ records = replyRecords, authenticate = roster.getActor, load = loadUser, save = saveUser, read = now, reminded = remindedNow, saveReminded = (userId, remind) => saveTaskReminders(userId, { remind }) } = {}) {
    const choose = async (user, choice) => {
        await save(user, choice);
        await markAsked(user.id, records).catch(error => console.error('email-updates: saved, but may ask again:', error?.message || error));
    };

    async function byLink(request, token) {
        const userId = readUpdatesToken(token);
        const user = userId && await load(userId);
        if (!user) return page({ status: 400, title: 'This link doesn’t work', message: 'Sign in and open your account to change your email updates.' });
        if (new URL(request.url).searchParams.get('for') === 'tasks') {
            if (request.method === 'GET') { const on = await reminded(user); return page({ title: 'Task reminders', message: on ? 'You get a reminder about an hour before a task given to you is due.' : 'Task reminders are off.', form: taskChoice(token, on) }); }
            const given = new URLSearchParams(await request.text());
            const on = given.get('choice') === 'on';
            if (!on && given.get('choice') !== 'off' && !given.get('List-Unsubscribe')) return page({ status: 400, title: 'Task reminders', message: 'Choose one of these.', form: taskChoice(token, await reminded(user)) });
            await saveReminded(user.id, on);
            return page({ title: 'Saved', message: on ? 'Task reminders are on.' : 'Task reminders are off.', form: taskChoice(token, on) });
        }
        const { when, choice: current } = await read(user);
        if (request.method === 'GET') return page({ title: 'Email updates', message: `How often should we email ${esc(user.fields.Email || 'you')} about chats in your plans? Choices you made for one plan or chat stay.${current ? '' : ` Now: ${WHEN[when].label}.`}`, current, token });
        const form = new URLSearchParams(await request.text());
        const choice = form.get('List-Unsubscribe') ? 'None' : form.get('choice');
        if (!Object.hasOwn(CHOICES, choice)) return page({ status: 400, title: 'Email updates', message: 'Choose one of these.', current, token });
        await choose(user, choice);
        return page({ title: 'Saved', message: `Email updates: <strong>${CHOICES[choice]}</strong>. You can change it here any time.`, current: choice, token });
    }

    async function signedIn(request) {
        const actor = authenticate(request);
        if (!actor) return json(401, { error: 'Sign in to change your email updates.' });
        if (request.method === 'GET') {
            const user = await load(actor.id);
            return user ? json(200, { frequency: (await read(user)).choice || 'Digest', ask: Boolean(user.fields.Email) && await shouldAsk(user, records) }) : json(404, { error: 'This account no longer exists.' });
        }
        const { choice, later } = await request.json().catch(() => null) || {};
        if (later === true) { await markAsked(actor.id, records); return json(200, { ok: true }); }
        if (!Object.hasOwn(CHOICES, choice)) return json(400, { error: 'Choose how often to get email updates.' });
        const user = await load(actor.id);
        if (!user) return json(404, { error: 'This account no longer exists.' });
        await choose(user, choice);
        return json(200, { frequency: choice });
    }

    return async function emailUpdates(request) {
        if (!['GET', 'POST'].includes(request.method)) return json(405, { error: 'Method not allowed.' });
        const token = new URL(request.url).searchParams.get('t');
        try { return token === null ? await signedIn(request) : await byLink(request, token); } catch (error) {
            console.error('email-updates failed:', error?.message || error);
            return token === null ? json(503, { error: 'That couldn’t be saved. Please try again.' })
                : page({ status: 503, title: 'Something went wrong', message: 'Nothing was changed. Please try the link again in a minute.' });
        }
    };
}

export default createEmailUpdatesHandler();
export const config = { path: '/api/email-updates' };
