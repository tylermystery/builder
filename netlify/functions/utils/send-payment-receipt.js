// Called by the checkout page once Stripe accepts a payment: records it on the plan
// and emails the receipt. The browser supplies
// only the PaymentIntent id: whether it was paid, how much, by whom and for which
// plan all come from Stripe.
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const fetch = require('node-fetch');
const { recordPlanPayment } = require('./card-payment-ledger');
const { describePayment, sendPaymentReceipt } = require('./payment-receipts');

const respond = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

async function airtableRecord(table, id) {
  const { AIRTABLE_PAT, BASE_ID } = process.env;
  const response = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${table}/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${AIRTABLE_PAT}` }, timeout: 8000,
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Could not load ${table} record: ${response.status}`);
  return response.json();
}

exports.handleSendPaymentReceipt = async request => {
  if (request.method !== 'POST') return respond(405, { error: 'Method not allowed.' });
  const { paymentIntentId } = await request.json().catch(() => null) || {};
  if (typeof paymentIntentId !== 'string' || !/^pi_[A-Za-z0-9]{8,100}$/.test(paymentIntentId)) {
    return respond(400, { error: 'A valid payment is required.' });
  }
  try {
    const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId, { expand: ['latest_charge', 'payment_method'] });
    const { status } = paymentIntent;
    if (status !== 'succeeded' && status !== 'processing') return respond(409, { error: 'This payment is not complete.' });

    const sessionId = paymentIntent.metadata?.sessionId;
    const session = sessionId ? await airtableRecord('Sessions', sessionId) : null;
    if (!session) return respond(404, { error: 'No plan is linked to this payment.' });
    const storeId = session.fields.Stores?.[0];
    const store = storeId ? await airtableRecord('Stores', storeId) : null;

    let payment = { ...describePayment(paymentIntent, status), date: new Date(paymentIntent.created * 1000).toISOString() };
    let recorded = true;
    try {
      payment = await recordPlanPayment(session.id, payment);
    } catch (error) {
      recorded = false; // the page saves it instead
      console.error('[send-payment-receipt] Could not record the payment:', error.message);
    }

    const { customerEmailed, storeEmailed } = await sendPaymentReceipt({
      stripe, paymentIntentId, status, session, store, payment,
      baseUrl: process.env.SITE_URL || process.env.URL || 'https://whatthefun.wtf',
    });
    return respond(200, { recorded, customerEmailed, storeEmailed });
  } catch (error) {
    console.error('[send-payment-receipt] Could not send receipts:', error.message);
    return respond(502, { error: 'Could not send the receipt.' });
  }
};
