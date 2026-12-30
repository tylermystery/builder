const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const jwt = require('jsonwebtoken');

// Verify the short-lived discount token issued by /api/promotions/quote. The
// discount the customer is charged is therefore the one the promotions engine
// computed server-side, never a number the browser supplied. An absent or
// invalid token simply means "no discount" — checkout proceeds at full price
// rather than failing, so a promo hiccup never blocks a sale.
function verifyDiscountToken(token, sessionId) {
  if (!token || !process.env.JWT_SECRET) return { discountInCents: 0, promotionId: null };
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    if (!decoded || decoded.kind !== 'promo-discount') return { discountInCents: 0, promotionId: null };
    // If the token was bound to a session, it must match this request's session.
    if (decoded.sessionId && sessionId && decoded.sessionId !== sessionId) {
      return { discountInCents: 0, promotionId: null };
    }
    const cents = Math.max(0, Math.round(Number(decoded.discountCents) || 0));
    return { discountInCents: cents, promotionId: decoded.promotionId != null ? String(decoded.promotionId) : null };
  } catch (e) {
    console.warn('[create-payment-intent] discount token rejected:', e.message);
    return { discountInCents: 0, promotionId: null };
  }
}

// Define a simplified fee structure for demonstration (adjust these rates)
// Standard Card: 2.9% + $0.30
// ACH Direct Debit: 0.8% (capped at $5.00)
// Wallet (Apple/Google Pay): Typically same as card (2.9% + $0.30)
function calculateProcessingFee(baseAmountInCents, paymentMethodType) {
  // Defensive: validate inputs
  if (typeof baseAmountInCents !== 'number' || isNaN(baseAmountInCents) || baseAmountInCents < 0) {
    console.warn(`[FeeCalc] Invalid baseAmountInCents: ${baseAmountInCents}, using 0`);
    baseAmountInCents = 0;
  }

  console.log(`[FeeCalc] Starting calculation for type: ${paymentMethodType}, amount: ${baseAmountInCents} cents.`);

  const baseAmount = baseAmountInCents / 100;
  let fee = 0;

  switch (paymentMethodType) {
    // ACH Direct Debit: 0.8%, capped at $5.00
    case 'ach_debit':
    case 'us_bank_account':
      fee = baseAmount * 0.008;
      // Apply max cap of $5.00.
      fee = Math.min(fee, 5.00);
      break;

    // Standard card/wallet fee: 2.9% + $0.30
    case 'cashapp':
    case 'card':
    case 'google_pay':
    case 'apple_pay':
    default:
      const fixedFee = 0.30;
      const percentageRate = 0.029; // 2.9%
      fee = baseAmount * percentageRate + fixedFee;
      break;
  }

  const feeInCents = Math.round(fee * 100);
  console.log(`[FeeCalc] Final fee calculated: ${feeInCents} cents (Rate: ${baseAmount > 0 ? (fee*100/baseAmount).toFixed(2) : 0}%)`);
  return feeInCents;
}

// Blank keys remove a split between linked plans that an updated payment no longer has.
// The same keys as sharesToMetadata in utils/linkedPlanBilling.mjs.
const NO_SPLIT = Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`planShares${index}`, '']));

exports.handler = async (event) => createIntent(event);
exports.createIntent = createIntent;
exports.calculateProcessingFee = calculateProcessingFee;

/**
 * `split(planAmountInCents, discountInCents)` is given by linked-checkout for a payment that
 * covers several plans. It returns the split as metadata and what the open plan's own part is.
 * It is never taken from the request.
 */
async function createIntent(event, { split } = {}) {
  // Validate environment variables
  if (!process.env.STRIPE_SECRET_KEY) {
    console.error('[create-payment-intent] Stripe secret key is not configured.');
    return {
      statusCode: 500,
      body: JSON.stringify({ error: 'Payment provider is not configured correctly.' }),
    };
  }

  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: JSON.stringify({ error: 'Method Not Allowed' }) };
  }

  let baseAmountInCents, paymentMethodType, existingPaymentIntentId;
  try {
    // Defensive: validate request body exists
    if (!event.body) {
      return { statusCode: 400, body: JSON.stringify({ error: 'Missing request body.' }) };
    }

    const body = JSON.parse(event.body);
    baseAmountInCents = body.amount; // This is the subtotal + tip (excluding fee AND before any promotion discount)
    // Client must send the selected payment type for accurate fee calculation
    paymentMethodType = body.paymentMethodType || 'card';
    var sessionId = body.sessionId || null;
    var customerEmail = body.customerEmail || null;
    var customerName = body.customerName || null;
    existingPaymentIntentId = body.paymentIntentId || null;
    var discountToken = body.discountToken || null;
    var tipAmount = Number(body.tip) || 0; // cents, already part of amount
    var chipInTotal = Number(body.chipInTotal) || 0; // cents, already part of amount
    var chipIn = body.chipIn && typeof body.chipIn === 'object' ? body.chipIn : null;
  } catch (error) {
    console.error('[create-payment-intent] Error parsing request body:', error);
    return { statusCode: 400, body: JSON.stringify({ error: 'Invalid request body.' }) };
  }

  console.log(`[create-payment-intent] Received request. Base amount: ${baseAmountInCents} cents, Payment Type: ${paymentMethodType}, Update: ${existingPaymentIntentId || 'new'}`);

  // Validate amount
  if (typeof baseAmountInCents !== 'number' || isNaN(baseAmountInCents)) {
    return {
      statusCode: 400,
      body: JSON.stringify({ error: `Invalid amount specified: ${baseAmountInCents}` }),
    };
  }

  // Stripe minimum is 50 cents
  if (baseAmountInCents < 50) {
    return {
      statusCode: 400,
      body: JSON.stringify({ error: `Amount must be at least 50 cents. Received: ${baseAmountInCents}` }),
    };
  }

  // Cap maximum amount to prevent extreme values (e.g., $1,000,000 = 100000000 cents)
  const MAX_AMOUNT_CENTS = 100000000;
  if (baseAmountInCents > MAX_AMOUNT_CENTS) {
    return {
      statusCode: 400,
      body: JSON.stringify({ error: `Amount exceeds maximum allowed.` }),
    };
  }

  try {
    // Apply any server-authorised promotion discount. Clamp so the discounted
    // base never drops below Stripe's 50-cent floor.
    const promo = verifyDiscountToken(discountToken, sessionId);
    let discountInCents = promo.discountInCents;
    if (discountInCents > 0) {
      discountInCents = Math.min(discountInCents, Math.max(0, baseAmountInCents - 50));
    }
    const effectiveBaseInCents = baseAmountInCents - discountInCents;
    if (discountInCents > 0) {
      console.log(`[create-payment-intent] Applying promotion ${promo.promotionId}: -${discountInCents}c (base ${baseAmountInCents}c -> ${effectiveBaseInCents}c)`);
    }

    // Calculate the fee and the new total amount (including fee)
    const processingFeeInCents = calculateProcessingFee(effectiveBaseInCents, paymentMethodType);
    const finalAmountInCents = effectiveBaseInCents + processingFeeInCents;

    const promoMetadata = {
      baseAmountInCents: String(effectiveBaseInCents),
      processingFeeInCents: String(processingFeeInCents),
      promotionId: discountInCents > 0 && promo.promotionId ? String(promo.promotionId) : '',
      discountInCents: String(discountInCents),
    };

    // Only what isn't a tip or chip-in counts towards the plan's balance.
    const tipInCents = Math.min(Math.max(0, Math.round(tipAmount)), effectiveBaseInCents);
    const givenInCents = Math.min(Math.max(0, Math.round(chipInTotal), Math.round(Number(chipIn?.amountCents) || 0)), effectiveBaseInCents - tipInCents);
    promoMetadata.tipInCents = String(tipInCents);
    promoMetadata.planAmountInCents = String(effectiveBaseInCents - tipInCents - givenInCents);

    const planAmountInCents = Number(promoMetadata.planAmountInCents);
    const shared = split ? split(planAmountInCents, discountInCents) : { metadata: existingPaymentIntentId ? NO_SPLIT : {}, ownInCents: planAmountInCents };
    Object.assign(promoMetadata, shared.metadata);

    // Crowdfund chip-in carried on the intent so the Stripe webhook can credit
    // the item's meter. Never more than what is actually being charged. Keys are
    // always written (blank when absent) so an updated intent drops a chip-in the
    // customer removed.
    const chipInMetadata = { chipInFundKey: '', chipInAmountCents: '', chipInItemName: '', chipInStoreId: '' };
    const chipInCents = Math.min(Math.round(Number(chipIn?.amountCents) || 0), effectiveBaseInCents);
    if (chipIn && chipInCents > 0 && /^[A-Za-z0-9._:-]{3,200}$/.test(String(chipIn.fundKey || ''))) {
      chipInMetadata.chipInFundKey = String(chipIn.fundKey);
      chipInMetadata.chipInAmountCents = String(chipInCents);
      chipInMetadata.chipInItemName = String(chipIn.itemName || '').slice(0, 200);
      chipInMetadata.chipInStoreId = String(chipIn.storeId || '').slice(0, 100);
    }

    let paymentIntent;

    if (existingPaymentIntentId) {
      // Update existing PaymentIntent — keeps the same client_secret so the
      // Stripe PaymentElement doesn't need to be rebuilt (preserves user's
      // payment-method selection and avoids the "double-click" bug).
      console.log(`[create-payment-intent] Updating PaymentIntent ${existingPaymentIntentId}: base=${effectiveBaseInCents}c + fee=${processingFeeInCents}c = total=${finalAmountInCents}c, type=${paymentMethodType}`);
      paymentIntent = await stripe.paymentIntents.update(existingPaymentIntentId, {
        amount: finalAmountInCents,
        metadata: {
          sessionId: sessionId || '',
          customerEmail: customerEmail || '',
          customerName: customerName || '',
          ...promoMetadata,
          ...chipInMetadata,
        },
      });
      console.log(`[create-payment-intent] PaymentIntent updated: id=${paymentIntent.id}, status=${paymentIntent.status}, amount=${paymentIntent.amount}c`);
    } else {
      // Create a new PaymentIntent
      console.log(`[create-payment-intent] Creating PaymentIntent: base=${effectiveBaseInCents}c + fee=${processingFeeInCents}c = total=${finalAmountInCents}c, type=${paymentMethodType}`);
      paymentIntent = await stripe.paymentIntents.create({
        amount: finalAmountInCents,
        currency: 'usd',
        automatic_payment_methods: { enabled: true },
        metadata: {
          sessionId: sessionId || '',
          customerEmail: customerEmail || '',
          customerName: customerName || '',
          ...promoMetadata,
          ...chipInMetadata,
        },
      });
      console.log(`[create-payment-intent] PaymentIntent created: id=${paymentIntent.id}, status=${paymentIntent.status}, amount=${paymentIntent.amount}c`);
    }

    return {
      statusCode: 200,
      body: JSON.stringify({
          clientSecret: paymentIntent.client_secret,
          paymentIntentId: paymentIntent.id,
          processingFeeInCents: processingFeeInCents,
          discountInCents: discountInCents,
          planAmountInCents: shared.ownInCents, // what comes off the open plan's own balance
          promotionId: discountInCents > 0 && promo.promotionId ? promo.promotionId : null,
      }),
    };
  } catch (error) {
    console.error('[create-payment-intent] Stripe API error:', error.message);
    // Provide more helpful error messages based on Stripe error types
    let userMessage = 'Failed to create payment intent.';
    if (error.type === 'StripeCardError') {
      userMessage = 'There was an issue with the payment method.';
    } else if (error.type === 'StripeInvalidRequestError') {
      userMessage = 'Invalid payment request.';
    }
    return {
      statusCode: 500,
      body: JSON.stringify({ error: userMessage }),
    };
  }
}
