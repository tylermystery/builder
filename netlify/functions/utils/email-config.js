const fetch = require('node-fetch');

const SENDER_EMAIL = 'info@tylersmysterytours.com';
const SENDER_NAME = 'WhatTheFun';

const DEFAULT_FROM = { name: SENDER_NAME, email: SENDER_EMAIL };
const AUTH_FROM = {
  name: process.env.AUTH_EMAIL_FROM_NAME || SENDER_NAME,
  email: process.env.AUTH_EMAIL_FROM || process.env.SENDGRID_FROM_EMAIL || 'info@whatthefun.wtf'
};

function buildFrom(storeName, email) {
  const name = storeName ? `${storeName} on WhatTheFun` : SENDER_NAME;
  return { name, email: email || SENDER_EMAIL };
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// The store's default chat email: its default collaborator for plan
// notifications, set on the store dashboard (Store Details json →
// notifications.defaultChatEmail). Returns '' when unset or invalid.
function readDefaultChatEmail(fields = {}) {
  let details = fields['Store Details json'];
  if (typeof details === 'string') {
    try { details = JSON.parse(details); } catch { details = null; }
  }
  const email = details && typeof details === 'object' ? details.notifications?.defaultChatEmail : '';
  const value = typeof email === 'string' ? email.trim() : '';
  return EMAIL_PATTERN.test(value) ? value : '';
}

// Store name and default chat email in one lookup. Never throws.
async function fetchStoreEmailSettings(storeId) {
  if (!storeId) return { name: null, defaultChatEmail: '' };
  try {
    const { AIRTABLE_PAT, BASE_ID } = process.env;
    const url = `https://api.airtable.com/v0/${BASE_ID}/Stores/${storeId}`;
    const res = await fetch(url, {
      headers: { 'Authorization': `Bearer ${AIRTABLE_PAT}` }
    });
    if (!res.ok) return { name: null, defaultChatEmail: '' };
    const store = await res.json();
    return { name: store.fields?.Name || null, defaultChatEmail: readDefaultChatEmail(store.fields || {}) };
  } catch (e) {
    console.warn('[email-config] Failed to fetch store settings:', e.message);
    return { name: null, defaultChatEmail: '' };
  }
}

async function fetchStoreName(storeId) {
  return (await fetchStoreEmailSettings(storeId)).name;
}

module.exports = { SENDER_EMAIL, SENDER_NAME, DEFAULT_FROM, AUTH_FROM, buildFrom, fetchStoreName, fetchStoreEmailSettings, readDefaultChatEmail };
