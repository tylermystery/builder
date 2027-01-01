// Texts a new chat message to the people on its plan who chose texts (/api/send-notification).
import { airtable } from './chat-reply.mjs';
import { chatWriters } from './chat-writers.mjs';
import { textAboutChat, textedPeople, textsReady } from './phone-texts.mjs';
import newMessage from './new-message.js';
import messageTexts from './message-text.js';

export async function textChatMessage({ recordId, reply, guests: { guestCanSeeMessage, readGuestIds, readSharedIds } }, { load = airtable, texted = textedPeople, ready = textsReady, tell = textAboutChat } = {}) {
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
    // A reply is for the people in that chat; anything else is for everyone on the plan.
    const isReply = reply === true && Boolean(message.fields.ParentMessageID);
    const recipients = [...on].filter(id => (guestsMayRead || !guests.has(id)) && (!isReply || writers.has(id)));
    if (!recipients.length) return 0;
    const service = await ready();
    const sent = await Promise.all(recipients.map(id => tell(id, { chat: root.id, planId, planName: plan.fields.Name, messageId: recordId,
        sender: message.fields.SenderName, text: messageTexts.messageText(message.fields.Content) }, { service })));
    return sent.filter(Boolean).length;
}
