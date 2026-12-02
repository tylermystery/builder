const fetch = require('node-fetch');
const sgMail = require('@sendgrid/mail');
const jwt = require('jsonwebtoken');
const { randomUUID } = require('node:crypto');
const { paymentTotal } = require('../../../utils/paymentHistory.mjs');
const { auditFields, changeManualPayment, fail, manualPayments, PaymentRequestError } = require('./manual-payments');
const { withPaymentLedgerLock } = require('./payment-ledger-lock');
const { SENDER_EMAIL, SENDER_NAME, buildFrom } = require('./email-config');
const { buildReceiptEmail, buildMerchantNotificationEmail, loadCheckoutEmailDetails } = require('./checkout-emails');

const { AIRTABLE_PAT, BASE_ID, SENDGRID_API_KEY, SITE_URL, URL: NETLIFY_URL } = process.env;
if (SENDGRID_API_KEY) sgMail.setApiKey(SENDGRID_API_KEY);

const isRecordId = value => typeof value === 'string' && /^rec[A-Za-z0-9]{10,20}$/.test(value);
const respond = (status, data) => Response.json(data, {
  status,
  headers: { 'Cache-Control': 'no-store' },
});

function getActor(request) {
  const authorization = request.headers.get('authorization') || '';
  if (authorization.startsWith('Bearer ') && process.env.JWT_SECRET) {
    try {
      const actor = jwt.verify(authorization.slice(7), process.env.JWT_SECRET, { algorithms: ['HS256'] });
      if (isRecordId(actor?.userId)) return actor.userId;
    } catch {}
  }
  fail(401, 'Sign in as a store publisher to manage manual payments.');
}

async function airtable(path, options = {}) {
  const response = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${path}`, {
    ...options,
    timeout: 8000,
    headers: { Authorization: `Bearer ${AIRTABLE_PAT}`, 'Content-Type': 'application/json' },
  });
  if (!response.ok) {
    if (response.status === 404 && !options.method) return null;
    fail(502, 'Could not access the payment records. Try again shortly.');
  }
  return options.method === 'PATCH' ? null : response.json();
}

const canPublish = (store, actorId) => Array.isArray(store?.fields?.PublishPermission) &&
  store.fields.PublishPermission.includes(actorId);

async function resolveStore(storeIds, requestedStoreId, actorId) {
  const candidates = requestedStoreId ? storeIds.filter(id => id === requestedStoreId) : storeIds;
  for (const storeId of candidates) {
    const store = await airtable(`Stores/${storeId}`);
    if (canPublish(store, actorId)) return store;
  }
  fail(403, 'Only publishers for a store linked to this plan can manage manual payments.');
}

async function recentSessions(storeId, actorId) {
  await resolveStore([storeId], storeId, actorId);
  const query = new URLSearchParams({ pageSize: '100', maxRecords: '100' });
  for (const field of ['Stores', 'Name', 'Amount Received']) query.append('fields[]', field);
  const page = await airtable(`Sessions?${query}`);
  return (page?.records || []).filter(record => record.fields.Stores?.includes(storeId)).map(record => ({
    id: record.id, name: record.fields.Name || 'Untitled', amountReceived: record.fields['Amount Received'] || 0,
  }));
}

exports.handleDirectPayment = async (request, requestId) => {
  const actions = { GET: 'list', POST: 'record', PATCH: 'edit', DELETE: 'void' };
  const action = Object.hasOwn(actions, request.method) ? actions[request.method] : null;
  if (!action) return respond(405, { error: 'Method not allowed.' });

  let stage = 'authorize';
  try {
    const actorId = getActor(request);
    stage = 'parse-request';
    let body;
    try {
      body = action === 'list' ? Object.fromEntries(new URL(request.url).searchParams) : await request.json();
    } catch {
      fail(400, 'Invalid payment request.');
    }
    if (!body || typeof body !== 'object') fail(400, 'Invalid payment request.');
    const { sessionId, storeId, sendReceipt, customerName, customerEmail } = body;
    if (storeId !== undefined && !isRecordId(storeId)) fail(400, 'Invalid store ID.');
    if (action === 'list' && !sessionId && storeId) {
      stage = 'list-store-plans';
      return respond(200, { sessions: await recentSessions(storeId, actorId) });
    }
    if (!isRecordId(sessionId)) fail(400, 'Enter a valid session ID.');

    const sessionPath = `Sessions/${sessionId}`;
    stage = 'load-plan';
    const session = await airtable(sessionPath);
    if (!session) fail(404, 'Plan not found.');
    const storeIds = Array.isArray(session.fields.Stores) ? session.fields.Stores.filter(isRecordId) : [];
    stage = 'check-store-access';
    const store = await resolveStore(storeIds, storeId, actorId);

    stage = 'read-history';
    const rawHistory = session.fields.PaymentHistory;
    let history;
    try {
      history = JSON.parse(rawHistory?.trim() || '[]');
      if (!Array.isArray(history) || history.some(payment => !payment || typeof payment !== 'object')) throw new Error();
    } catch {
      fail(409, 'This plan has unreadable payment history. No changes were made.');
    }
    const storedTotal = !history.length ? Number(session.fields['Amount Received']) || 0 : 0;
    if (action === 'list') return respond(200, { payments: manualPayments(history), newTotal: storedTotal || paymentTotal(history) });
    if (storedTotal) fail(409, 'This plan has a payment balance but no payment history. No changes were made.');
    if (action === 'record' && sendReceipt && (typeof customerEmail !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail))) {
      fail(400, 'Enter a valid customer email to send a receipt.');
    }

    stage = 'validate-payment';
    const { updated, previous, payment: newEntry } = changeManualPayment(history, action, body, actorId, store);
    const newTotal = paymentTotal(updated);
    const auditId = randomUUID();
    stage = 'lock-ledger';
    await withPaymentLedgerLock(sessionId, async client => {
      stage = 'check-ledger';
      const latest = await airtable(sessionPath);
      if ((latest?.fields?.PaymentHistory || '') !== (rawHistory || '') ||
          (latest?.fields?.['Amount Received'] || 0) !== (session.fields['Amount Received'] || 0)) {
        fail(409, 'Payment history just changed. Reload the payment list and try again.');
      }
      if (!latest?.fields?.Stores?.includes(store.id)) fail(403, 'This store is no longer linked to the plan.');
      stage = 'insert-audit';
      await client.query(`INSERT INTO manual_payment_audit
        (id, session_id, payment_id, store_id, actor_id, action, previous_payment, next_payment)
        VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)`, [auditId, sessionId, newEntry.manualPaymentId, store.id, actorId, action,
        previous ? JSON.stringify(auditFields(previous)) : null, JSON.stringify(auditFields(newEntry))]);
      stage = 'save-ledger';
      await airtable(sessionPath, {
        method: 'PATCH', body: JSON.stringify({ fields: { 'Amount Received': newTotal, PaymentHistory: JSON.stringify(updated, null, 2) } }),
      });
      stage = 'commit-audit';
    });
    stage = 'complete-payment';
    const result = { newTotal, payments: manualPayments(updated) };
    if (action !== 'record') return respond(200, result);

    const baseUrl = SITE_URL || NETLIFY_URL || 'https://whatthefun.wtf';
    const amount = newEntry.amount;
    const receiptPayment = {
      amount,
      method: newEntry.method,
      status: 'succeeded',
      date: newEntry.date,
      paymentDate: newEntry.paymentDate,
      customerEmail: typeof customerEmail === 'string' ? customerEmail : null,
      customerName: typeof customerName === 'string' ? customerName : null,
    };
    let emailDetails = {};
    try {
      emailDetails = await loadCheckoutEmailDetails(session);
    } catch (emailErr) {
      console.error('[record-direct-payment] Could not load receipt details.');
    }

    if (sendReceipt) {
      // The full payment record drives the shared receipt template (the same one
      // online card payments use), so a manually-recorded payment produces an
      // identical, branded receipt.

      // Collect every address that should receive the receipt: the customer's
      // email entered at the dashboard (if any), plus any collaborator accounts
      // already linked to the session — de-duplicated so nobody is emailed twice.
      const recipients = new Map(); // lower-cased email -> display name
      if (receiptPayment.customerEmail) recipients.set(receiptPayment.customerEmail.toLowerCase(), receiptPayment.customerName || '');

      const collaboratorIds = session.fields.Collaborators || [];
      if (collaboratorIds.length > 0) {
        try {
          const formula = `OR(${collaboratorIds.map(id => `RECORD_ID()='${id}'`).join(',')})`;
          const usersUrl = `https://api.airtable.com/v0/${BASE_ID}/Users?filterByFormula=${encodeURIComponent(formula)}`;
          const usersRes = await fetch(usersUrl, { headers: { 'Authorization': `Bearer ${AIRTABLE_PAT}` } });
          if (usersRes.ok) {
            const { records: users } = await usersRes.json();
            for (const user of users) {
              const email = user.fields.Email;
              if (email && !recipients.has(email.toLowerCase())) {
                recipients.set(email.toLowerCase(), user.fields.Name || '');
              }
            }
          }
        } catch (lookupErr) {
          console.error('[record-direct-payment] Could not load receipt recipients.');
        }
      }

      if (recipients.size === 0) {
        console.warn('[record-direct-payment] Receipt requested but no recipient email available.');
      }

      const emailFrom = buildFrom(store.fields.Name || SENDER_NAME, store.fields.ContactEmail || SENDER_EMAIL);
      for (const [email, name] of recipients) {
        try {
          const receipt = buildReceiptEmail(
            session,
            { ...receiptPayment, customerEmail: email, customerName: name || customerName || null },
            store,
            baseUrl,
            { unpaid: false, amountDue: amount, ...emailDetails }
          );
          await sgMail.send({ to: email, from: receipt.from || emailFrom, subject: receipt.subject, html: receipt.html });
        } catch (emailErr) {
          console.error('[record-direct-payment] Could not send a customer receipt.');
        }
      }
    }

    const merchantEmail = store.fields.ContactEmail || SENDER_EMAIL;
    if (merchantEmail) {
      try {
        const notification = buildMerchantNotificationEmail(
          session,
          receiptPayment,
          store,
          baseUrl,
          { unpaid: false, amountDue: amount, ...emailDetails }
        );
        await sgMail.send({
          to: merchantEmail,
          from: notification.from,
          subject: notification.subject,
          html: notification.html,
        });
      } catch (emailErr) {
        console.error('[record-direct-payment] Could not send the merchant receipt.');
      }
    }

    return respond(200, result);
  } catch (error) {
    if (error instanceof PaymentRequestError) {
      console.warn('[record-direct-payment] Request rejected.', { requestId, action, stage, status: error.status });
      return respond(error.status, { error: error.message });
    }
    const missingDatabase = error?.name === 'MissingDatabaseConnectionError';
    const code = missingDatabase ? 'database-not-configured' : typeof error?.code === 'string' && /^[A-Z0-9_]{1,20}$/.test(error.code) ? error.code : 'unknown';
    console.error('[record-direct-payment] Payment request failed.', { requestId, action, stage, code });
    if (['lock-ledger', 'insert-audit'].includes(stage)) {
      return respond(503, { error: 'The payment audit service is temporarily unavailable. No changes were made.' });
    }
    return respond(500, { error: 'Could not finish the payment request. Check the payment history before retrying.' });
  }
};
