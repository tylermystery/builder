const fetch = require('node-fetch');
const sgMail = require('@sendgrid/mail');
const { buildFrom, fetchStoreEmailSettings } = require('./utils/email-config');
const { loadPlanSnapshot, buildSnapshotEmailParts } = require('./utils/plan-snapshot-email');
const { escapeHtml } = require('./utils/checkout-emails');
const { loadPlanGuests } = require('./utils/plan-guests-loader');

const { AIRTABLE_PAT, BASE_ID, SENDGRID_API_KEY, SITE_URL, URL } = process.env;
sgMail.setApiKey(SENDGRID_API_KEY);

// Notification type templates
const NOTIFICATION_TEMPLATES = {
  plan_updated: {
    subject: data => `Plan updated: "${data.sessionName}"`,
    html: data => `<p>Hi ${data.recipientName},</p><p><strong>${data.senderName}</strong> shared an update to <strong>${data.sessionName}</strong>.</p><p>${data.content}</p><p><a href="${data.viewPlanUrl}">Open the latest plan</a></p>`
  },
  message: {
    subject: (data) => `New Message in your plan: "${data.sessionName}"`,
    html: (data) => `
      <p>Hi ${data.recipientName},</p>
      <p>You have a new message from <strong>${data.senderName}</strong> in your event plan, "${data.sessionName}":</p>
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
  },
  join: {
    subject: (data) => `${data.senderName} joined your plan: "${data.sessionName}"`,
    html: (data) => `
      <p>Hi ${data.recipientName},</p>
      <p><strong>${data.senderName}</strong> just joined your event plan, "${data.sessionName}"! 👋</p>
      <p><a href="${data.viewPlanUrl}">View the plan</a></p>
    `
  },
  rsvp: {
    subject: (data) => `RSVP Update: ${data.senderName} responded to "${data.sessionName}"`,
    html: (data) => `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 0;">
        <div style="background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); padding: 28px 32px; border-radius: 12px 12px 0 0; text-align: center;">
          <div style="font-size: 12px; text-transform: uppercase; letter-spacing: 2px; color: rgba(255,255,255,0.8); margin-bottom: 8px;">RSVP Update</div>
          <div style="font-size: 20px; font-weight: 700; color: white;">${data.sessionName}</div>
        </div>
        <div style="padding: 28px 32px; background: white; border: 1px solid #eee; border-top: none; border-radius: 0 0 12px 12px;">
          <p style="color: #555; font-size: 16px; line-height: 1.6; margin: 0 0 16px;">Hi ${data.recipientName},</p>
          <div style="padding: 16px; background: #f8f9fb; border-radius: 10px; border-left: 4px solid ${data.rsvpType === 'Yes' ? '#28a745' : data.rsvpType === 'Maybe' ? '#ffc107' : '#dc3545'}; margin-bottom: 20px;">
            <strong style="color: #333;">${data.senderName}</strong>
            <span style="color: #555;"> responded </span>
            <strong style="color: ${data.rsvpType === 'Yes' ? '#28a745' : data.rsvpType === 'Maybe' ? '#b8860b' : '#dc3545'};">"${data.rsvpType}"</strong>
            <span style="color: #555;"> to your event.</span>
          </div>
          <div style="text-align: center; margin-top: 24px;">
            <a href="${data.viewPlanUrl}" style="display: inline-block; padding: 12px 28px; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: white; text-decoration: none; border-radius: 8px; font-weight: 600; font-size: 15px;">View RSVPs</a>
          </div>
        </div>
      </div>
    `
  },
  task: {
    subject: (data) => `Task Update in "${data.sessionName}"`,
    html: (data) => `
      <p>Hi ${data.recipientName},</p>
      <p><strong>${data.senderName}</strong> ${data.taskAction || 'updated a task'} in "${data.sessionName}":</p>
      <p style="padding: 12px; border-left: 4px solid #17a2b8; background: #f0f8ff;"><em>${data.content}</em></p>
      <p><a href="${data.viewPlanUrl}">View the plan</a></p>
    `
  }
};

async function findMessage(id) {
  const response = await fetch(`https://api.airtable.com/v0/${BASE_ID}/Messages/${id}`, { headers: { Authorization: `Bearer ${AIRTABLE_PAT}` } });
  return response.ok ? response.json() : null;
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Method Not Allowed' };
  }

  try {
    const { guestCanSeeMessage, readGuestIds, readSharedIds } = await loadPlanGuests(event);
    const body = JSON.parse(event.body);
    const { recordId, notificationType, sessionId: directSessionId, senderName: directSenderName, senderId: directSenderId, content: directContent, rsvpType, taskAction } = body;

    // Support both the old recordId-based flow and a new direct notification flow
    let Content, SenderName, SenderID, sessionId, sessionName, message = null;

    if (recordId) {
      // Legacy flow: fetch message from Airtable
      const messageUrl = `https://api.airtable.com/v0/${BASE_ID}/Messages/${recordId}`;
      const messageResponse = await fetch(messageUrl, { headers: { 'Authorization': `Bearer ${AIRTABLE_PAT}` } });
      if (!messageResponse.ok) throw new Error('Failed to fetch message from Airtable.');
      message = await messageResponse.json();
      Content = message.fields.Content || '';
      SenderName = message.fields.SenderName;
      SenderID = message.fields.SenderID;
      sessionId = message.fields.SessionID[0];
    } else if (directSessionId) {
      // Direct flow: data provided in request body
      Content = directContent || '';
      SenderName = directSenderName || 'Someone';
      SenderID = directSenderId;
      sessionId = directSessionId;
    } else {
      return { statusCode: 400, body: JSON.stringify({ error: 'Either recordId or sessionId is required.' }) };
    }

    // Determine notification type (default to 'message' for backward compat)
    const type = notificationType || (Content.startsWith('[IDEA]') ? 'idea' : 'message');
    const cleanContent = Content.replace(/^\[IDEA\]\s*/, '');

    // Fetch the session to find the collaborators and the session name
    const sessionUrl = `https://api.airtable.com/v0/${BASE_ID}/Sessions/${sessionId}`;
    const sessionResponse = await fetch(sessionUrl, { headers: { 'Authorization': `Bearer ${AIRTABLE_PAT}` } });
    if (!sessionResponse.ok) throw new Error('Failed to fetch session from Airtable.');
    const session = await sessionResponse.json();
    sessionName = session.fields.Name || 'your event plan';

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
    const template = NOTIFICATION_TEMPLATES[type] || NOTIFICATION_TEMPLATES.message;
    const baseUrl = SITE_URL || URL;
    const viewPlanUrl = `${baseUrl}/?session=${sessionId}`;

    // Guests hear only about conversations they can see.
    const guests = new Set(users.length ? await readGuestIds(sessionId) : []);
    const guestsMayRead = !guests.size || (message ? await guestCanSeeMessage(message, {
      shared: await readSharedIds(sessionId), selfId: null, find: findMessage
    }) : type === 'plan_updated');
    const recipients = users.filter(user =>
      (guestsMayRead || !guests.has(user.id)) && user.fields.NotificationFrequency === 'Real-Time' && user.fields.Email && user.id !== SenderID
    );
    // The store's default chat email is its default collaborator: it hears about
    // plan activity only when no collaborator would get a real-time email, and
    // never about the activity of whoever owns that address.
    const senderEmail = String(users.find(user => user.id === SenderID)?.fields?.Email || '').trim().toLowerCase();
    if (!recipients.length && defaultChatEmail && defaultChatEmail.toLowerCase() !== senderEmail) {
      recipients.push({ id: null, isStoreDefault: true, fields: { Name: storeName ? `${storeName} team` : 'there', Email: defaultChatEmail } });
    }
    // Fetch once per email batch, even if the sender never opened item/task panels.
    const planSnapshot = recipients.length ? await loadPlanSnapshot(session) : null;
    const snapshots = planSnapshot && { member: buildSnapshotEmailParts(planSnapshot),
      guest: guests.size ? buildSnapshotEmailParts(planSnapshot, { guest: true }) : null };
    const notificationsToSend = recipients.map(user => {
      const snapshot = guests.has(user.id) ? snapshots.guest : snapshots.member;
      const templateData = {
        recipientName: user.fields.Name || 'there', senderName: SenderName, sessionName,
        content: cleanContent, viewPlanUrl, rsvpType: rsvpType || 'Yes', taskAction: taskAction || 'updated a task'
      };
      const safeData = Object.fromEntries(Object.entries(templateData).map(([key, value]) => [key, escapeHtml(value)]));
      return sgMail.send({
        to: user.fields.Email, from: emailFrom,
        subject: template.subject(templateData),
        html: template.html(safeData) + snapshot.html,
        text: `Hi ${templateData.recipientName},\n${SenderName || 'Someone'} shared an update in ${sessionName}:\n${cleanContent}\n\n${snapshot.text}\n\nView plan: ${viewPlanUrl}`,
        ...(snapshot.attachments ? { attachments: snapshot.attachments } : {})
      });
    });

    await Promise.all(notificationsToSend);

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
