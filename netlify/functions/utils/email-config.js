// Uses only built-in features: a package required here is left out of the modern functions
// that import this file, and they then fail to start.
const { brandSender } = require('./brands');

// The platform's address: sends the app's email, and receives order and chat
// email for stores that haven't set their own. Mail to it is forwarded by
// forward-email.js.
const SENDER_EMAIL = 'info@whatthefun.wtf';
const SENDER_NAME = 'WhatTheFun';

const DEFAULT_FROM = { name: SENDER_NAME, email: SENDER_EMAIL };
const AUTH_FROM = {
  name: process.env.AUTH_EMAIL_FROM_NAME || SENDER_NAME,
  email: process.env.AUTH_EMAIL_FROM || process.env.SENDGRID_FROM_EMAIL || 'info@whatthefun.wtf'
};

// Mail always goes out from the platform's verified address, under the store's
// name. SendGrid rejects unverified senders, so a store's own address belongs in
// replyTo, never here. The exception is a brand whose own domain is verified
// (utils/brands.js): its mail comes from that domain.
function buildFrom(storeName) {
  const own = brandSender(storeName);
  if (own) return own;
  const name = storeName ? `${storeName} on WhatTheFun` : SENDER_NAME;
  return { name, email: SENDER_EMAIL };
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validEmail(value) {
  const email = typeof value === 'string' ? value.trim() : '';
  return EMAIL_PATTERN.test(email) ? email : '';
}

// Where a store's order emails go: its "Order notification email" (Airtable
// ContactEmail), or the platform's address when that is unset or invalid.
function orderNotificationEmail(store) {
  return validEmail(store?.fields?.ContactEmail) || SENDER_EMAIL;
}

// The store's default chat email: its default collaborator for plan
// notifications, set on the store dashboard (Store Details json →
// notifications.defaultChatEmail). Returns '' when unset or invalid.
function readDefaultChatEmail(fields = {}) {
  let details = fields['Store Details json'];
  if (typeof details === 'string') {
    try { details = JSON.parse(details); } catch { details = null; }
  }
  const email = details && typeof details === 'object' ? details.notifications?.defaultChatEmail : '';
  return validEmail(email);
}

// Store name, contact email and default chat email in one lookup. Never throws.
async function fetchStoreEmailSettings(storeId) {
  if (!storeId) return { name: null, contactEmail: '', defaultChatEmail: '' };
  try {
    const { AIRTABLE_PAT, BASE_ID } = process.env;
    const url = `https://api.airtable.com/v0/${BASE_ID}/Stores/${storeId}`;
    const res = await fetch(url, {
      headers: { 'Authorization': `Bearer ${AIRTABLE_PAT}` }
    });
    if (!res.ok) return { name: null, contactEmail: '', defaultChatEmail: '' };
    const store = await res.json();
    return { name: store.fields?.Name || null, contactEmail: validEmail(store.fields?.ContactEmail), defaultChatEmail: readDefaultChatEmail(store.fields || {}) };
  } catch (e) {
    console.warn('[email-config] Failed to fetch store settings:', e.message);
    return { name: null, contactEmail: '', defaultChatEmail: '' };
  }
}

async function fetchStoreName(storeId) {
  return (await fetchStoreEmailSettings(storeId)).name;
}

module.exports = { SENDER_EMAIL, SENDER_NAME, DEFAULT_FROM, AUTH_FROM, buildFrom, validEmail, orderNotificationEmail, fetchStoreName, fetchStoreEmailSettings, readDefaultChatEmail };
