// FILE: netlify/functions/send-rsvp-confirmation.js
// Emails someone who answered a published event's RSVP, with calendar links that work
// without signing in. The email itself is in utils/rsvp-email.js.

const fetch = require('node-fetch');
const jwt = require('jsonwebtoken');
const { sendRsvpEmail } = require('./utils/rsvp-email');

const { AIRTABLE_PAT, BASE_ID, SITE_URL, URL } = process.env;

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Method Not Allowed' };
  }

  try {
    const { eventRecordId, userId, rsvpType, storeId } = JSON.parse(event.body);

    if (!eventRecordId || !userId || !rsvpType) {
      return { statusCode: 400, body: JSON.stringify({ error: 'eventRecordId, userId, and rsvpType are required.' }) };
    }

    // The email goes to the person who answered, so only they can ask for it.
    let signedInId = null;
    try {
      const authorization = event.headers?.authorization || event.headers?.Authorization || '';
      signedInId = jwt.verify(authorization.replace(/^Bearer /, ''), process.env.JWT_SECRET, { algorithms: ['HS256'] }).userId;
    } catch { /* not signed in */ }
    if (!signedInId || signedInId !== userId) return { statusCode: 401, body: JSON.stringify({ error: 'Sign in to get a confirmation email.' }) };

    // Only send confirmation for Yes or Maybe
    if (rsvpType !== 'yes' && rsvpType !== 'maybe') {
      return { statusCode: 200, body: JSON.stringify({ message: 'No confirmation sent for "No" RSVPs.' }) };
    }

    // Fetch the user's email and name
    const userUrl = `https://api.airtable.com/v0/${BASE_ID}/Users/${userId}`;
    const userResponse = await fetch(userUrl, {
      headers: { 'Authorization': `Bearer ${AIRTABLE_PAT}` }
    });
    if (!userResponse.ok) throw new Error('Failed to fetch user.');
    const user = await userResponse.json();
    const userEmail = user.fields.Email;
    const userName = user.fields.Name || 'there';

    if (!userEmail) {
      return { statusCode: 200, body: JSON.stringify({ success: false, message: 'User has no email on file.' }) };
    }

    // Fetch the event record
    const itemsTableId = 'tblUA4uuS8IYlhKpD';
    const eventUrl = `https://api.airtable.com/v0/${BASE_ID}/${itemsTableId}/${eventRecordId}`;
    const eventResponse = await fetch(eventUrl, {
      headers: { 'Authorization': `Bearer ${AIRTABLE_PAT}` }
    });
    if (!eventResponse.ok) throw new Error('Failed to fetch event record.');
    const eventRecord = await eventResponse.json();

    const eventData = {
      name: eventRecord.fields.Name || 'Event',
      description: eventRecord.fields.Description || '',
      location: eventRecord.fields['Location Details'] || eventRecord.fields.Location || '',
      date: eventRecord.fields.Date,
      time: eventRecord.fields.Start_time || eventRecord.fields.Time || '',
      duration: parseFloat(eventRecord.fields.Duration || eventRecord.fields['Duration (hours)']) || 2
    };

    const baseUrl = SITE_URL || URL;
    // Shareable link back to the published event's detail modal, shown over the
    // catalog. Included in the calendar entries so invitees can open the event
    // and RSVP from their calendar. Built as a pretty /item/<slug> URL (the
    // public detail-modal view); the plan's "present" view is reserved for
    // collaborators, so it is no longer linked here. The event's store rides
    // along as ?shopId so the correct catalog loads for a fresh visitor.
    const eventSlug = eventData.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .substring(0, 60);
    const eventStoreId = Array.isArray(eventRecord.fields.Stores) && eventRecord.fields.Stores.length
      ? eventRecord.fields.Stores[0]
      : null;
    eventData.wtfLink = `${baseUrl}/item/${eventSlug ? `${eventSlug}-` : ''}${eventRecordId}${eventStoreId ? `?shopId=${eventStoreId}` : ''}`;
    await sendRsvpEmail({ to: userEmail, storeId: eventStoreId || storeId, eventData, rsvpType, userName });
    console.log(`[send-rsvp-confirmation] Sent confirmation for event ${eventRecordId} (${rsvpType})`);

    return { statusCode: 200, body: JSON.stringify({ success: true, message: 'RSVP confirmation sent.' }) };

  } catch (error) {
    console.error('[send-rsvp-confirmation] Error:', error);
    return {
      statusCode: 500,
      body: JSON.stringify({ error: error.message })
    };
  }
};
