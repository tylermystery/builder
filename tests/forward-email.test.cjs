const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { handler } = require('../netlify/functions/forward-email');

const realFetch = global.fetch;
const realError = console.error;
let calls;
let reply;

beforeEach(() => {
  calls = [];
  reply = () => new Response(null, { status: 202 });
  global.fetch = async (url, options) => {
    calls.push({ url, payload: JSON.parse(options.body) });
    return reply();
  };
  console.error = () => {};
});
afterEach(() => { global.fetch = realFetch; console.error = realError; });

async function inboundEvent(fields, { base64 = true, attachment } = {}) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  if (attachment) form.append('attachment1', new Blob([attachment]), 'file.bin');
  const request = new Request('https://example.com', { method: 'POST', body: form });
  const body = Buffer.from(await request.arrayBuffer());
  return {
    httpMethod: 'POST',
    headers: { 'content-type': request.headers.get('content-type') },
    isBase64Encoded: base64,
    body: body.toString(base64 ? 'base64' : 'utf8')
  };
}

test('forwards an HTML message through the SendGrid mail API, replying to the bare sender address', async () => {
  const result = await handler(await inboundEvent({
    from: 'Jane Doe <jane@example.com>', subject: 'Héllo', text: 'plain', html: '<p>rich</p>'
  }));
  assert.equal(result.statusCode, 200);
  assert.equal(calls[0].url, 'https://api.sendgrid.com/v3/mail/send');
  assert.equal(calls[0].payload.reply_to.email, 'jane@example.com');
  assert.deepEqual(calls[0].payload.from, { email: 'info@whatthefun.wtf' });
  assert.equal(calls[0].payload.subject, 'Héllo');
  assert.deepEqual(calls[0].payload.content, [{ type: 'text/html', value: '<p>rich</p>' }]);
});

test('handles plain bodies, bare addresses and missing fields', async () => {
  await handler(await inboundEvent({ from: 'jane@example.com', text: 'plain' }, { base64: false }));
  assert.equal(calls[0].payload.reply_to.email, 'jane@example.com');
  assert.deepEqual(calls[0].payload.from, { email: 'info@whatthefun.wtf' });
  assert.equal(calls[0].payload.subject, '(No Subject)');
  assert.deepEqual(calls[0].payload.content, [{ type: 'text/plain', value: 'plain' }]);

  await handler(await inboundEvent({ from: 'not an address' }));
  assert.equal(calls[1].payload.reply_to.email, 'noreply@whatthefun.wtf');
  assert.equal(calls[1].payload.content[0].value, '(Empty message body)');
});

test('still forwards the message when it has a large attachment', { timeout: 5000 }, async () => {
  const result = await handler(await inboundEvent(
    { from: 'jane@example.com', text: 'see attached' }, { attachment: Buffer.alloc(1024 * 1024, 1) }
  ));
  assert.equal(result.statusCode, 200);
  assert.equal(calls[0].payload.content[0].value, 'see attached');
});

test('returns an error when SendGrid rejects or cannot be reached', async () => {
  reply = () => new Response('{"errors":[]}', { status: 400 });
  assert.equal((await handler(await inboundEvent({ text: 'x' }))).statusCode, 500);
  reply = () => { throw new Error('offline'); };
  assert.equal((await handler(await inboundEvent({ text: 'x' }))).statusCode, 500);
});

test('rejects other methods and malformed requests without sending', { timeout: 5000 }, async () => {
  assert.equal((await handler({ httpMethod: 'GET' })).statusCode, 405);
  assert.equal((await handler({ httpMethod: 'POST', headers: {}, body: null })).statusCode, 400);
  const event = await inboundEvent({ text: 'x' }, { base64: false, attachment: 'data' });
  assert.equal((await handler({ ...event, body: event.body.slice(0, -80) })).statusCode, 400);
  assert.equal((await handler({ ...event, body: null })).statusCode, 400);
  assert.equal(calls.length, 0);
});

test('replies follow the Reply-To header, without the platform address', async () => {
  const from = 'Shop on WhatTheFun <info@whatthefun.wtf>';
  await handler(await inboundEvent({ from, headers: 'Received: x\r\nReply-To: "Pat" <pat@example.com>,\r\n info@whatthefun.wtf\r\nSubject: y' }));
  assert.deepEqual(calls[0].payload.reply_to, { email: 'pat@example.com' });
  await handler(await inboundEvent({ from, headers: 'Reply-To: a@example.com, b@example.com\r\n' }));
  assert.equal(calls[1].payload.reply_to, undefined);
  assert.deepEqual(calls[1].payload.reply_to_list, [{ email: 'a@example.com' }, { email: 'b@example.com' }]);
  await handler(await inboundEvent({ from: 'jane@example.com', headers: 'Subject: z\r\n' }));
  assert.deepEqual(calls[2].payload.reply_to, { email: 'jane@example.com' });
});
