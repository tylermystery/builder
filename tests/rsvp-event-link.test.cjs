const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const jwt = require('jsonwebtoken');
const { rsvpEventLink } = require('../netlify/functions/utils/rsvp-event-link.js');

const planId = 'recPlan1111111111', eventId = 'recEvent111111111', userId = 'recGuest111111111';
const event = (fields = {}) => ({ id: eventId, fields: { Name: 'Garden Party!', Date: '2027-06-05', Stores: ['recStore111111111'], LinkedSession: [planId], ...fields } });
const shopLink = `https://example.test/item/garden-party-${eventId}?shopId=recStore111111111`;
const planLink = `https://example.test/?session=${planId}&view=present`;

test('an RSVP email leads back to where it was answered, whether or not the site address ends in a slash', async () => {
    const never = () => { throw new Error('not needed'); };
    for (const baseUrl of ['https://example.test', 'https://example.test/']) {
        assert.equal(await rsvpEventLink({ event: event(), planId, baseUrl, loadPlan: never }), planLink);
        assert.equal(await rsvpEventLink({ event: event(), planId: null, baseUrl, loadPlan: never }), shopLink);
    }
});

test('only the event’s own plan is linked', async () => {
    const link = (loadPlan, id = planId) => rsvpEventLink({ event: event({ LinkedSession: undefined }), planId: id, baseUrl: 'https://example.test/', loadPlan });
    assert.equal(await link(async () => ({ fields: { LinkedItem: [eventId] } })), planLink);
    assert.equal(await link(async () => ({ fields: { LinkedItem: ['recOther111111111'] } })), shopLink);
    assert.equal(await link(async () => null), shopLink);
    assert.equal(await link(async () => { throw new Error('down'); }), shopLink);
    assert.equal(await link(async () => ({ fields: { LinkedItem: [eventId] } }), '../Users/x'), shopLink);
});

test('the button in the email sent for a "maybe" opens the presentation view', async context => {
    Object.assign(process.env, { JWT_SECRET: 'test-secret', SITE_URL: 'https://example.test/', BASE_ID: 'base', AIRTABLE_PAT: 'x', SENDGRID_API_KEY: 'SG.x' });
    const sent = [];
    const load = Module._load;
    context.after(() => { Module._load = load; });
    Module._load = function (name, ...rest) {
        if (name === 'node-fetch') return async url => ({ ok: true, json: async () => (url.includes('/Users/') ? { fields: { Email: 'g@example.test', Name: 'Gale' } } : event()) });
        if (name === '@sendgrid/mail') return { setApiKey() {}, send: async mail => { sent.push(mail); } };
        return load.call(this, name, ...rest);
    };
    context.mock.method(globalThis, 'fetch', async () => Response.json({ fields: { Name: 'Shop' } }));
    const { handler } = require('../netlify/functions/send-rsvp-confirmation.js');
    const ask = body => handler({ httpMethod: 'POST', headers: { authorization: `Bearer ${jwt.sign({ userId }, 'test-secret')}` }, body: JSON.stringify({ eventRecordId: eventId, userId, rsvpType: 'maybe', ...body }) });
    const button = mail => mail.html.match(/href="([^"]+)"[^>]*>\s*View Event Details/)[1].replaceAll('&amp;', '&');
    assert.equal((await ask({ planId })).statusCode, 200);
    assert.equal((await ask({})).statusCode, 200);
    assert.deepEqual(sent.map(button), [planLink, shopLink]);
});
