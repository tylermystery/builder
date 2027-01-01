// The daily digest: every new chat message in someone's plans, numbered, so one email can answer
// several of them (email-replies.mjs). When each person last got one is kept in Blobs.
import { DIGEST_USERS, updatesFooter } from './email-updates.mjs';
import { textedPeople } from './phone-texts.mjs';
import { newDigestId, repliesReady, replyAddress, replyRecords, REPLY_MARKER } from './reply-address.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;
const MOST_BACK_MS = 7 * DAY_MS;
const MOST_PER_PLAN = 10;
const MOST_TEXT = 1500;

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const many = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

async function airtable(path) {
    const response = await fetch(`https://api.airtable.com/v0/${process.env.BASE_ID}/${path}`, { headers: { Authorization: `Bearer ${process.env.AIRTABLE_PAT}` } });
    return response.ok ? response.json() : Promise.reject(new Error(`Could not read ${path.split(/[?/]/)[0]} (${response.status})`));
}

async function list(table, formula, fields) {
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
export function buildDigestEmail({ plans, replyTo, address, baseUrl, footer = { html: '', text: '', headers: {} } }) {
    const total = plans.reduce((sum, plan) => sum + plan.total, 0);
    let number = 0;
    const texts = [];
    const sections = plans.map(plan => {
        const url = `${baseUrl}/?session=${plan.id}`;
        const more = plan.total - plan.messages.length;
        texts.push(`== ${plan.name} ==`);
        const messages = plan.messages.map(message => {
            number++;
            const mail = replyTo && address(message.id);
            texts.push(`${replyTo ? `[${number}] ` : ''}${message.sender}: ${message.text}`);
            return `<div style="padding: 8px 12px; margin: 6px 0; background: #f8f9fa; border-radius: 6px; font-size: 14px;">
                ${replyTo ? `<span style="display: inline-block; min-width: 18px; margin-right: 6px; padding: 1px 4px; background: #667eea; color: #fff; border-radius: 10px; text-align: center; font-size: 12px; font-weight: 600;">${number}</span>` : ''}<strong>${esc(message.sender)}:</strong>
                ${esc(message.text).replaceAll('\n', '<br>')}
                ${mail ? `<div style="margin-top: 6px;"><a href="mailto:${mail}?subject=${encodeURIComponent(`Re: ${plan.name}`)}" style="color: #667eea; font-size: 13px;">Reply to ${esc(message.sender)}</a></div>` : ''}
            </div>`;
        }).join('');
        if (more) texts.push(`…and ${more} earlier`);
        texts.push(`View plan: ${url}`, '');
        return `<div style="margin-bottom: 20px; padding: 16px; background: #fff; border-radius: 10px; border: 1px solid #e9ecef;">
            <h3 style="margin: 0 0 8px 0; color: #333; font-size: 15px;">${esc(plan.name)}</h3>
            <p style="margin: 0 0 10px 0; color: #6c757d; font-size: 13px;">${many(plan.total, 'new message')}${more ? ` (the latest ${plan.messages.length} are below)` : ''}</p>
            ${messages}
            <a href="${esc(url)}" style="display: inline-block; margin-top: 10px; padding: 8px 16px; background: #667eea; color: white; text-decoration: none; border-radius: 6px; font-size: 13px; font-weight: 500;">View Plan</a>
        </div>`;
    }).join('');
    const how = !replyTo ? '' : number > 1
        ? 'Answer several at once: reply to this email and start each answer with its number, like “1: Yes, 6pm works”. Put each answer on its own line.'
        : 'Reply to this email to answer in the chat.';
    return {
        subject: `Daily Digest: ${many(total, 'new update')} in your plans`,
        ...(replyTo && { replyTo: { email: replyTo, name: 'Reply in the chat' } }),
        headers: footer.headers,
        text: [replyTo && `${REPLY_MARKER}\n`, how && `${how}\n`, ...texts].filter(line => line !== null && line !== false && line !== undefined).join('\n') + footer.text,
        html: `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; background: #f5f5f5;">
            ${replyTo ? `<p style="color: #888; font-size: 12px; margin: 0 0 12px;">${REPLY_MARKER}</p>` : ''}
            <div style="text-align: center; margin-bottom: 20px;">
                <h2 style="color: #333; margin: 0;">Your Daily Activity Digest</h2>
                <p style="color: #6c757d; font-size: 14px; margin-top: 4px;">${many(total, 'new update')} across ${many(plans.length, 'plan')}</p>
                ${how ? `<p style="color: #495057; font-size: 13px; margin: 8px 0 0;">${how}</p>` : ''}
            </div>
            ${sections}
            ${footer.html}
        </div>`
    };
}

export async function sendDailyDigests({ guests: { guestCanSeeMessage, readGuestIds, readSharedIds }, messageText, send, baseUrl, records = replyRecords, texted = textedPeople, now = Date.now() }) {
    let users = (await list('Users', DIGEST_USERS, ['Name', 'Email', 'NotificationFrequency'])).filter(user => user.fields.Email);
    // People who get chats as texts have had them already.
    const byText = await texted(users.map(user => user.id)).catch(error => { console.error('[daily-digest] Could not read who gets texts:', error.message); return new Set(); });
    users = users.filter(user => !byText.has(user.id));
    if (!users.length) return { users: 0, sent: 0, failed: 0 };
    const since = new Map(await Promise.all(users.map(async user => {
        const last = Date.parse((await records.read(`digest-sent/${user.id}`))?.at);
        return [user.id, Math.max(now - MOST_BACK_MS, last || now - DAY_MS)];
    })));

    // Read once for everyone. The time a record was made is used: most messages have no Timestamp.
    const messages = (await list('Messages', `AND(IS_AFTER(CREATED_TIME(), '${new Date(Math.min(...since.values())).toISOString()}'), {SenderID}!='system')`,
        ['Content', 'SenderName', 'SenderID', 'SessionID', 'ParentMessageID', 'IsDeleted']))
        .filter(({ fields, createdTime }) => !fields.IsDeleted && fields.Content && fields.SessionID?.length && Date.parse(createdTime) <= now)
        .sort((a, b) => a.createdTime.localeCompare(b.createdTime));
    const planIds = [...new Set(messages.map(message => message.fields.SessionID[0]))];
    const plans = [];
    for (let i = 0; i < planIds.length; i += 50) {
        plans.push(...await list('Sessions', `OR(${planIds.slice(i, i + 50).map(id => `RECORD_ID()='${id}'`).join(',')})`, ['Name', 'Collaborators']));
    }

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
    const canReply = await repliesReady(records);
    let sent = 0, failed = 0;
    for (const user of users) {
        try {
            const mine = [];
            for (const plan of plans.filter(plan => plan.fields.Collaborators?.includes(user.id))) {
                let found = messages.filter(({ fields, createdTime }) => fields.SessionID[0] === plan.id && fields.SenderID !== user.id && Date.parse(createdTime) > since.get(user.id));
                if (!found.length) continue;
                const [guestIds, shared] = await guestsOf(plan.id);
                if (guestIds.includes(user.id)) { // guests see only what is shared
                    const seen = await Promise.all(found.map(message => guestCanSeeMessage(message, { shared, selfId: user.id, find })));
                    found = found.filter((_, index) => seen[index]);
                }
                if (!found.length) continue;
                mine.push({ id: plan.id, name: plan.fields.Name || 'Unnamed Plan', total: found.length, messages: found.slice(-MOST_PER_PLAN).map(message => {
                    const text = messageText(message.fields.Content);
                    return { id: message.id, sender: message.fields.SenderName || 'Anonymous', text: text.length > MOST_TEXT ? `${text.slice(0, MOST_TEXT)}… (open the plan to read the rest)` : text };
                }) });
            }
            if (!mine.length) continue;
            const id = newDigestId();
            const replyTo = canReply ? replyAddress('d', { userId: user.id, id }, now) : null;
            if (replyTo) await records.change(`digest/${id}`, () => ({ userId: user.id, at: new Date(now).toISOString(), messages: mine.flatMap(plan => plan.messages.map(message => message.id)) }));
            await send({ to: user.fields.Email, ...buildDigestEmail({ plans: mine, replyTo, baseUrl,
                footer: updatesFooter(baseUrl, user.id, user.fields.NotificationFrequency ? 'You chose a daily summary of the chats in your plans.' : 'We now send a daily summary when there are new chats in your plans.'),
                address: messageId => replyAddress('m', { userId: user.id, id: messageId }, now) }) });
            await records.change(`digest-sent/${user.id}`, () => ({ at: new Date(now).toISOString() }));
            sent++;
        } catch (error) {
            failed++;
            console.error(`[daily-digest] Error processing user ${user.id}:`, error.message);
        }
    }
    return { users: users.length, sent, failed };
}
