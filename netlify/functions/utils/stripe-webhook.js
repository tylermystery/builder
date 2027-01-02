const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const fetch = require('node-fetch');
const { recordFailure, recordPlanPayment, recordRefund } = require('./card-payment-ledger');
const { recordPromotionRedemption } = require('./promotions-redeem');
const {
  recordCrowdfundContribution,
  markCrowdfundContributionFailed,
  markCrowdfundContributionRefunded,
} = require('./crowdfund-contributions');
const { describePayment, sendPaymentReceipt } = require('./payment-receipts');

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
    if (await handleDeliveryEvent(type, data.object)) return Response.json({ received: true });
    if (await handleTicketEvent(type, data.object)) return Response.json({ received: true });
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

const TICKET_EVENTS = ['payment_intent.succeeded', 'payment_intent.processing', 'payment_intent.payment_failed', 'charge.refunded'];

/** Event tickets keep their own orders (event-ticket-orders.mjs). Resolves to false for any other payment. */
async function handleTicketEvent(type, object) {
  if (!TICKET_EVENTS.includes(type)) return false;
  // Stripe copies a payment's metadata to its charge.
  const intentId = type === 'charge.refunded' ? object.payment_intent : object.id;
  if (!object.metadata?.ticketPlanId || !intentId) return false;
  const { createTicketOffice } = await import('./event-ticket-orders.mjs');
  const office = createTicketOffice({ loadPlan: getSessionRecord, loadStore: getStoreRecord });
  await office.fromStripe({ source: 'site', stripe }, intentId);
  return true;
}

/** So do local deliveries (delivery-desk.mjs). */
async function handleDeliveryEvent(type, object) {
  if (!TICKET_EVENTS.includes(type)) return false;
  const intentId = type === 'charge.refunded' ? object.payment_intent : object.id;
  if (!object.metadata?.deliveryOrderId || !intentId) return false;
  const { createDeliveryDesk } = await import('./delivery-desk.mjs');
  await createDeliveryDesk({ live: true }).fromStripe({ source: 'site', stripe }, intentId);
  return true;
}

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

  let paymentEntry = {
    ...describePayment(paymentIntent, status),
    date: paymentIntent.created ? new Date(paymentIntent.created * 1000).toISOString() : new Date().toISOString(),
  };
  paymentEntry = await recordPlanPayment(session.id, paymentEntry);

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

  const { error } = await sendPaymentReceipt({
    stripe, paymentIntentId: paymentIntent.id, status, session, payment: paymentEntry, store, baseUrl,
  });
  // A failed response makes Stripe retry; a receipt already sent is not repeated.
  if (error) throw new Error(`Receipt delivery failed (${error})`);
}

async function handlePaymentIntentFailed(paymentIntent) {
  try {
    await markCrowdfundContributionFailed(paymentIntent.id);
  } catch (fundErr) {
    console.error('[stripe-webhook] Failed to update crowdfund contribution:', fundErr.message);
  }

  const session = await resolveSession(paymentIntent);
  if (!session) return;

  await recordFailure(session.id, paymentIntent.id, describePayment(paymentIntent, 'failed').shares);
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

  // The plan's own id is on the payment; its latest-payment field only finds the last one.
  const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId);
  const session = await resolveSession(paymentIntent);
  if (!session) {
    console.warn(`[stripe-webhook] No session found for refunded charge, pi=${paymentIntentId}`);
    return;
  }

  await recordRefund(session.id, {
    paymentIntentId, amount: charge.amount, refundedCents: charge.amount_refunded,
    shares: describePayment(paymentIntent, 'refunded').shares,
    date: new Date(paymentIntent.created * 1000).toISOString(),
  });
  console.log(`[stripe-webhook] Recorded refund for session ${session.id}, amount=$${(charge.amount_refunded / 100).toFixed(2)}`);
}
