const assert = require('node:assert/strict');
const test = require('node:test');
const Module = require('node:module');

const path = require.resolve('../netlify/functions/create-payment-intent.js');

async function charge(context, body) {
    context.mock.method(console, 'log', () => {});
    let sent;
    const save = async params => { sent = params; return { id: 'pi_1', client_secret: 'secret', amount: params.amount, status: 'requires_payment_method' }; };
    const original = Module._load;
    const originalKey = process.env.STRIPE_SECRET_KEY;
    process.env.STRIPE_SECRET_KEY = 'test-only';
    delete require.cache[path];
    Module._load = function(request, ...rest) {
        return request === 'stripe' ? () => ({ paymentIntents: { create: save, update: (_, params) => save(params) } }) : original.call(this, request, ...rest);
    };
    try {
        const response = await require(path).handler({ httpMethod: 'POST', headers: {}, body: JSON.stringify({ paymentMethodType: 'card', sessionId: 'recPlan', ...body }) });
        return { ...JSON.parse(response.body), metadata: sent.metadata, charged: sent.amount };
    } finally {
        Module._load = original;
        if (originalKey === undefined) delete process.env.STRIPE_SECRET_KEY; else process.env.STRIPE_SECRET_KEY = originalKey;
    }
}

test('the tip, chip-in and fee are charged but kept apart from what the plan is credited', async context => {
    const result = await charge(context, { amount: 13500, tip: 1000, chipInTotal: 2500 });
    assert.equal(result.charged, 13500 + 422);
    assert.equal(result.planAmountInCents, 10000);
    assert.deepEqual([result.metadata.tipInCents, result.metadata.planAmountInCents], ['1000', '10000']);
    assert.equal((await charge(context, { amount: 10000 })).planAmountInCents, 10000);
    assert.equal((await charge(context, { amount: 10000, tip: 0, paymentIntentId: 'pi_1' })).metadata.tipInCents, '0');
    assert.equal((await charge(context, { amount: 2000, chipInTotal: 2000 })).planAmountInCents, 0, 'only a chip-in');
    assert.equal((await charge(context, { amount: 2000, tip: 99999, chipInTotal: -5 })).planAmountInCents, 0, 'never below zero');
});

test('a split between plans never comes from the request, and an updated payment loses one it had', async context => {
    const { sharesToMetadata } = await import('../utils/linkedPlanBilling.mjs');
    const forged = { amount: 5000, planShares0: 'recPlan00000000000:999999', split: 'x' };
    assert.equal((await charge(context, forged)).metadata.planShares0, undefined);
    const updated = (await charge(context, { ...forged, paymentIntentId: 'pi_1' })).metadata;
    for (const [key, value] of Object.entries(sharesToMetadata())) assert.equal(updated[key], value);
});
