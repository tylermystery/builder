import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requestPayments } from '../components/manualPayments.js';

function mockSignIn(context) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => 'fixture' } });
    context.after(() => {
        if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
        else delete globalThis.localStorage;
    });
}

test('a platform response exposes an HTTP status and reference, not internal error details', async context => {
    mockSignIn(context);
    const warnings = context.mock.method(console, 'warn', () => {});
    const fetcher = context.mock.method(globalThis, 'fetch', async () => Response.json({ details: 'internal dependency failure' }, { status: 502 }));

    await assert.rejects(() => requestPayments('GET', { sessionId: 'fixture-session' }), /HTTP 502.*Reference:/);
    const requestId = fetcher.mock.calls[0].arguments[1].headers['X-Payment-Request-Id'];
    assert.deepEqual(warnings.mock.calls[0].arguments[1], { requestId, operation: 'load-payments', status: 502, reachedHandler: false });
});

test('an application error retains its message and reference', async context => {
    mockSignIn(context);
    const warnings = context.mock.method(console, 'warn', () => {});
    context.mock.method(globalThis, 'fetch', async (_url, options) => Response.json({ error: 'Plan not found.' }, {
        status: 404, headers: { 'x-payment-request-id': options.headers['X-Payment-Request-Id'] },
    }));

    await assert.rejects(() => requestPayments('GET', { storeId: 'fixture-store' }), /Plan not found\..*Reference:/);
    assert.equal(warnings.mock.calls[0].arguments[1].reachedHandler, true);
});
