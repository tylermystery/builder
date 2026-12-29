const fetch = require('node-fetch');
const sgMail = require('@sendgrid/mail');
const jwt = require('jsonwebtoken');
const { randomUUID } = require('node:crypto');
const { paymentTotal } = require('../../../utils/paymentHistory.mjs');
const { getDatabase } = require('@netlify/database');
const { readSyncedPlanBill } = require('./linked-plan-bill.mjs');
const { auditFields, changeManualPayment, fail, manualPayments, PaymentRequestError } = require('./manual-payments');
const { divideReceived } = require('../../../utils/linkedPlanBilling.mjs');
const { applyShares, createDividedPayments, shareNames, sharesOf, toCents } = require('./divided-payments');
const { withPaymentLedgerLock } = require('./payment-ledger-lock');
const { orderNotificationEmail } = require('./email-config');
const { buildGroupConfirmationEmail, buildReceiptEmail, buildMerchantNotificationEmail, loadCheckoutEmailDetails } = require('./checkout-emails');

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

const divided = createDividedPayments({
  lock: withPaymentLedgerLock,
  load: path => airtable(path),
  save: (path, fields) => airtable(path, { method: 'PATCH', body: JSON.stringify({ fields }) }),
});

/** This plan and the linked plans paid with it, when they are for the store recording the payment. */
async function readLinked(session, store, url) {
  if (session.fields.Stores?.[0] !== store.id) return null;
  return (await readSyncedPlanBill(session.id, getDatabase().pool, url))?.rows || null;
}

/** The same for the payments screen, which still works when balances can't be loaded. */
async function linkedForScreen(session, store, url) {
  try {
    const rows = await readLinked(session, store, url);
    return rows ? { linked: rows.map(({ id, name, dueCents }) => ({ id, name, dueCents })) } : {};
  } catch (error) {
    console.error('[record-direct-payment] Linked plans could not be loaded.', { name: error?.name });
    return { linkedFailed: true };
  }
}

/** Divide a payment being recorded or edited, or keep it on this plan. `expected` is what the publisher was shown. */
async function divide({ session, store, url, previous, payment, wanted, expected }) {
  const was = Boolean(previous?.paidTogether);
  if (!was && !wanted) return;
  let rows = [];
  let shares = wanted ? null : [{ planId: session.id, cents: toCents(payment.amount) }];
  if (wanted && was && toCents(previous.amount) === toCents(payment.amount)) shares = sharesOf(session.id, previous);
  if (!shares) {
    try {
      rows = await readLinked(session, store, url) || [{ id: session.id, dueCents: 0 }];
    } catch {
      fail(503, 'The linked plans’ balances could not be loaded, so this payment can’t be divided right now. No changes were made.');
    }
    shares = divideReceived(rows, toCents(payment.amount), previous ? sharesOf(session.id, previous) : []);
    if (!shares) fail(409, 'A linked plan has an item without a price, so this payment can’t be divided. Fix the price or move that plan to Ideas. No changes were made.');
  }
  const text = list => JSON.stringify(list.map(({ planId, cents }) => [planId, cents]));
  if (Array.isArray(expected) && text(expected) !== text(shares)) {
    fail(409, 'A balance changed, so this payment would be divided differently now. Reload the payments and check the amounts. No changes were made.');
  }
  applyShares(session.id, payment, shares, shareNames(previous, rows), previous);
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
    const linkedPlans = () => linkedForScreen(session, store, request.url);
    if (action === 'list') return respond(200, { payments: manualPayments(history), newTotal: storedTotal || paymentTotal(history), ...await linkedPlans() });
    if (storedTotal) fail(409, 'This plan has a payment balance but no payment history. No changes were made.');
    if (action === 'record' && sendReceipt && (typeof customerEmail !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail))) {
      fail(400, 'Enter a valid customer email to send a receipt.');
    }

    const settle = paymentId => divided.settle(sessionId, entry => entry.manualPaymentId === paymentId, { storeId: store.id, actorId });
    if (action === 'edit' && body.finish) {
      stage = 'divide-payment';
      await settle(body.paymentId).catch(() => fail(503, 'This payment still isn’t saved on every linked plan. Try again shortly; nothing is added twice.'));
      const latest = JSON.parse((await airtable(sessionPath)).fields.PaymentHistory);
      return respond(200, { newTotal: paymentTotal(latest), payments: manualPayments(latest), ...await linkedPlans() });
    }

    stage = 'validate-payment';
    const { updated, previous, payment: newEntry } = changeManualPayment(history, action, body, actorId, store);
    if (action === 'void') {
      if (newEntry.paidTogether) applyShares(sessionId, newEntry, sharesOf(sessionId, previous), shareNames(previous), previous);
    } else {
      stage = 'divide-payment';
      await divide({ session, store, url: request.url, previous, payment: newEntry, wanted: body.divide ?? Boolean(previous?.paidTogether), expected: body.shares });
    }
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
    if (newEntry.dividing) {
      // The payment itself is saved. A linked plan that can't be is marked, and finished from the payments screen.
      await settle(newEntry.manualPaymentId).then(() => { delete newEntry.dividing; }, () => {});
    }
    const result = { newTotal, payments: manualPayments(updated), ...await linkedPlans() };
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
      ...(newEntry.paidTogether && { shares: newEntry.paidTogether.shares }),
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

      // The customer and the store share one group email (below). Collaborator
      // accounts linked to the session each get their own copy, so their addresses
      // stay private — de-duplicated so nobody is emailed twice.
      const recipients = new Map(); // lower-cased email -> display name
      const grouped = new Set([receiptPayment.customerEmail, orderNotificationEmail(store)].map(email => email.toLowerCase()));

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
              if (email && !grouped.has(email.toLowerCase())) {
                recipients.set(email.toLowerCase(), user.fields.Name || '');
              }
            }
          }
        } catch (lookupErr) {
          console.error('[record-direct-payment] Could not load receipt recipients.');
        }
      }

      for (const [email, name] of recipients) {
        try {
          const receipt = buildReceiptEmail(
            session,
            { ...receiptPayment, customerEmail: email, customerName: name || customerName || null },
            store,
            baseUrl,
            { unpaid: false, amountDue: amount, ...emailDetails }
          );
          await sgMail.send({ to: email, from: receipt.from, replyTo: receipt.replyTo, subject: receipt.subject, html: receipt.html });
        } catch (emailErr) {
          console.error('[record-direct-payment] Could not send a customer receipt.');
        }
      }
    }

    try {
      // Without a requested receipt, only the store is notified.
      const buildMessage = sendReceipt ? buildGroupConfirmationEmail : buildMerchantNotificationEmail;
      await sgMail.send(buildMessage(
        session,
        receiptPayment,
        store,
        baseUrl,
        { unpaid: false, amountDue: amount, ...emailDetails }
      ));
    } catch (emailErr) {
      console.error('[record-direct-payment] Could not send the payment confirmation.');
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
