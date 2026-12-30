// FILE: netlify/functions/send-rsvp-confirmation.js
// Emails someone who answered a published event's RSVP, with calendar links that work
// without signing in. The email itself is in utils/rsvp-email.js.

const fetch = require('node-fetch');
const jwt = require('jsonwebtoken');
const { richTextToPlain } = require('./utils/plain-text');
const { sendRsvpEmail } = require('./utils/rsvp-email');
const { rsvpEventLink } = require('./utils/rsvp-event-link');

const { AIRTABLE_PAT, BASE_ID, SITE_URL, URL } = process.env;

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Method Not Allowed' };
  }

  try {
    const { eventRecordId, userId, rsvpType, storeId, planId } = JSON.parse(event.body);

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
      description: richTextToPlain(eventRecord.fields.Description),
      location: eventRecord.fields['Location Details'] || eventRecord.fields.Location || '',
      date: eventRecord.fields.Date,
      time: eventRecord.fields.Start_time || eventRecord.fields.Time || '',
      duration: parseFloat(eventRecord.fields.Duration || eventRecord.fields['Duration (hours)']) || 2
    };

    const baseUrl = SITE_URL || URL;
    const eventStoreId = Array.isArray(eventRecord.fields.Stores) && eventRecord.fields.Stores.length
      ? eventRecord.fields.Stores[0]
      : null;
    // The link in the email and its calendar entries.
    eventData.wtfLink = await rsvpEventLink({ event: eventRecord, planId, baseUrl, loadPlan: async id => {
      const response = await fetch(`https://api.airtable.com/v0/${BASE_ID}/Sessions/${id}`, { headers: { 'Authorization': `Bearer ${AIRTABLE_PAT}` } });
      return response.ok ? response.json() : null;
    } });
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
