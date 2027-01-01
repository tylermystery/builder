const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { isPublicAddress, lookupPublic, publicFetch } = require('../netlify/functions/utils/public-fetch');
const { formulaText } = require('../netlify/functions/utils/formula-text');
const { publicItem } = require('../netlify/functions/utils/airtable-public');

test('only public addresses count as public', () => {
  for (const address of ['8.8.8.8', '151.101.1.195', '2606:4700::1111']) assert.equal(isPublicAddress(address), true, address);
  for (const address of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '2002:7f00:1::', 'example.com', '']) {
    assert.equal(isPublicAddress(address), false, address);
  }
});

test('private addresses are refused however they are written, and never contacted', async t => {
  let hits = 0;
  const server = http.createServer((req, res) => { hits++; res.end('secret'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address();
  for (const url of [`http://127.0.0.1:${port}/`, `http://localhost:${port}/`, `http://127.1:${port}/`, `http://2130706433:${port}/`, `http://[::ffff:127.0.0.1]:${port}/`, 'file:///etc/passwd', 'not a url']) {
    await assert.rejects(publicFetch(url), /public web addresses/, url);
  }
  assert.equal(hits, 0);
});

test('a name that leads to a private address, even partly, is refused', async () => {
  const look = (addresses, options = {}) => new Promise(resolve => lookupPublic('site.test', options, (error, ...found) => resolve(error ? error.code : found), (name, opts, done) => done(null, addresses)));
  const open = { address: '8.8.8.8', family: 4 };
  assert.equal(await look([open, { address: '10.0.0.1', family: 4 }]), 'NOT_PUBLIC');
  assert.equal(await look([]), 'NOT_PUBLIC');
  assert.deepEqual(await look([open]), ['8.8.8.8', 4]);
  assert.deepEqual(await look([open], { all: true }), [[open]]);
});

test('text in a formula stays text', () => {
  assert.equal(formulaText("O'Neil"), "O\\'Neil");
  assert.equal(formulaText("\\' OR 1"), "\\\\\\' OR 1");
  assert.equal(formulaText('sam@example.test'), 'sam@example.test');
});

test('vendor notes stay out of the public catalog', () => {
  assert.deepEqual(publicItem({ id: 'recA', fields: { Name: 'Kayaks', 'Internal vendor notes': 'Call Jo' } }), { id: 'recA', fields: { Name: 'Kayaks' } });
});
