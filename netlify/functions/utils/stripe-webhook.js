const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const fetch = require('node-fetch');
const { paymentTotal, preserveManualPayments } = require('../../../utils/paymentHistory.mjs');
const { withPaymentLedgerLock } = require('./payment-ledger-lock');
const sgMail = require('@sendgrid/mail');
const { SENDER_EMAIL, SENDER_NAME, buildFrom } = require('./email-config');
const { recordPromotionRedemption } = require('./promotions-redeem');
const {
  recordCrowdfundContribution,
  markCrowdfundContributionFailed,
  markCrowdfundContributionRefunded,
} = require('./crowdfund-contributions');
const checkoutEmails = require('./checkout-emails');

const { AIRTABLE_PAT, BASE_ID, SENDGRID_API_KEY, STRIPE_WEBHOOK_SECRET, SITE_URL, URL } = process.env;
sgMail.setApiKey(SENDGRID_API_KEY);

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

function buildReceiptEmail(session, payment, store, baseUrl) {
  const sessionName = session.fields.Name || 'Your Booking';
  const storeName = store?.fields?.Name || SENDER_NAME;
  const contactEmail = store?.fields?.ContactEmail || SENDER_EMAIL;
  const senderName = store?.fields?.SenderName || storeName;
  const planUrl = `${baseUrl}/?session=${session.id}`;

  const amountStr = `$${(payment.amount || 0).toFixed(2)}`;
  const dateStr = new Date(payment.date).toLocaleDateString('en-US', {
    year: 'numeric', month: 'long', day: 'numeric',
  });

  const isProcessing = payment.status === 'processing';
  const processingNote = isProcessing
    ? `<div style="padding: 12px 16px; background: #fff3cd; border-left: 4px solid #ffc107; border-radius: 4px; margin: 16px 0; font-size: 14px; color: #856404;">Your bank transfer is processing — funds typically clear in 3–5 business days. We'll update your booking when it's confirmed.</div>`
    : '';

  const feeStr = payment.processingFee ? `$${payment.processingFee.toFixed(2)}` : null;
  const baseAmountStr = payment.baseAmount ? `$${payment.baseAmount.toFixed(2)}` : null;

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 0;">
      <div style="background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); padding: 28px 32px; border-radius: 12px 12px 0 0; text-align: center;">
        <div style="font-size: 12px; text-transform: uppercase; letter-spacing: 2px; color: rgba(255,255,255,0.8); margin-bottom: 10px;">Payment Receipt</div>
        <div style="font-size: 28px; font-weight: 800; color: white; line-height: 1.2;">${storeName}</div>
      </div>
      <div style="padding: 28px 32px; background: white; border: 1px solid #eee; border-top: none;">
        <p style="color: #555; font-size: 16px; line-height: 1.6; margin: 0 0 20px;">Thank you for your payment to <strong>${storeName}</strong>!</p>

        <div style="background: #f8f9fb; border-radius: 10px; padding: 20px; margin-bottom: 20px;">
          <div style="font-size: 14px; color: #888; margin-bottom: 4px;">Booking</div>
          <div style="font-size: 16px; font-weight: 600; color: #333; margin-bottom: 16px;">${sessionName}</div>

          <div style="font-size: 14px; color: #888; margin-bottom: 4px;">Date</div>
          <div style="font-size: 15px; color: #333; margin-bottom: 16px;">${dateStr}</div>

          <div style="font-size: 14px; color: #888; margin-bottom: 4px;">Method</div>
          <div style="font-size: 15px; color: #333; margin-bottom: 16px;">${payment.method || 'Card'}</div>

          ${baseAmountStr && feeStr ? `
          <div style="display: flex; justify-content: space-between; padding: 8px 0; border-top: 1px solid #eee; font-size: 14px; color: #555;">
            <span>Subtotal</span><span>${baseAmountStr}</span>
          </div>
          <div style="display: flex; justify-content: space-between; padding: 8px 0; font-size: 14px; color: #555;">
            <span>Processing fee</span><span>${feeStr}</span>
          </div>
          ` : ''}

          <div style="display: flex; justify-content: space-between; padding: 12px 0; border-top: 2px solid #ddd; margin-top: 4px; font-size: 18px; font-weight: 700; color: #28a745;">
            <span>Amount Paid</span><span>${amountStr}</span>
          </div>
        </div>

        ${processingNote}

        <div style="text-align: center; margin: 24px 0;">
          <a href="${planUrl}" style="display: inline-block; padding: 12px 28px; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: white; text-decoration: none; border-radius: 8px; font-weight: 600; font-size: 15px;">View Your Plan</a>
        </div>

        <p style="color: #888; font-size: 13px; line-height: 1.6; margin: 20px 0 0; text-align: center;">
          Need help with your order? Contact us at
          <a href="mailto:${contactEmail}" style="color: #667eea;">${contactEmail}</a>
        </p>
      </div>
      <div style="padding: 16px 32px; background: #f8f9fb; border: 1px solid #eee; border-top: none; border-radius: 0 0 12px 12px; text-align: center;">
        <span style="font-size: 12px; color: #aaa;">${storeName} · Powered by WhatTheFun</span>
      </div>
    </div>
  `;

  return {
    subject: `${storeName}: Payment Receipt — ${sessionName}`,
    html,
    from: buildFrom(senderName, contactEmail),
  };
}

function buildMerchantNotificationEmail(session, payment, store, baseUrl) {
  const sessionName = session.fields.Name || 'A Booking';
  const storeName = store?.fields?.Name || SENDER_NAME;
  const contactEmail = store?.fields?.ContactEmail || SENDER_EMAIL;
  const amountStr = `$${(payment.amount || 0).toFixed(2)}`;
  const customerEmail = payment.customerEmail || 'Unknown';
  const customerDisplay = payment.customerName ? `${payment.customerName} (${customerEmail})` : customerEmail;
  const dashboardUrl = store?.fields?.OwnerDashboardID
    ? `${baseUrl}/store-dashboard.html?id=${encodeURIComponent(store.fields.OwnerDashboardID)}`
    : baseUrl;

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto;">
      <div style="background: #28a745; padding: 20px 28px; border-radius: 10px 10px 0 0; text-align: center;">
        <div style="font-size: 12px; text-transform: uppercase; letter-spacing: 2px; color: rgba(255,255,255,0.85); margin-bottom: 6px;">New Payment Received</div>
        <div style="font-size: 22px; font-weight: 800; color: white; line-height: 1.2;">${storeName}</div>
      </div>
      <div style="padding: 24px 28px; background: white; border: 1px solid #eee; border-top: none; border-radius: 0 0 10px 10px;">
        <p style="font-size: 16px; color: #333; margin: 0 0 16px;">A payment of <strong>${amountStr}</strong> was received for <strong>${sessionName}</strong>.</p>
        <div style="background: #f8f9fb; padding: 14px; border-radius: 8px; font-size: 14px; color: #555; margin-bottom: 16px;">
          <div><strong>Customer:</strong> ${customerDisplay}</div>
          <div><strong>Method:</strong> ${payment.method || 'Card'}</div>
          <div><strong>Status:</strong> ${payment.status === 'processing' ? 'Processing (ACH)' : 'Succeeded'}</div>
        </div>
        <div style="text-align: center;">
          <a href="${dashboardUrl}" style="display: inline-block; padding: 10px 24px; background: #28a745; color: white; text-decoration: none; border-radius: 6px; font-weight: 600; font-size: 14px;">View Dashboard</a>
        </div>
      </div>
    </div>
  `;

  return {
    subject: `💰 ${storeName} — Payment received: ${amountStr} for ${sessionName}`,
    html,
    to: contactEmail,
    from: buildFrom(storeName, contactEmail),
  };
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

  const baseAmountCents = parseInt(paymentIntent.metadata?.baseAmountInCents || '0', 10);
  const feeCents = parseInt(paymentIntent.metadata?.processingFeeInCents || '0', 10);
  const amount = paymentIntent.amount / 100;

  const methodType = paymentIntent.payment_method_types?.[0] || 'card';
  const methodLabel = methodType === 'us_bank_account' ? 'ACH Bank Transfer'
    : methodType === 'cashapp' ? 'Cash App'
    : 'Card';

  const latestCharge = paymentIntent.latest_charge && typeof paymentIntent.latest_charge === 'object'
    ? paymentIntent.latest_charge
    : null;
  const paymentMethod = paymentIntent.payment_method && typeof paymentIntent.payment_method === 'object'
    ? paymentIntent.payment_method
    : null;
  const customerEmail = paymentIntent.metadata?.customerEmail
    || paymentIntent.receipt_email
    || latestCharge?.billing_details?.email
    || paymentMethod?.billing_details?.email
    || null;
  const customerName = paymentIntent.metadata?.customerName
    || latestCharge?.billing_details?.name
    || paymentMethod?.billing_details?.name
    || null;

  const paymentEntry = {
    paymentIntentId: paymentIntent.id,
    amount,
    baseAmount: baseAmountCents > 0 ? baseAmountCents / 100 : null,
    processingFee: feeCents > 0 ? feeCents / 100 : null,
    date: new Date().toISOString(),
    note: `${methodLabel} on ${new Date().toLocaleDateString()}${status === 'processing' ? ' (processing)' : ''}`,
    method: methodLabel,
    status,
    customerEmail,
    customerName,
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

  if (status === 'succeeded' || status === 'processing') {
    const emailDetails = await checkoutEmails.loadCheckoutEmailDetails(session);
    const storedPaymentIndex = paymentHistory.findIndex(p => p.paymentIntentId === paymentIntent.id);
    const storedPayment = storedPaymentIndex >= 0 ? paymentHistory[storedPaymentIndex] : paymentEntry;
    const customerReceiptStatusKey = status === 'processing' ? 'customerProcessingReceiptSentAt' : 'customerReceiptSentAt';
    const merchantReceiptStatusKey = status === 'processing' ? 'merchantProcessingReceiptSentAt' : 'merchantReceiptSentAt';
    const emailErrors = [];
    let emailStatusChanged = false;

    if (customerEmail && !storedPayment[customerReceiptStatusKey]) {
      try {
        const receipt = checkoutEmails.buildReceiptEmail(session, paymentEntry, store, baseUrl, emailDetails);
        await sgMail.send({
          to: customerEmail,
          from: receipt.from,
          subject: receipt.subject,
          html: receipt.html,
        });
        storedPayment[customerReceiptStatusKey] = new Date().toISOString();
        emailStatusChanged = true;
        console.log(`[stripe-webhook] Sent receipt email to ${customerEmail}`);
      } catch (emailErr) {
        console.error(`[stripe-webhook] Failed to send receipt email:`, emailErr.message);
        emailErrors.push(`customer receipt: ${emailErr.message}`);
      }
    } else if (!customerEmail) {
      console.warn(`[stripe-webhook] No customer receipt address was available for intent ${paymentIntent.id}.`);
    }

    const merchantEmail = store?.fields?.ContactEmail || SENDER_EMAIL;
    if (merchantEmail && !storedPayment[merchantReceiptStatusKey]) {
      try {
        const notification = checkoutEmails.buildMerchantNotificationEmail(session, paymentEntry, store, baseUrl, emailDetails);
        await sgMail.send({
          to: notification.to,
          from: notification.from,
          subject: notification.subject,
          html: notification.html,
        });
        storedPayment[merchantReceiptStatusKey] = new Date().toISOString();
        emailStatusChanged = true;
        console.log(`[stripe-webhook] Sent merchant notification to ${merchantEmail}`);
      } catch (emailErr) {
        console.error(`[stripe-webhook] Failed to send merchant notification:`, emailErr.message);
        emailErrors.push(`merchant receipt: ${emailErr.message}`);
      }
    } else {
      if (!merchantEmail) {
        console.warn(`[stripe-webhook] No merchant receipt address was available for session ${session.id}.`);
      }
    }

    if (emailStatusChanged && storedPaymentIndex >= 0) {
      paymentHistory[storedPaymentIndex] = storedPayment;
      await updateSessionPayment(session.id, paymentHistory, {
        'StripePaymentIntentId': paymentIntent.id,
      });
    }

    if (emailErrors.length > 0) {
      throw new Error(`Receipt delivery failed (${emailErrors.join('; ')})`);
    }
  }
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
