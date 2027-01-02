const fetch = require('node-fetch');
const sgMail = require('@sendgrid/mail');
const { buildFrom, fetchStoreEmailSettings } = require('./email-config');
const { loadPlanSnapshot, buildSnapshotEmailParts } = require('./plan-snapshot-email');
const { escapeHtml } = require('./checkout-emails');
const { loadPlanGuests } = require('./plan-guests-loader');
const { isNewMessage } = require('./new-message');
const { messageText } = require('./message-text');

const { AIRTABLE_PAT, BASE_ID, SENDGRID_API_KEY, SITE_URL, URL } = process.env;
sgMail.setApiKey(SENDGRID_API_KEY);

// Notification type templates
const NOTIFICATION_TEMPLATES = {
  message: {
    subject: (data) => `New Message in your plan: "${data.sessionName}"`,
    html: (data) => `
      <p>Hi ${data.recipientName},</p>
      <p>You have a new message from <strong>${data.senderName}</strong> in your event plan, "${data.sessionName}":</p>
      <p style="padding: 12px; border-left: 4px solid #ccc; background: #f4f4f4;"><em>"${data.content}"</em></p>
      <p><a href="${data.viewPlanUrl}">Click here to view the plan and reply.</a></p>
    `
  },
  reply: {
    subject: (data) => `New reply in your plan: "${data.sessionName}"`,
    html: (data) => `
      <p>Hi ${data.recipientName},</p>
      <p><strong>${data.senderName}</strong> replied in a chat you’re part of in "${data.sessionName}":</p>
      <p style="padding: 12px; border-left: 4px solid #ccc; background: #f4f4f4;"><em>"${data.content}"</em></p>
      <p><a href="${data.viewPlanUrl}">Click here to view the plan and reply.</a></p>
    `
  },
  idea: {
    subject: (data) => `New Idea for your plan: "${data.sessionName}"`,
    html: (data) => `
      <p>Hi ${data.recipientName},</p>
      <p><strong>${data.senderName}</strong> shared a new idea in "${data.sessionName}":</p>
      <p style="padding: 12px; border-left: 4px solid #f0ad4e; background: #fffbf0;">💡 <em>"${data.content}"</em></p>
      <p><a href="${data.viewPlanUrl}">Check it out and upvote if you like it!</a></p>
    `
  }
};

async function findMessage(id) {
  const response = await fetch(`https://api.airtable.com/v0/${BASE_ID}/Messages/${id}`, { headers: { Authorization: `Bearer ${AIRTABLE_PAT}` } });
  return response.ok ? response.json() : null;
}

/** Reads a path in Airtable for chat-writers.mjs: null when it isn't there. */
async function readPath(path) {
  const response = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${path}`, { headers: { Authorization: `Bearer ${AIRTABLE_PAT}` } });
  return response.ok ? response.json() : null;
}

/** Who gets this as a text instead (send-notification-handler.js). If that can't be read, everyone is emailed. */
async function loadTexted(userIds) {
  try {
    const { textedPeople } = await import('./phone-texts.mjs');
    return await textedPeople(userIds);
  } catch (error) {
    console.error('Send-email-notification: could not read who gets texts:', error.message);
    return new Set();
  }
}

/** Tells their open apps, for the numbers and Updates there. Says who wrote and where, not what. */
async function signalNews({ listeners, aimed, isUrgent, message, root, planName, sender }) {
  try {
    const { signalPeople } = await import('./user-signal.mjs');
    const plan = message.fields.SessionID[0], chat = root.id, at = message.createdTime;
    const news = { plan, planName, chat, message: message.id, from: message.fields.SenderName || 'Someone', at };
    const ids = forYou => listeners.filter(user => aimed.has(user.id) === forYou).map(user => user.id);
    await Promise.all([signalPeople(ids(true), { news: { ...news, forYou: true, ...(isUrgent && { urgent: true }) } }), signalPeople(ids(false), { news }),
      sender && signalPeople([sender], { read: { plan, chats: [{ id: chat, at }] } })]);
  } catch (error) { console.error('Send-email-notification: open apps were not told:', error.message); }
}

/** How each recipient can answer by email, or null while that isn't set up (reply-address.mjs). */
async function loadReplies() {
  try {
    const replies = await import('./reply-address.mjs');
    return await replies.repliesReady() ? replies : null;
  } catch (error) {
    console.error('Send-email-notification: sending without reply addresses:', error.message);
    return null;
  }
}

/** The line that lets someone change how often they are emailed. Without it the email still goes out. */
async function loadFooter(baseUrl) {
  try {
    const { updatesFooter } = await import('./email-updates.mjs');
    return (user, why) => updatesFooter(baseUrl, user.id, why ? `You get an email right away when ${why}.` : 'You get an email for each new chat message in your plans.');
  } catch (error) {
    console.error('Send-email-notification: sending without the settings link:', error.message);
    return () => ({ html: '', text: '', headers: {} });
  }
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Method Not Allowed' };
  }

  try {
    const { guestCanSeeMessage, readGuestIds, readSharedIds } = await loadPlanGuests(event);
    const { recordId, reply } = JSON.parse(event.body);
    if (!/^rec\w+$/.test(recordId)) return { statusCode: 400, body: JSON.stringify({ error: 'Message Record ID is required.' }) };

    const message = await findMessage(recordId);
    if (!message) throw new Error('Failed to fetch message from Airtable.');
    if (!isNewMessage(message)) return { statusCode: 200, body: JSON.stringify({ message: 'Only new messages are sent.' }) };
    const Content = message.fields.Content || '';
    const { SenderName, SenderID } = message.fields;
    const sessionId = message.fields.SessionID[0];

    // A reply is for the people in that chat; anything else is for everyone on the plan.
    const isReply = reply === true && Boolean(message.fields.ParentMessageID);
    const { aimedAt, readSettings } = await import('./notification-settings.mjs');
    const { tellNow } = await import('../../../utils/notificationRules.mjs');
    const type = isReply ? 'reply' : Content.startsWith('[IDEA]') ? 'idea' : 'message';
    const cleanContent = messageText(Content);

    // Fetch the session to find the collaborators and the session name
    const sessionUrl = `https://api.airtable.com/v0/${BASE_ID}/Sessions/${sessionId}`;
    const sessionResponse = await fetch(sessionUrl, { headers: { 'Authorization': `Bearer ${AIRTABLE_PAT}` } });
    if (!sessionResponse.ok) throw new Error('Failed to fetch session from Airtable.');
    const session = await sessionResponse.json();
    const sessionName = session.fields.Name || 'your event plan';

    // Resolve store name for dynamic sender
    const storeId = session.fields.Stores && session.fields.Stores[0];
    const { name: storeName, defaultChatEmail } = await fetchStoreEmailSettings(storeId);
    const emailFrom = buildFrom(storeName);

    const collaboratorIds = session.fields.Collaborators;
    const hasCollaborators = Array.isArray(collaboratorIds) && collaboratorIds.length > 0;
    if (!hasCollaborators && !defaultChatEmail) {
      return { statusCode: 200, body: JSON.stringify({ message: 'No collaborators to notify.' }) };
    }

    // Fetch user records to get their notification preferences and email addresses
    let users = [];
    if (hasCollaborators) {
      const formula = `OR(${collaboratorIds.map(id => `RECORD_ID()='${id}'`).join(',')})`;
      const usersUrl = `https://api.airtable.com/v0/${BASE_ID}/Users?filterByFormula=${encodeURIComponent(formula)}`;
      const usersResponse = await fetch(usersUrl, { headers: { 'Authorization': `Bearer ${AIRTABLE_PAT}` } });
      if (!usersResponse.ok) throw new Error('Failed to fetch users from Airtable.');
      users = (await usersResponse.json()).records || [];
    }

    // Filter for users who want real-time notifications and didn't trigger the event
    // Users with 'Digest' preference will receive notifications via the daily digest function instead
    const template = NOTIFICATION_TEMPLATES[type];
    const baseUrl = SITE_URL || URL;
    const viewPlanUrl = `${baseUrl}/?session=${sessionId}&chat=all&chatThread=${recordId}`; // opening it there is reading it

    // Guests hear only about conversations they can see.
    const guests = new Set(users.length ? await readGuestIds(sessionId) : []);
    const guestsMayRead = !guests.size || await guestCanSeeMessage(message, {
      shared: await readSharedIds(sessionId), selfId: null, find: findMessage
    });
    const listeners = users.filter(user => (guestsMayRead || !guests.has(user.id)) && user.id !== SenderID);
    const texted = listeners.length ? await loadTexted(listeners.map(user => user.id)) : new Set();
    const settings = await readSettings({ planId: sessionId, storeId, userIds: listeners.map(user => user.id) });
    const aimed = aimedAt(message, users, settings.urgent);
    const isUrgent = settings.urgent.has(message.id);
    const { root, writers } = message.fields.ParentMessageID && listeners.length ? await (await import('./chat-writers.mjs')).chatWriters(message, sessionId, readPath) : { root: message, writers: new Set() };
    const choices = new Map(listeners.map(user => [user.id, settings.choice(user, { threadId: root.id, texts: texted.has(user.id) })]));
    // In the app it is new for all of them, however they hear about it; whoever answered here has read the chat.
    const signalled = signalNews({ listeners, aimed, isUrgent, message, root, planName: sessionName, sender: users.some(user => user.id === SenderID) && !settings.via[message.id] ? SenderID : null });
    const hears = (user, about) => tellNow(choices.get(user.id), { direct: aimed.has(user.id), ...about });
    const recipients = listeners.filter(user => user.fields.Email && choices.get(user.id).by !== 'text' && hears(user, { isReply, isWriter: writers.has(user.id) }));
    // The store's default chat email is its default collaborator: it hears about
    // plan activity only when no collaborator would get a real-time email or text, and
    // never about the activity of whoever owns that address.
    let sender = users.find(user => user.id === SenderID);
    if (isReply && !sender && defaultChatEmail && /^rec\w+$/.test(SenderID)) { // whoever answers for the store may not be on the plan
      const response = await fetch(`https://api.airtable.com/v0/${BASE_ID}/Users/${SenderID}`, { headers: { Authorization: `Bearer ${AIRTABLE_PAT}` } });
      sender = response.ok ? await response.json() : null;
    }
    const senderEmail = String(sender?.fields?.Email || '').trim().toLowerCase();
    // It also hears the replies in a chat it answered by email as the store's team.
    const team = `store-team-${storeId}`;
    const storeListens = !listeners.some(user => (user.fields.Email || texted.has(user.id)) && hears(user)) || (isReply && writers.has(team));
    if (storeListens && defaultChatEmail && SenderID !== team && ![senderEmail, ...recipients.map(user => String(user.fields.Email).trim().toLowerCase())].includes(defaultChatEmail.toLowerCase())) {
      recipients.push({ id: null, isStoreDefault: true, fields: { Name: storeName ? `${storeName} team` : 'there', Email: defaultChatEmail } });
    }
    // Fetch once per email batch, even if the sender never opened item/task panels.
    // A reply comes without it: the chat is already under way.
    const planSnapshot = recipients.length && !isReply ? await loadPlanSnapshot(session) : null;
    const snapshots = planSnapshot && { member: buildSnapshotEmailParts(planSnapshot),
      guest: guests.size ? buildSnapshotEmailParts(planSnapshot, { guest: true }) : null };
    const replies = recipients.length ? await loadReplies() : null;
    const footerFor = await loadFooter(baseUrl);
    const notificationsToSend = recipients.map(user => {
      const snapshot = !snapshots ? { html: '', text: '' } : guests.has(user.id) ? snapshots.guest : snapshots.member;
      // Why this one came at once, for people who get the rest in a digest too.
      const why = !aimed.has(user.id) ? null : isUrgent ? 'a message is marked urgent' : 'someone mentions you';
      const footer = footerFor(user, why && choices.get(user.id)?.when !== 'all' ? why : null);
      const subject = template.subject({ sessionName });
      const replyTo = replies?.replyAddress(user.isStoreDefault ? 's' : 'm', { ...(user.id && { userId: user.id }), id: recordId });
      const templateData = {
        recipientName: user.fields.Name || 'there', senderName: SenderName, sessionName,
        content: cleanContent, viewPlanUrl
      };
      const safeData = Object.fromEntries(Object.entries(templateData).map(([key, value]) => [key, escapeHtml(value).replace(/\n/g, '<br>')]));
      return sgMail.send({
        to: user.fields.Email, from: emailFrom,
        subject: why && isUrgent ? `Urgent: ${subject}` : why ? `${SenderName || 'Someone'} mentioned you in "${sessionName}"` : subject,
        ...(replyTo ? { replyTo: { email: replyTo, name: 'Reply in the chat' } } : {}),
        html: (replyTo ? `<p style="color: #888; font-size: 12px;">${replies.REPLY_MARKER}</p>` : '') + template.html(safeData) + snapshot.html + footer.html,
        headers: footer.headers,
        text: `${replyTo ? `${replies.REPLY_MARKER}\n\n` : ''}Hi ${templateData.recipientName},\n${SenderName || 'Someone'} shared an update in ${sessionName}:\n${cleanContent}\n\n${snapshot.text}\n\nView plan: ${viewPlanUrl}${footer.text}`,
        ...(snapshot.attachments ? { attachments: snapshot.attachments } : {})
      });
    });

    await Promise.all([signalled, ...notificationsToSend]);

    const usedStoreDefault = recipients.some(user => user.isStoreDefault);
    console.log(`[send-email-notification] Sent ${notificationsToSend.length} ${type} notifications for session ${sessionId}${usedStoreDefault ? ' (store default chat email)' : ''}`);

    return {
      statusCode: 200,
      body: JSON.stringify({ message: `Sent ${notificationsToSend.length} email notifications.` }),
    };
  } catch (error) {
    console.error('Send-email-notification error:', error);
    return {
      statusCode: 500,
      body: JSON.stringify({ error: error.message }),
    };
  }
};
