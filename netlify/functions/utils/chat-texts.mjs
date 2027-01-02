// Texts a new chat message to the people on its plan who get texts and want this one (/api/send-notification).
import { airtable } from './chat-reply.mjs';
import { chatWriters } from './chat-writers.mjs';
import { tellNow } from '../../../utils/notificationRules.mjs';
import { aimedAt, readSettings } from './notification-settings.mjs';
import { textAboutChat, textedPeople, textsReady } from './phone-texts.mjs';
import newMessage from './new-message.js';
import messageTexts from './message-text.js';

export async function textChatMessage({ recordId, reply, guests: { guestCanSeeMessage, readGuestIds, readSharedIds } }, { load = airtable, texted = textedPeople, ready = textsReady, tell = textAboutChat, settings: read = readSettings } = {}) {
    const message = await load(`Messages/${recordId}`);
    if (!message) throw new Error('Could not read the message');
    const planId = message.fields.SessionID?.[0];
    if (!newMessage.isNewMessage(message) || !planId || message.fields.SenderID === 'system') return 0;
    const plan = await load(`Sessions/${planId}`);
    const people = (plan?.fields?.Collaborators || []).filter(id => id !== message.fields.SenderID);
    const on = people.length ? await texted(people) : new Set();
    if (!on.size) return 0;
    const guests = new Set(await readGuestIds(planId));
    const guestsMayRead = ![...on].some(id => guests.has(id)) || await guestCanSeeMessage(message, { shared: await readSharedIds(planId), selfId: null, find: id => load(`Messages/${id}`) });
    const { root, writers } = await chatWriters(message, planId, load);
    const isReply = reply === true && Boolean(message.fields.ParentMessageID);
    const query = new URLSearchParams({ filterByFormula: `OR(${plan.fields.Collaborators.map(id => `RECORD_ID()='${id}'`).join(',')})` });
    for (const field of ['Name', 'NotificationFrequency']) query.append('fields[]', field);
    const found = new Map(((await load(`Users?${query}`))?.records || []).map(user => [user.id, user]));
    const users = plan.fields.Collaborators.map(id => found.get(id) || { id, fields: {} });
    const settings = await read({ planId, storeId: plan.fields.Stores?.[0], userIds: [...on] });
    const aimed = aimedAt(message, users, settings.urgent);
    const recipients = users.filter(user => on.has(user.id) && (guestsMayRead || !guests.has(user.id))).filter(user => {
        const choice = settings.choice(user, { threadId: root.id, texts: true });
        return choice.by !== 'email' && tellNow(choice, { direct: aimed.has(user.id), isReply, isWriter: writers.has(user.id) });
    }).map(({ id }) => id);
    if (!recipients.length) return 0;
    const service = await ready();
    const sent = await Promise.all(recipients.map(id => tell(id, { chat: root.id, planId, planName: plan.fields.Name, messageId: recordId,
        sender: message.fields.SenderName, text: messageTexts.messageText(message.fields.Content) }, { service })));
    return sent.filter(Boolean).length;
}
