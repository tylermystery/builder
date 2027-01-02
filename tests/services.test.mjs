import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHECKS, CREDENTIALS, credentialsFor, estimateFor, isService, rateText, SERVICES } from '../utils/services.mjs';
import { buildServiceEmails } from '../netlify/functions/utils/services-email.mjs';
import { ratingOf } from '../netlify/functions/utils/services-store.mjs';
import { createServiceWorkHandler } from '../netlify/functions/service-work.mjs';
import { createServicesHandler } from '../netlify/functions/services.mjs';

test('every service is complete', () => {
    for (const [key, service] of Object.entries(SERVICES)) {
        assert.ok(service.name && service.ask && service.confirm.length && service.references >= 1, key);
        for (const credential of credentialsFor(key)) assert.ok(CREDENTIALS[credential.key] && credential.when && credential.when !== '[object Object]', `${key} ${credential.key}`);
    }
    assert.equal(isService('constructor'), false);
    assert.ok(Object.keys(CHECKS).includes('identity'));
});

test('rates and estimates', () => {
    assert.equal(rateText({ rateCents: 4500, rateUnit: 'hour' }), '$45 an hour');
    assert.equal(rateText({ rateCents: null }), 'Price on request');
    assert.equal(estimateFor({ rateCents: 4500, rateUnit: 'hour' }, 2.5), 11250);
    assert.equal(estimateFor({ rateCents: 30000, rateUnit: 'job' }, 5), 30000);
    assert.equal(estimateFor({ rateCents: null, rateUnit: 'hour' }, 5), null);
});

test('an average is public only from three ratings', () => {
    assert.deepEqual(ratingOf(2, 10), { count: 2, average: null });
    assert.deepEqual(ratingOf(2, 10, true), { count: 2, average: 5 });
    assert.deepEqual(ratingOf(3, 13), { count: 3, average: 4.3 });
});

test('contact details are emailed only once a job is booked', () => {
    const job = { title: '<i>Party</i>', service: 'event-host', starts_at: '2027-03-01T20:00:00Z', hours: '3.0', location: 'Oakland', price_cents: 9000, provider_name: 'Pat Provider', provider_email: 'pat@x.test', provider_phone: '510-555-0111', client_name: 'Cam Client', client_email: 'cam@x.test', client_phone: '510-555-0122' };
    for (const kind of ['requested', 'offered', 'declined']) {
        const [mail] = buildServiceEmails(kind, { job }, 'https://x.test');
        assert.doesNotMatch(mail.text + mail.html, /555-01|pat@x|cam@x|Client|Pat Provider/);
        assert.doesNotMatch(mail.html, /<i>/);
    }
    const booked = buildServiceEmails('booked', { job }, 'https://x.test');
    assert.deepEqual(booked.map(({ to }) => to), ['cam@x.test', 'pat@x.test']);
    assert.match(booked[0].text, /510-555-0111/);
});

const post = (path, body) => new Request(`https://example.test/api/${path}`, { method: 'POST', body: JSON.stringify(body) });
test('only platform publishers review people, and hiring needs an account', async () => {
    const seen = [];
    const desk = () => ({ either: {}, clients: { browse: async () => ({ providers: [] }) }, providers: {}, reviewers: { view: async () => ({}), decide: async () => seen.push('decide'), lookedAt: async () => seen.push('looked') } });
    const work = (isPublisher, body) => createServiceWorkHandler({ desk, authenticate: () => ({ userId: 'a' }), isPublisher: async () => isPublisher })(body ? post('service-work', body) : new Request('https://example.test/api/service-work?view=review'));
    for (const body of [null, { action: 'decide' }, { action: 'looked-at' }]) assert.equal((await work(false, body)).status, 403);
    assert.deepEqual(seen, []);
    assert.equal((await work(true, { action: 'decide' })).status, 200);
    const hire = createServicesHandler({ desk, authenticate: () => null });
    assert.equal((await hire(new Request('https://example.test/api/services'))).status, 200);
    assert.equal((await hire(post('services', { action: 'request' }))).status, 401);
});
