// The digest: new chat messages in someone's plans that they weren't told about right away and haven't read
// or answered since, by chat. Numbered, so one email can answer several of them (email-replies.mjs). When
// everything was read, there is none. Runs daily; what waits for the weekly digest comes along on Mondays.
// When each person last got either is kept in Blobs, like what they read (notification-settings.mjs).
import { hasEnded } from '../../../utils/eventEnd.mjs';
import { gardenLine } from '../../../utils/gardenRules.mjs';
import { digestFor } from '../../../utils/notificationRules.mjs';
import { updatesFooter } from './email-updates.mjs';
import { aimedAt, answeredUntil, notificationRecords, readKey, readSettings, readUntil } from './notification-settings.mjs';
import { textedPeople } from './phone-texts.mjs';
import { sharedRecords } from './shared-record.mjs';
import { newDigestId, repliesReady, replyAddress, replyRecords, REPLY_MARKER } from './reply-address.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;
const MOST_BACK_MS = 7 * DAY_MS;
const MOST_PER_PLAN = 10;
const MOST_TEXT = 1500;
const MOST_ABOUT = 80;

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const many = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

async function airtable(path) {
    const response = await fetch(`https://api.airtable.com/v0/${process.env.BASE_ID}/${path}`, { headers: { Authorization: `Bearer ${process.env.AIRTABLE_PAT}` } });
    return response.ok ? response.json() : Promise.reject(new Error(`Could not read ${path.split(/[?/]/)[0]} (${response.status})`));
}

export async function list(table, formula, fields) {
    const query = new URLSearchParams({ filterByFormula: formula });
    for (const field of fields) query.append('fields[]', field);
    const records = [];
    while (true) {
        const page = await airtable(`${table}?${query}`);
        records.push(...page.records);
        if (!page.offset) return records;
        query.set('offset', page.offset);
    }
}

/** The email. `address(messageId)` gives the reply address of one message, or null when replies are off. */
export function buildDigestEmail({ plans, replyTo, address, baseUrl, weekly = false, read = 0, waiting = 0, footer = { html: '', text: '', headers: {} } }) {
    const total = plans.reduce((sum, plan) => sum + plan.total, 0);
    let number = 0;
    const texts = [];
    const sections = plans.map(plan => {
        const url = `${baseUrl}/?session=${plan.id}`;
        const more = plan.total - plan.messages.length;
        texts.push(`== ${plan.name} ==`);
        const messages = plan.messages.map((message, index) => {
            number++;
            const begins = message.chat && message.chat !== plan.messages[index - 1]?.chat, ends = message.chat && message.chat !== plan.messages[index + 1]?.chat;
            const chatUrl = `${url}&chat=all&chatThread=${plan.messages.find(each => each.chat === message.chat).id}`;
            if (begins && message.about) texts.push(`In “${message.about}”:`);
            const mail = replyTo && address(message.id);
            texts.push(`${replyTo ? `[${number}] ` : ''}${message.sender}: ${message.text}`);
            return `${begins && message.about ? `<p style="margin: 14px 0 4px; color: #6c757d; font-size: 13px;">In “${esc(message.about)}”</p>` : ''}<div style="padding: 8px 12px; margin: 6px 0; background: #f8f9fa; border-radius: 6px; font-size: 14px;">
                ${replyTo ? `<span style="display: inline-block; min-width: 18px; margin-right: 6px; padding: 1px 4px; background: #667eea; color: #fff; border-radius: 10px; text-align: center; font-size: 12px; font-weight: 600;">${number}</span>` : ''}<strong>${esc(message.sender)}:</strong>
                ${esc(message.text).replaceAll('\n', '<br>')}
                ${mail ? `<div style="margin-top: 6px;"><a href="mailto:${mail}?subject=${encodeURIComponent(`Re: ${plan.name}`)}" style="color: #667eea; font-size: 13px;">Reply to ${esc(message.sender)}</a></div>` : ''}
            </div>${ends ? `<div><a href="${esc(chatUrl)}" style="color: #667eea; font-size: 13px;">Open this chat</a></div>` : ''}`;
        }).join('');
        if (more) texts.push(`…and ${more} earlier`);
        if (plan.garden) texts.push(`🌱 ${plan.garden}`);
        texts.push(`View plan: ${url}`, '');
        return `<div style="margin-bottom: 20px; padding: 16px; background: #fff; border-radius: 10px; border: 1px solid #e9ecef;">
            <h3 style="margin: 0 0 8px 0; color: #333; font-size: 15px;">${esc(plan.name)}</h3>
            <p style="margin: 0 0 10px 0; color: #6c757d; font-size: 13px;">${many(plan.total, 'new message')}${more ? ` (the latest ${plan.messages.length} are below)` : ''}</p>
            ${messages}
            ${plan.garden ? `<p style="margin: 12px 0 0; color: #2c6e35; font-size: 13px;">🌱 ${esc(plan.garden)}</p>` : ''}
            <a href="${esc(url)}" style="display: inline-block; margin-top: 10px; padding: 8px 16px; background: #667eea; color: white; text-decoration: none; border-radius: 6px; font-size: 13px; font-weight: 500;">View Plan</a>
        </div>`;
    }).join('');
    const notes = [
        read && `${many(read, 'message')} you already read or answered ${read === 1 ? 'was' : 'were'} left out.`,
        waiting && `${many(waiting, 'message')} for you that we already sent ${waiting === 1 ? 'is' : 'are'} still unread in the app.`
    ].filter(Boolean);
    const how = !replyTo ? '' : number > 1
        ? 'Answer several at once: reply to this email and start each answer with its number, like “1: Yes, 6pm works”. Put each answer on its own line.'
        : 'Reply to this email to answer in the chat.';
    return {
        subject: `${weekly ? 'Weekly' : 'Daily'} Digest: ${many(total, 'new update')} in your plans`,
        ...(replyTo && { replyTo: { email: replyTo, name: 'Reply in the chat' } }),
        headers: footer.headers,
        text: [replyTo && `${REPLY_MARKER}\n`, how && `${how}\n`, ...texts, notes.length > 0 && `${notes.join(' ')}\nEverything new: ${baseUrl}/?updates=1`].filter(line => line !== null && line !== false && line !== undefined).join('\n') + footer.text,
        html: `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; background: #f5f5f5;">
            ${replyTo ? `<p style="color: #888; font-size: 12px; margin: 0 0 12px;">${REPLY_MARKER}</p>` : ''}
            <div style="text-align: center; margin-bottom: 20px;">
                <h2 style="color: #333; margin: 0;">Your ${weekly ? 'Weekly' : 'Daily'} Activity Digest</h2>
                <p style="color: #6c757d; font-size: 14px; margin-top: 4px;">${many(total, 'new update')} across ${many(plans.length, 'plan')}</p>
                ${how ? `<p style="color: #495057; font-size: 13px; margin: 8px 0 0;">${how}</p>` : ''}
            </div>
            ${sections}
            ${notes.length ? `<p style="text-align: center; color: #6c757d; font-size: 13px;">${notes.join(' ')}</p>` : ''}
            <p style="text-align: center; font-size: 13px;"><a href="${esc(baseUrl)}/?updates=1" style="color: #667eea;">See everything new in your plans</a></p>
            ${footer.html}
        </div>`
    };
}

/** One line about the plan's garden, in a digest that is sent anyway. Nothing once the event is over or the garden is off. */
async function gardenNote(plan, readGarden, now) {
    try {
        const { eventDetails = {} } = JSON.parse(plan.fields['Items with Variations'] || '{}') || {};
        if (eventDetails._celebration?.garden === false || hasEnded({ Date: plan.fields.Date || eventDetails.date, Start_time: eventDetails.startTime, End_time: eventDetails.endTime, Duration: eventDetails.duration }, new Date(now))) return '';
        const garden = await readGarden(plan.id);
        return garden ? gardenLine(garden, now) : '';
    } catch (error) { console.error('[daily-digest] Garden left out:', error?.message || error); return ''; }
}

export const inChunks = async (ids, read) => { const found = []; for (let i = 0; i < ids.length; i += 50) found.push(...await read(`OR(${ids.slice(i, i + 50).map(id => `RECORD_ID()='${id}'`).join(',')})`)); return found; };

export async function sendDailyDigests({ guests: { guestCanSeeMessage, readGuestIds, readSharedIds }, messageText, send, baseUrl, records = replyRecords, texted = textedPeople, settings: read = readSettings, notices = notificationRecords, garden = planId => sharedRecords('plan-garden').read(planId), now = Date.now() }) {
    const isMonday = new Date(now).getUTCDay() === 1;
    // Read once for everyone. The time a record was made is used: most messages have no Timestamp.
    const messages = (await list('Messages', `AND(IS_AFTER(CREATED_TIME(), '${new Date(now - MOST_BACK_MS).toISOString()}'), {SenderID}!='system')`,
        ['Content', 'SenderName', 'SenderID', 'SessionID', 'ParentMessageID', 'IsDeleted']))
        .filter(({ fields, createdTime }) => !fields.IsDeleted && fields.Content && fields.SessionID?.length && Date.parse(createdTime) <= now)
        .sort((a, b) => a.createdTime.localeCompare(b.createdTime));
    const plans = await inChunks([...new Set(messages.map(message => message.fields.SessionID[0]))], formula => list('Sessions', formula, ['Name', 'Collaborators', 'Stores', 'Date', 'Items with Variations']));
    const everyone = await inChunks([...new Set(plans.flatMap(plan => plan.fields.Collaborators || []))], formula => list('Users', formula, ['Name', 'Email', 'NotificationFrequency']));
    const people = new Map(everyone.map(user => [user.id, user]));
    const users = everyone.filter(user => user.fields.Email);
    if (!users.length) return { users: 0, sent: 0, failed: 0 };
    const byText = await texted(users.map(user => user.id)).catch(error => { console.error('[daily-digest] Could not read who gets texts:', error.message); return new Set(); });
    const since = new Map(await Promise.all(users.map(async user => {
        const [day, week] = (await Promise.all([records.read(`digest-sent/${user.id}`), records.read(`digest-weekly/${user.id}`)])).map(record => Date.parse(record?.at));
        return [user.id, { daily: Math.max(now - MOST_BACK_MS, day || now - DAY_MS), weekly: Math.max(now - MOST_BACK_MS, week || 0) }];
    })));
    const asked = new Map(); // people are on several plans; each is read once
    const once = { read: key => { if (!asked.has(key)) asked.set(key, (async () => notices.read(key))()); return asked.get(key); } };
    const reads = new Map(await Promise.all(users.map(async user => [user.id, await once.read(readKey(user.id)).catch(error => { console.error('[daily-digest] Could not read what was read:', error?.message || error); return null; })])));
    const settings = new Map(await Promise.all(plans.map(async plan => [plan.id, await read({ planId: plan.id, storeId: plan.fields.Stores?.[0], userIds: plan.fields.Collaborators || [] }, once)])));

    const known = new Map(messages.map(message => [message.id, message]));
    const find = async id => {
        if (!known.has(id)) known.set(id, await airtable(`Messages/${id}`).catch(() => null));
        return known.get(id);
    };
    const planGuests = new Map();
    const guestsOf = id => {
        if (!planGuests.has(id)) planGuests.set(id, Promise.all([readGuestIds(id), readSharedIds(id)]));
        return planGuests.get(id);
    };
    const rootOf = async message => {
        let root = message;
        for (let depth = 0; root.fields.ParentMessageID && depth < 10; depth++) {
            const parent = await find(root.fields.ParentMessageID);
            if (!parent?.fields?.SessionID?.includes(message.fields.SessionID[0])) break;
            root = parent;
        }
        return root.id;
    };
    const roots = new Map(); // one at a time: Airtable takes only a few requests a second
    for (const message of messages) roots.set(message.id, await rootOf(message));
    const ofPlan = new Map(plans.map(plan => [plan.id, messages.filter(({ fields }) => fields.SessionID[0] === plan.id)]));
    const canReply = await repliesReady(records);
    const gardens = new Map();
    const gardenOf = plan => { if (!gardens.has(plan.id)) gardens.set(plan.id, gardenNote(plan, garden, now)); return gardens.get(plan.id); };
    let sent = 0, failed = 0;
    for (const user of users) {
        try {
            const mine = [], told = new Set();
            let leftOut = 0, waiting = 0; // read or answered already; told right away and still unread
            for (const plan of plans.filter(plan => plan.fields.Collaborators?.includes(user.id))) {
                let found = [];
                const extra = { read: [], waiting: [] };
                const kinds = new Map();
                const about = settings.get(plan.id);
                const members = plan.fields.Collaborators.map(id => people.get(id)).filter(Boolean);
                const answered = answeredUntil(ofPlan.get(plan.id), user.id, about.via, message => roots.get(message.id));
                for (const message of ofPlan.get(plan.id).filter(({ fields }) => fields.SenderID !== user.id)) {
                    const chat = roots.get(message.id), at = Date.parse(message.createdTime);
                    const choice = about.choice(user, { threadId: chat, texts: byText.has(user.id) });
                    const direct = aimedAt(message, members, about.urgent).has(user.id);
                    const isRead = at <= Math.max(readUntil(reads.get(user.id), plan.id, chat), answered.get(chat) || 0);
                    const kind = digestFor(choice, { direct });
                    if (!kind) { // told right away, which isn't repeated, or only wanted in the app
                        if (direct && !isRead && choice.when !== 'app' && choice.when !== 'all' && at > since.get(user.id).daily) extra.waiting.push(message);
                        continue;
                    }
                    if ((kind === 'weekly' && !isMonday) || at <= since.get(user.id)[kind]) continue;
                    if (isRead) { extra.read.push(message); continue; }
                    kinds.set(message, kind);
                    found.push(message);
                }
                if (![found, extra.read, extra.waiting].some(each => each.length)) continue;
                const [guestIds, shared] = await guestsOf(plan.id);
                if (guestIds.includes(user.id)) { // guests see only what is shared
                    const visible = async list => { const seen = await Promise.all(list.map(message => guestCanSeeMessage(message, { shared, selfId: user.id, find }))); return list.filter((_, index) => seen[index]); };
                    found = await visible(found);
                    for (const key of ['read', 'waiting']) extra[key] = await visible(extra[key]);
                }
                leftOut += extra.read.length;
                waiting += extra.waiting.length;
                if (!found.length) continue;
                for (const message of found) told.add(kinds.get(message));
                // The latest ones, by chat; the chats in the order of their first message here.
                const latest = Map.groupBy(found.slice(-MOST_PER_PLAN), message => roots.get(message.id));
                mine.push({ id: plan.id, name: plan.fields.Name || 'Unnamed Plan', total: found.length, garden: await gardenOf(plan), messages: [...latest.values()].flat().map(message => {
                    const text = messageText(message.fields.Content), chat = roots.get(message.id);
                    const start = latest.get(chat)[0].id === chat ? '' : messageText(known.get(chat)?.fields?.Content || '').replace(/\s+/g, ' ').trim();
                    return { id: message.id, chat, about: start.length > MOST_ABOUT ? `${start.slice(0, MOST_ABOUT - 1).trimEnd()}…` : start, sender: message.fields.SenderName || 'Anonymous', text: text.length > MOST_TEXT ? `${text.slice(0, MOST_TEXT)}… (open the plan to read the rest)` : text };
                }) });
            }
            if (!mine.length) continue;
            const id = newDigestId();
            const replyTo = canReply ? replyAddress('d', { userId: user.id, id }, now) : null;
            if (replyTo) await records.change(`digest/${id}`, () => ({ userId: user.id, at: new Date(now).toISOString(), messages: mine.flatMap(plan => plan.messages.map(message => message.id)) }));
            await send({ to: user.fields.Email, ...buildDigestEmail({ plans: mine, replyTo, baseUrl, weekly: !told.has('daily'), read: leftOut, waiting,
                footer: updatesFooter(baseUrl, user.id, `You get a ${told.has('daily') ? 'daily' : 'weekly'} summary when there are new chats in your plans.`),
                address: messageId => replyAddress('m', { userId: user.id, id: messageId }, now) }) });
            for (const kind of told) await records.change(`${kind === 'daily' ? 'digest-sent' : 'digest-weekly'}/${user.id}`, () => ({ at: new Date(now).toISOString() }));
            sent++;
        } catch (error) {
            failed++;
            console.error(`[daily-digest] Error processing user ${user.id}:`, error.message);
        }
    }
    return { users: users.length, sent, failed };
}
