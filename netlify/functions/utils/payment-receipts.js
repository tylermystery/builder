// The receipt for a completed online payment: one group email to the purchaser and
// the store. Both the checkout page (send-payment-receipt) and the Stripe webhook
// call this, so it is marked as sent on the PaymentIntent itself, under a lock, and
// goes out only once.
const sgMail = require('@sendgrid/mail');
const { withPaymentLedgerLock } = require('./payment-ledger-lock');
const { buildGroupConfirmationEmail, loadCheckoutEmailDetails } = require('./checkout-emails');
const { sharesFromMetadata } = require('../../../utils/linkedPlanBilling.mjs');
const { validEmail } = require('./email-config');

const { SENDGRID_API_KEY } = process.env;
if (SENDGRID_API_KEY) sgMail.setApiKey(SENDGRID_API_KEY);

const expanded = value => (value && typeof value === 'object' ? value : null);

/** The payment details receipts and the payment ledger record for a PaymentIntent. */
function describePayment(paymentIntent, status) {
  const charge = expanded(paymentIntent.latest_charge);
  const method = expanded(paymentIntent.payment_method);
  const metadata = paymentIntent.metadata || {};
  const type = method?.type || charge?.payment_method_details?.type || paymentIntent.payment_method_types?.[0] || 'card';
  const dollars = key => {
    const cents = parseInt(metadata[key] || '0', 10);
    return cents > 0 ? cents / 100 : null;
  };
  const baseAmount = dollars('baseAmountInCents');
  // What counts towards the plan: the charge without its fee, tip or chip-in.
  const planCents = parseInt(metadata.planAmountInCents ?? '', 10);
  const planAmount = Number.isFinite(planCents) ? planCents / 100 : baseAmount ?? paymentIntent.amount / 100;
  const shares = sharesFromMetadata(metadata, Math.round(planAmount * 100));
  return {
    ...(shares && { shares }), // what each plan gets, when it was for several
    paymentIntentId: paymentIntent.id,
    amount: paymentIntent.amount / 100,
    planAmount,
    baseAmount,
    tip: dollars('tipInCents'),
    processingFee: dollars('processingFeeInCents'),
    method: type === 'us_bank_account' ? 'ACH Bank Transfer' : type === 'cashapp' ? 'Cash App' : 'Card',
    status,
    customerEmail: metadata.customerEmail || paymentIntent.receipt_email || charge?.billing_details?.email || method?.billing_details?.email || null,
    customerName: metadata.customerName || charge?.billing_details?.name || method?.billing_details?.name || null,
  };
}

/**
 * Sends the receipt unless it already went out for this payment status.
 * @returns {Promise<{customerEmailed: boolean, storeEmailed: boolean, error?: string}>}
 */
async function sendPaymentReceipt({ stripe, paymentIntentId, status, session, payment, store, baseUrl }) {
  const emailDetails = await loadCheckoutEmailDetails(session);
  const key = status === 'processing' ? 'processingReceiptSentAt' : 'receiptSentAt';

  return withPaymentLedgerLock(`receipt:${paymentIntentId}`, async () => {
    const { metadata = {} } = await stripe.paymentIntents.retrieve(paymentIntentId);
    if (!metadata[key]) {
      try {
        await sgMail.send(buildGroupConfirmationEmail(session, payment, store, baseUrl, emailDetails));
      } catch (error) {
        const detail = error.response?.body ? JSON.stringify(error.response.body) : error.message;
        console.error(`[payment-receipts] Receipt failed for ${paymentIntentId}:`, detail);
        return { customerEmailed: false, storeEmailed: false, error: error.message };
      }
      try {
        await stripe.paymentIntents.update(paymentIntentId, { metadata: { [key]: new Date().toISOString() } });
      } catch (error) {
        console.error(`[payment-receipts] Could not mark the receipt as sent for ${paymentIntentId}:`, error.message);
      }
    }
    return { customerEmailed: !!validEmail(payment.customerEmail), storeEmailed: true };
  });
}

module.exports = { describePayment, sendPaymentReceipt };
