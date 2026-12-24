const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const fetch = require('node-fetch');
const { paymentTotal, preserveManualPayments } = require('../../../utils/paymentHistory.mjs');
const { withPaymentLedgerLock } = require('./payment-ledger-lock');
const { recordPromotionRedemption } = require('./promotions-redeem');
const {
  recordCrowdfundContribution,
  markCrowdfundContributionFailed,
  markCrowdfundContributionRefunded,
} = require('./crowdfund-contributions');
const { describePayment, sendPaymentReceipts } = require('./payment-receipts');

const { AIRTABLE_PAT, BASE_ID, STRIPE_WEBHOOK_SECRET, SITE_URL, URL } = process.env;

const SESSIONS_TABLE = 'Sessions';
const STORES_TABLE = 'Stores';

async function getSessionRecord(sessionId) {
  const url = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE}/${sessionId}`;
  const res = await fetch(url, { headers: { 'Authorization': `Bearer ${AIRTABLE_PAT}` } });
  if (!res.ok) throw new Error(`Failed to fetch session ${sessionId}: ${res.status}`);
  return res.json();
}

async function findSessionByPaymentIntentId(paymentIntentId) {
  const formula = `({StripePaymentIntentId} = '${paymentIntentId}')`;
  const url = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE}?filterByFormula=${encodeURIComponent(formula)}&maxRecords=1`;
  const res = await fetch(url, { headers: { 'Authorization': `Bearer ${AIRTABLE_PAT}` } });
  if (!res.ok) return null;
  const data = await res.json();
  return data.records && data.records.length > 0 ? data.records[0] : null;
}

async function getStoreRecord(storeId) {
  const url = `https://api.airtable.com/v0/${BASE_ID}/${STORES_TABLE}/${storeId}`;
  const res = await fetch(url, { headers: { 'Authorization': `Bearer ${AIRTABLE_PAT}` } });
  if (!res.ok) return null;
  return res.json();
}

async function updateSessionPayment(sessionId, paymentHistory, extraFields = {}) {
  const url = `https://api.airtable.com/v0/${BASE_ID}/${SESSIONS_TABLE}/${sessionId}`;
  return withPaymentLedgerLock(sessionId, async () => {
    const headers = { Authorization: `Bearer ${AIRTABLE_PAT}`, 'Content-Type': 'application/json' };
    const latestResponse = await fetch(url, { headers, timeout: 8000 });
    if (!latestResponse.ok) throw new Error('Could not reload the payment ledger');
    const latest = await latestResponse.json();
    const latestHistory = JSON.parse(latest.fields.PaymentHistory || '[]');
    const historyArray = preserveManualPayments(paymentHistory, latestHistory);
    const fields = {
      'Amount Received': paymentTotal(historyArray),
      PaymentHistory: JSON.stringify(historyArray, null, 2),
      ...extraFields,
    };
    const response = await fetch(url, { method: 'PATCH', headers, timeout: 8000, body: JSON.stringify({ fields }) });
    if (!response.ok) throw new Error(`Failed to update session ${sessionId}: ${response.status}`);
    return response.json();
  });
}

exports.handleStripeWebhook = async (request) => {
  if (request.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405 });
  }

  if (!STRIPE_WEBHOOK_SECRET) {
    console.error('[stripe-webhook] STRIPE_WEBHOOK_SECRET not configured');
    return new Response('Webhook secret not configured', { status: 500 });
  }

  let stripeEvent;
  try {
    const signature = request.headers.get('stripe-signature');
    const payload = Buffer.from(await request.arrayBuffer());
    stripeEvent = stripe.webhooks.constructEvent(payload, signature, STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error('[stripe-webhook] Signature verification failed.');
    return new Response('Webhook signature verification failed', { status: 400 });
  }

  const { type, data } = stripeEvent;
  console.log(`[stripe-webhook] Received event: ${type}, id: ${stripeEvent.id}`);

  try {
    switch (type) {
      case 'payment_intent.succeeded':
      case 'payment_intent.processing':
        await handlePaymentIntentUpdate(data.object, type === 'payment_intent.processing' ? 'processing' : 'succeeded');
        break;

      case 'payment_intent.payment_failed':
        await handlePaymentIntentFailed(data.object);
        break;

      case 'charge.refunded':
        await handleChargeRefunded(data.object);
        break;

      default:
        console.log(`[stripe-webhook] Unhandled event type: ${type}`);
    }
  } catch (err) {
    const code = err?.name === 'MissingDatabaseConnectionError' ? 'database-not-configured' : typeof err?.code === 'string' && /^[A-Z0-9_]{1,20}$/.test(err.code) ? err.code : 'unknown';
    console.error('[stripe-webhook] Error processing Stripe event.', { code });
    return new Response('Error processing event', { status: 500 });
  }

  return Response.json({ received: true });
};

async function resolveSession(paymentIntent) {
  const sessionId = paymentIntent.metadata?.sessionId;
  if (sessionId) {
    try {
      return await getSessionRecord(sessionId);
    } catch (e) {
      console.warn(`[stripe-webhook] Could not fetch session by metadata sessionId=${sessionId}:`, e.message);
    }
  }

  const fallback = await findSessionByPaymentIntentId(paymentIntent.id);
  if (fallback) return fallback;

  console.warn(`[stripe-webhook] Could not resolve session for paymentIntent ${paymentIntent.id}`);
  return null;
}

async function handlePaymentIntentUpdate(paymentIntent, status) {
  // Track any crowdfund chip-in first: contributors arriving from a shared item
  // link often have no plan session, and the meter must count them regardless.
  // Idempotent per payment intent; a tracking failure never blocks the receipt.
  try {
    const result = await recordCrowdfundContribution(paymentIntent, status);
    if (result.recorded) {
      console.log(`[stripe-webhook] Crowdfund contribution ${result.fundKey}: ${result.amountCents}c (${status})`);
    }
  } catch (fundErr) {
    console.error('[stripe-webhook] Failed to record crowdfund contribution:', fundErr.message);
  }

  const session = await resolveSession(paymentIntent);
  if (!session) {
    console.warn(`[stripe-webhook] No session found for ${paymentIntent.id}, skipping.`);
    return;
  }

  let paymentHistory = [];
  try {
    paymentHistory = JSON.parse(session.fields.PaymentHistory || '[]');
  } catch (e) {
    paymentHistory = [];
  }

  const existingIdx = paymentHistory.findIndex(p => p.paymentIntentId === paymentIntent.id);

  const details = describePayment(paymentIntent, status);
  const paymentEntry = {
    ...details,
    date: new Date().toISOString(),
    note: `${details.method} on ${new Date().toLocaleDateString()}${status === 'processing' ? ' (processing)' : ''}`,
  };

  if (existingIdx >= 0) {
    paymentHistory[existingIdx] = { ...paymentHistory[existingIdx], ...paymentEntry };
  } else {
    paymentHistory.push(paymentEntry);
  }

  await updateSessionPayment(session.id, paymentHistory, {
    'StripePaymentIntentId': paymentIntent.id,
  });

  console.log(`[stripe-webhook] Updated session ${session.id} for intent ${paymentIntent.id}, status=${status}`);

  // Burn a promotion redemption slot, if this payment applied one. Only on a
  // real success (not ACH 'processing'), and idempotently — a webhook retry
  // must not consume a second slot. Never let a promo failure break the webhook.
  if (status === 'succeeded') {
    const promotionId = paymentIntent.metadata?.promotionId;
    if (promotionId) {
      try {
        const result = await recordPromotionRedemption({
          promotionId,
          sessionId: session.id,
          userId: null,
          paymentIntentId: paymentIntent.id,
          amountCents: paymentIntent.amount,
        });
        console.log(`[stripe-webhook] Promotion ${promotionId} redemption:`, JSON.stringify(result));
      } catch (promoErr) {
        console.error('[stripe-webhook] Failed to record promotion redemption:', promoErr.message);
      }
    }
  }

  const baseUrl = SITE_URL || URL || 'https://whatthefun.wtf';
  let store = null;
  // Sessions link to their store via the `Stores` (plural) field. A previous
  // `Store` (singular) lookup always returned undefined, so the store never
  // resolved and the receipt fell back to the default "WhatTheFun" sender.
  const storeId = session.fields.Stores?.[0];
  if (storeId) {
    store = await getStoreRecord(storeId);
  }
  console.log('[stripe-webhook] Store resolved for receipt:', {
    storeId: storeId || null,
    storeFound: !!store,
    storeName: store?.fields?.Name || null,
  });

  const { errors } = await sendPaymentReceipts({
    stripe, paymentIntentId: paymentIntent.id, status, session, payment: paymentEntry, store, baseUrl,
  });
  // A failed response makes Stripe retry; emails already sent are not repeated.
  if (errors.length > 0) throw new Error(`Receipt delivery failed (${errors.join('; ')})`);
}

async function handlePaymentIntentFailed(paymentIntent) {
  try {
    await markCrowdfundContributionFailed(paymentIntent.id);
  } catch (fundErr) {
    console.error('[stripe-webhook] Failed to update crowdfund contribution:', fundErr.message);
  }

  const session = await resolveSession(paymentIntent);
  if (!session) return;

  let paymentHistory = [];
  try {
    paymentHistory = JSON.parse(session.fields.PaymentHistory || '[]');
  } catch (e) {
    paymentHistory = [];
  }

  const existingIdx = paymentHistory.findIndex(p => p.paymentIntentId === paymentIntent.id);
  const failEntry = {
    paymentIntentId: paymentIntent.id,
    amount: 0,
    date: new Date().toISOString(),
    note: `Payment failed on ${new Date().toLocaleDateString()}`,
    method: paymentIntent.payment_method_types?.[0] || 'unknown',
    status: 'failed',
  };

  if (existingIdx >= 0) {
    paymentHistory[existingIdx] = { ...paymentHistory[existingIdx], ...failEntry };
  } else {
    paymentHistory.push(failEntry);
  }

  await updateSessionPayment(session.id, paymentHistory);
  console.log(`[stripe-webhook] Recorded failed payment for session ${session.id}`);
}

async function handleChargeRefunded(charge) {
  const paymentIntentId = charge.payment_intent;
  if (!paymentIntentId) {
    console.warn('[stripe-webhook] charge.refunded without payment_intent, skipping');
    return;
  }

  // A full refund takes the chip-in back off the crowdfund meter.
  if (charge.refunded || charge.amount_refunded >= charge.amount) {
    try {
      await markCrowdfundContributionRefunded(paymentIntentId);
    } catch (fundErr) {
      console.error('[stripe-webhook] Failed to update crowdfund contribution:', fundErr.message);
    }
  }

  const session = await findSessionByPaymentIntentId(paymentIntentId);
  if (!session) {
    console.warn(`[stripe-webhook] No session found for refunded charge, pi=${paymentIntentId}`);
    return;
  }

  let paymentHistory = [];
  try {
    paymentHistory = JSON.parse(session.fields.PaymentHistory || '[]');
  } catch (e) {
    paymentHistory = [];
  }

  const existingIdx = paymentHistory.findIndex(p => p.paymentIntentId === paymentIntentId);
  const refundedAmount = charge.amount_refunded / 100;

  if (existingIdx >= 0) {
    paymentHistory[existingIdx].status = 'refunded';
    paymentHistory[existingIdx].refundedAmount = refundedAmount;
    paymentHistory[existingIdx].note += ` | Refunded $${refundedAmount.toFixed(2)} on ${new Date().toLocaleDateString()}`;
  } else {
    paymentHistory.push({
      paymentIntentId,
      amount: 0,
      refundedAmount,
      date: new Date().toISOString(),
      note: `Refund of $${refundedAmount.toFixed(2)} on ${new Date().toLocaleDateString()}`,
      method: 'refund',
      status: 'refunded',
    });
  }

  await updateSessionPayment(session.id, paymentHistory);
  console.log(`[stripe-webhook] Recorded refund for session ${session.id}, amount=$${refundedAmount.toFixed(2)}`);
}
