// Sends the checkout confirmation, one group email to the purchaser and the store,
// WITHOUT requiring a payment. Used by:
//   1. the "Save plan for later" button in the checkout modal (unpaid:true), and
//   2. the free ($0) registration checkout completion.
// This is the no-payment equivalent of the email send-payment-receipt sends after
// a real charge. It is heavily logged so the email path can be diagnosed from the
// function logs.

const fetch = require('node-fetch');
const sgMail = require('@sendgrid/mail');
const crypto = require('crypto');
const { buildGroupConfirmationEmail, buildGuestSignInEmail, loadCheckoutEmailDetails } = require('./checkout-emails');
const { orderNotificationEmail, validEmail } = require('./email-config');

const { loadPlanSnapshot, buildSnapshotEmailParts } = require('./plan-snapshot-email');
const { loadPlanGuests } = require('./plan-guests-loader');

const { AIRTABLE_PAT, BASE_ID, SENDGRID_API_KEY, SITE_URL, URL } = process.env;
sgMail.setApiKey(SENDGRID_API_KEY);

const SESSIONS_TABLE = 'Sessions';
const STORES_TABLE = 'Stores';

// Mint a magic-link sign-in token bound to the browser tab's channel id, for the
// sign-in email a guest gets alongside the confirmation. Reuses the same
// "Magic Links" record / auth-confirm / Pusher flow as the standalone sign-in
// email — clicking the link signs in the tab that started checkout. Returns the
// auth-confirm URL, or null on any failure (sign-in is a bonus, never required).
async function createSignInLink(email, channelId, baseUrl) {
  if (!email || !channelId) return null;
  try {
    const token = crypto.randomBytes(16).toString('hex');
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();
    const res = await fetch(`https://api.airtable.com/v0/${BASE_ID}/Magic%20Links`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${AIRTABLE_PAT}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ records: [{ fields: { Token: token, Email: email, ExpiresAt: expiresAt, ChannelID: channelId } }] }),
    });
    if (!res.ok) {
      console.error('[send-checkout-confirmation] Could not create sign-in token:', await res.text());
      return null;
    }
    return `${baseUrl}/.netlify/functions/auth-confirm?token=${token}`;
  } catch (e) {
    console.error('[send-checkout-confirmation] Sign-in link creation failed:', e.message);
    return null;
  }
}

async function getSessionRecord(sessionId) {
  const url = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE}/${sessionId}`;
  const res = await fetch(url, { headers: { 'Authorization': `Bearer ${AIRTABLE_PAT}` } });
  if (!res.ok) throw new Error(`Failed to fetch session ${sessionId}: ${res.status}`);
  return res.json();
}

async function getStoreRecord(storeId) {
  const url = `https://api.airtable.com/v0/${BASE_ID}/${STORES_TABLE}/${storeId}`;
  const res = await fetch(url, { headers: { 'Authorization': `Bearer ${AIRTABLE_PAT}` } });
  if (!res.ok) return null;
  return res.json();
}

async function isPlanGuest(event, session) {
  const { default: { getActor } } = await import('./plan-email-invites.mjs');
  const { readPlanRole } = await loadPlanGuests(event);
  const actor = getActor({ headers: new Headers(event.headers || {}) });
  return await readPlanRole(actor, session) === 'guest';
}

exports.handler = async (event) => {
  console.log('[send-checkout-confirmation] Invoked.', {
    method: event.httpMethod,
    hasSendgridKey: !!SENDGRID_API_KEY,
    hasAirtablePat: !!AIRTABLE_PAT,
  });

  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Method Not Allowed' };
  }

  // Surface a clear, actionable error if email isn't configured at all.
  if (!SENDGRID_API_KEY) {
    console.error('[send-checkout-confirmation] SENDGRID_API_KEY is not set — cannot send any email.');
    return { statusCode: 500, body: JSON.stringify({ error: 'Email is not configured (SENDGRID_API_KEY missing).' }) };
  }

  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch (e) {
    console.error('[send-checkout-confirmation] Invalid JSON body:', e.message);
    return { statusCode: 400, body: JSON.stringify({ error: 'Invalid JSON body.' }) };
  }

  const { sessionId, customerEmail, customerName, amountDue = 0, unpaid = true, signInChannelId = null } = body;
  console.log('[send-checkout-confirmation] Payload:', { sessionId, amountDue, unpaid, hasSignInChannel: !!signInChannelId });

  if (!/^rec\w+$/.test(sessionId) || !validEmail(customerEmail)) {
    console.warn('[send-checkout-confirmation] Missing or invalid sessionId or customerEmail — aborting.');
    return { statusCode: 400, body: JSON.stringify({ error: 'A plan and a valid email address are required.' }) };
  }

  try {
    const session = await getSessionRecord(sessionId);
    // The Sessions table links to its store via the `Stores` (plural) field —
    // matching how send-email-notification / send-chat-to-admin resolve it. A
    // previous `Store` (singular) lookup always returned undefined, so the
    // store never resolved and every email fell back to the default
    // "WhatTheFun" sender name / contact email.
    const storeId = session.fields.Stores?.[0];
    const store = storeId ? await getStoreRecord(storeId) : null;
    // The store's order notification email, or the platform's when none is set.
    const merchantEmail = orderNotificationEmail(store);
    console.log('[send-checkout-confirmation] Resolved:', {
      sessionName: session.fields.Name,
      storeId: storeId || null,
      storeFound: !!store,
      storeName: store?.fields?.Name || null,
      merchantEmail,
    });

    const baseUrl = SITE_URL || URL || 'https://whatthefun.wtf';
    const payment = {
      amount: amountDue,
      method: unpaid ? 'Unpaid — saved plan' : 'Card',
      status: unpaid ? 'unpaid' : 'succeeded',
      customerEmail,
      customerName,
      date: new Date().toISOString(),
    };
    const emailDetails = await loadCheckoutEmailDetails(session);
    // The email goes to whatever address was typed in, so it says no more than this visitor can see.
    const guest = unpaid && await isPlanGuest(event, session);
    const snapshot = unpaid ? buildSnapshotEmailParts(await loadPlanSnapshot(session, emailDetails), { guest }) : null;
    if (snapshot) emailDetails.snapshotHtml = snapshot.html;

    // One group email to the purchaser and the store.
    const message = buildGroupConfirmationEmail(session, payment, store, baseUrl, { unpaid, amountDue, ...emailDetails });
    if (snapshot) {
      message.text = `Your plan is saved. No payment has been taken. Amount due: $${Number(amountDue).toFixed(2)}.\n\n${snapshot.text}\n\nOpen plan: ${baseUrl}/?session=${session.id}`;
      if (snapshot.attachments) message.attachments = snapshot.attachments;
    }
    let sent = false;
    try {
      await sgMail.send(message);
      sent = true;
      console.log('[send-checkout-confirmation] Confirmation sent.');
    } catch (emailErr) {
      const detail = emailErr.response?.body ? JSON.stringify(emailErr.response.body) : emailErr.message;
      console.error('[send-checkout-confirmation] Confirmation FAILED:', detail);
    }

    // A guest's sign-in link must never reach the store, so it is its own email.
    // A bonus: failing here does not affect the confirmation.
    const signInUrl = signInChannelId ? await createSignInLink(customerEmail, signInChannelId, baseUrl) : null;
    if (signInUrl) {
      try {
        await sgMail.send(buildGuestSignInEmail(customerEmail, store, signInUrl));
      } catch (emailErr) {
        console.error('[send-checkout-confirmation] Sign-in email FAILED:', emailErr.message);
      }
    }

    const customerEmailed = sent && !!validEmail(customerEmail);
    return {
      statusCode: 200,
      body: JSON.stringify({ ok: customerEmailed, customerEmailed, storeEmailed: sent }),
    };
  } catch (error) {
    console.error('[send-checkout-confirmation] Error:', error.message);
    return { statusCode: 500, body: JSON.stringify({ error: error.message }) };
  }
};
