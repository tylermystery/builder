// Emails for a completed online payment: a receipt to the purchaser and a
// notification to the store. Both the checkout page (send-payment-receipt) and
// the Stripe webhook call this, so each email is marked as sent on the
// PaymentIntent itself, under a lock, and goes out only once.
const sgMail = require('@sendgrid/mail');
const { withPaymentLedgerLock } = require('./payment-ledger-lock');
const { buildReceiptEmail, buildMerchantNotificationEmail, loadCheckoutEmailDetails } = require('./checkout-emails');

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
  return {
    paymentIntentId: paymentIntent.id,
    amount: paymentIntent.amount / 100,
    baseAmount: dollars('baseAmountInCents'),
    processingFee: dollars('processingFeeInCents'),
    method: type === 'us_bank_account' ? 'ACH Bank Transfer' : type === 'cashapp' ? 'Cash App' : 'Card',
    status,
    customerEmail: metadata.customerEmail || paymentIntent.receipt_email || charge?.billing_details?.email || method?.billing_details?.email || null,
    customerName: metadata.customerName || charge?.billing_details?.name || method?.billing_details?.name || null,
  };
}

/**
 * Sends whichever of the two emails has not gone out yet for this payment status.
 * @returns {Promise<{customerEmailed: boolean, storeEmailed: boolean, errors: string[]}>}
 */
async function sendPaymentReceipts({ stripe, paymentIntentId, status, session, payment, store, baseUrl }) {
  const emailDetails = await loadCheckoutEmailDetails(session);
  const suffix = status === 'processing' ? 'ProcessingReceiptSentAt' : 'ReceiptSentAt';

  return withPaymentLedgerLock(`receipt:${paymentIntentId}`, async () => {
    const { metadata = {} } = await stripe.paymentIntents.retrieve(paymentIntentId);
    const errors = [];

    const sendOnce = async (who, message) => {
      const key = `${who}${suffix}`;
      if (metadata[key]) return true;
      try {
        await sgMail.send(message());
      } catch (error) {
        const detail = error.response?.body ? JSON.stringify(error.response.body) : error.message;
        console.error(`[payment-receipts] ${who} email failed for ${paymentIntentId}:`, detail);
        errors.push(`${who} receipt: ${error.message}`);
        return false;
      }
      try {
        await stripe.paymentIntents.update(paymentIntentId, { metadata: { [key]: new Date().toISOString() } });
      } catch (error) {
        console.error(`[payment-receipts] Could not mark the ${who} email as sent for ${paymentIntentId}:`, error.message);
      }
      return true;
    };

    const customerEmailed = payment.customerEmail
      ? await sendOnce('customer', () => ({ to: payment.customerEmail, ...buildReceiptEmail(session, payment, store, baseUrl, emailDetails) }))
      : false;
    const storeEmailed = await sendOnce('merchant', () => buildMerchantNotificationEmail(session, payment, store, baseUrl, emailDetails));
    return { customerEmailed, storeEmailed, errors };
  });
}

module.exports = { describePayment, sendPaymentReceipts };
