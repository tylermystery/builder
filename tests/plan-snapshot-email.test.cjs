const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { loadPlanSnapshot, buildSnapshotEmailParts } = require('../netlify/functions/utils/plan-snapshot-email');
const emailConfig = require('../netlify/functions/utils/email-config');
const { buildReceiptEmail, buildMerchantNotificationEmail, getCheckoutItems } = require('../netlify/functions/utils/checkout-emails');

test('checkout summaries price edited and cleared plan options rather than catalog options', () => {
  const catalog = { id: 'recItem', fields: { Name: 'Rental', Price: 20, Options: '[Size]\nLarge [price: +5]' } };
  const summaries = generatedOptions => getCheckoutItems({ lockedInItems: {
    recItem: { quantity: 2, selections: { group0: 0 }, generatedOptions }
  } }, [catalog]);

  assert.equal(summaries('[Size]\nLarge [price: +8]')[0].unitPrice, 28);
  assert.equal(summaries('')[0].unitPrice, 20);
  assert.deepEqual(summaries('')[0].optionLines, []);
});

function fixture() {
  const data = {
    lockedInItems: { recVenue: { quantity: 2, selections: { group0: [1], group1: [0] }, note: 'Bring banners', itemDate: '2026-11-02', itemStartTime: '10:00', itemEndTime: '12:00' } },
    ideasItems: { customIdea: { quantity: 1 } },
    aiRecords: { customIdea: { id: 'customIdea', fields: { Name: 'Custom idea', Description: 'A custom activity', Price: 5 } } },
    itemReactions: { recVenue: { userA: ['👍'] }, 'recVenue::original': { userA: ['👍', '❤️'], userB: '👍' } },
    eventDetails: { goals: 'Celebrate the team', summary: 'A day together' }, planItemOrder: ['recVenue', 'customIdea']
  };
  const session = { id: 'recPlan', fields: { Name: 'Team <day>', Stores: ['recStore'], Collaborators: ['recActor', 'recRecipient', 'recDigest'], 'Items with Variations': JSON.stringify(data) } };
  const record = { id: 'recVenue', fields: { Name: 'Venue', Description: 'Waterfront space', Price: 10, Address: '123 Main Street', Options: '[Package]\nBasic\nPremium [price:+5]\n[Meal]\nVegetarian' } };
  const tasks = [
    { id: 'one', fields: { ProjectId: ['recPlan'], LinkedItem: ['recVenue'], Name: 'Book equipment', Description: 'Arrange chairs\nCheck delivery', Status: 'pending', Assignee: 'Alex', DueDate: '2026-11-01' } },
    { id: 'two', fields: { ProjectId: ['recPlan'], LinkedItem: ['recVenue', 'customIdea'], Name: 'Shared preparation', Status: 'completed' } },
    { id: 'three', fields: { ProjectId: ['recPlan'], Name: 'Confirm budget', Status: 'blocked' } },
    { id: 'four', fields: { ProjectId: ['recPlan'], LinkedItem: ['removedItem'], Name: 'Follow up on removed item', Status: 'in_progress' } },
    { id: 'unrelated', fields: { ProjectId: ['recOther'], Name: 'Unrelated private task' } }
  ];
  const requests = [];
  const fetcher = async url => {
    const parsed = new URL(url); requests.push(parsed);
    const parts = parsed.pathname.split('/');
    if (parts.at(-1) === 'recPlan') return response(session);
    if (parts.at(-1) === 'recStore') return response({ id: 'recStore', fields: { Name: 'Store', ContactEmail: 'merchant@example.test' } });
    if (parts.at(-1) === 'recVenue') return response(record);
    if (parts.at(-1) === 'Tasks') return response(parsed.searchParams.has('offset') ? { records: tasks.slice(2) } : { records: tasks.slice(0, 2), offset: 'page 2' });
    if (parts.at(-1) === 'Users') return response({ records: [
      { id: 'recActor', fields: { Email: 'actor@example.test', NotificationFrequency: 'Real-Time' } },
      { id: 'recRecipient', fields: { Email: 'recipient@example.test', Name: 'Recipient', NotificationFrequency: 'Real-Time' } },
      { id: 'recDigest', fields: { Email: 'digest@example.test', NotificationFrequency: 'Digest' } }
    ] });
    throw new Error('Unexpected fixture request');
  };
  return { data, session, record, tasks, fetcher, requests };
}
// The chat message the notification functions are told about. Sent just now unless it says otherwise.
function withMessage(f, fields = {}, createdTime = new Date().toISOString()) {
  const normal = f.fetcher;
  const message = { id: 'recMessage', createdTime, fields: { Content: 'Hello', SenderID: 'recActor', SenderName: 'Owner', SessionID: ['recPlan'], ...fields } };
  f.fetcher = async (url, init) => String(url).includes('/Messages/') ? response(message) : normal(url, init);
  return f;
}
function response(data) { return { ok: true, json: async () => data }; }
const options = f => ({ fetcher: f.fetcher, versions: [], now: new Date('2026-10-25T12:00:00Z') });

test('additional instances appear as separate entries with their own selections and totals', async () => {
  const fixtureData = fixture();
  const instanceId = 'plan-instance-venue';
  fixtureData.data.lockedInItems[instanceId] = { quantity: 3, selections: { group0: 0 } };
  fixtureData.data.aiRecords[instanceId] = { ...fixtureData.record, id: instanceId, planSourceId: fixtureData.record.id };
  fixtureData.session.fields['Items with Variations'] = JSON.stringify(fixtureData.data);

  const snapshot = await loadPlanSnapshot('recPlan', options(fixtureData));
  const copy = snapshot.items.find(item => item.id === instanceId);
  const original = snapshot.items.find(item => item.id === fixtureData.record.id);
  assert.equal(original.quantity, 2);
  assert.deepEqual(original.optionLines, ['Package: Premium', 'Meal: Vegetarian']);
  assert.equal(copy.quantity, 3);
  assert.deepEqual(copy.optionLines, ['Package: Basic']);
  assert.equal(snapshot.subtotal, 60);
});

test('snapshot loads persisted tasks across pages and nests every status, plan-wide and removed-item tasks', async () => {
  const f = fixture();
  const snapshot = await loadPlanSnapshot('recPlan', options(f));
  assert.equal(snapshot.tasks.length, 4);
  assert.deepEqual(snapshot.items[0].tasks.map(task => task.id), ['one', 'two']);
  assert.deepEqual(snapshot.items[1].tasks.map(task => task.id), ['two']);
  assert.deepEqual(snapshot.planTasks.map(task => task.id), ['three']);
  assert.deepEqual(snapshot.otherTasks.map(task => task.id), ['four']);
  assert.equal(snapshot.items[0].reactions, '👍 2 · ❤️ 1');
  assert.deepEqual(snapshot.items[0].optionLines, ['Package: Premium', 'Meal: Vegetarian']);
  assert.equal(snapshot.subtotal, 30);
  const parts = buildSnapshotEmailParts(snapshot);
  for (const value of ['Premium', 'Vegetarian', 'Bring banners', 'Book equipment', 'Arrange chairs', 'Alex', '2026-11-01', 'Status: Done', 'Confirm budget', 'Follow up on removed item', '👍 2', 'A day together', '123 Main Street']) {
    assert.ok(parts.html.includes(value), `HTML includes ${value}`);
    assert.ok(parts.text.includes(value), `Plain text includes ${value}`);
  }
  assert.ok(parts.html.includes('4 tasks (1 completed, 3 open)'));
  assert.ok(!parts.html.includes('Unrelated private task'));
  assert.ok(parts.html.includes('Team &lt;day&gt;'));
  assert.ok(parts.html.includes('2026-10-25T12:00:00.000Z'));
  assert.equal(parts.attachments, undefined);
});

test('legacy linked-record query fallback filters all pages; failed task reads fail rather than send an empty snapshot', async () => {
  const f = fixture();
  const normal = f.fetcher;
  f.fetcher = async url => new URL(url).searchParams.has('filterByFormula') ? { ok: false } : normal(url);
  assert.equal((await loadPlanSnapshot(f.session, options(f))).tasks.length, 4);
  f.fetcher = async url => new URL(url).pathname.endsWith('/Tasks') ? { ok: false } : normal(url);
  await assert.rejects(loadPlanSnapshot(f.session, options(f)), /complete plan snapshot/);
});

test('selected approved versions and saved iterations are used instead of silently substituting current catalog text', async () => {
  const f = fixture();
  f.data.lockedInItems.recVenue.variationId = 7;
  f.session.fields['Items with Variations'] = JSON.stringify(f.data);
  const snapshot = await loadPlanSnapshot(f.session, { ...options(f), versions: [{ id: 7, catalog_item_id: 'recVenue', name: 'Selected version', description: 'Saved version details', price: '20' }] });
  assert.equal(snapshot.items[0].name, 'Selected version');
  assert.equal(snapshot.items[0].description, 'Saved version details');
  assert.equal(snapshot.subtotal, 50);
  f.data.itemIterations = { recVenue: { iterations: [{ title: 'Base' }, { title: 'Plan refinement', description: 'Refined details' }] } };
  f.data.activeVariationIndices = { recVenue: 1 };
  f.session.fields['Items with Variations'] = JSON.stringify(f.data);
  assert.equal((await loadPlanSnapshot(f.session, options(f))).items[0].name, 'Plan refinement');
});

test('missing catalog records remain visible, malformed saved data fails, and empty plans render clearly', async () => {
  const f = fixture();
  const normal = f.fetcher;
  f.fetcher = async url => new URL(url).pathname.endsWith('/recVenue') ? { ok: false } : normal(url);
  const snapshot = await loadPlanSnapshot(f.session, options(f));
  assert.equal(snapshot.items[0].tasks.length, 2);
  assert.ok(buildSnapshotEmailParts(snapshot).text.includes('Catalog details are unavailable'));
  f.session.fields['Items with Variations'] = '{bad';
  await assert.rejects(loadPlanSnapshot(f.session, options(f)), /read saved plan/);
  f.session.fields['Items with Variations'] = '{}';
  const empty = await loadPlanSnapshot(f.session, options(f));
  assert.ok(buildSnapshotEmailParts(empty).html.includes('No items yet.'));
});

test('long task descriptions are not truncated; a complete attachment protects against email-client clipping', async () => {
  const f = fixture();
  f.tasks[0].fields.Description = '<script>unsafe()</script>' + 'Full details '.repeat(8000) + 'FINAL TASK DETAIL';
  const parts = buildSnapshotEmailParts(await loadPlanSnapshot(f.session, options(f)));
  assert.ok(parts.html.includes('&lt;script&gt;unsafe()&lt;/script&gt;'));
  assert.ok(!parts.html.includes('<script>'));
  assert.ok(parts.html.includes('FINAL TASK DETAIL'));
  const attachment = Buffer.from(parts.attachments[0].content, 'base64').toString();
  assert.ok(attachment.includes('FINAL TASK DETAIL'));
  assert.ok(attachment.includes('Follow up on removed item'));
});

function handler(filename, f, sent, overrides = {}, { sendMail, recordSentInvite, defaultChatEmail = '', guests = [], shared = [], role = 'owner', texted = null } = {}) {
  // send-invite's logic lives in a shared helper; the function only supplies the Blobs store.
  const isInvite = filename === 'send-invite';
  const inUtils = isInvite || filename !== 'send-chat-to-admin';
  const path = isInvite ? 'netlify/functions/utils/send-invite-core.js' : inUtils ? `netlify/functions/utils/${filename}-handler.js` : `netlify/functions/${filename}.js`;
  let source = fs.readFileSync(path, 'utf8');
  if (texted) source = source.replace("import('./phone-texts.mjs')", `import(${JSON.stringify(`data:text/javascript,export const textedPeople = async ids => new Set(ids.filter(id => ${JSON.stringify(texted)}.includes(id)))`)})`);
  const local = mod => inUtils ? `./${mod}` : `./utils/${mod}`;
  const context = vm.createContext({
    exports: {}, module: {}, process: { env: { SITE_URL: 'https://example.test', SENDGRID_API_KEY: true } }, console: { log() {}, warn() {}, error() {} }, Buffer, Headers, URL, URLSearchParams,
    require: name => {
      if (name === 'node-fetch') return f.fetcher;
      if (name === '@sendgrid/mail') return { setApiKey() {}, send: sendMail || (async message => { sent.push(message); }) };
      if (name === local('email-config')) return { buildFrom: () => ({ name: 'Store', email: 'store@example.test' }), fetchStoreName: async () => 'Store', fetchStoreEmailSettings: async () => ({ name: 'Store', defaultChatEmail }), orderNotificationEmail: emailConfig.orderNotificationEmail, validEmail: emailConfig.validEmail, SENDER_EMAIL: 'admin@example.test' };
      if (name === local('plan-snapshot-email')) return { loadPlanSnapshot: input => loadPlanSnapshot(input, options(f)), buildSnapshotEmailParts, ...overrides };
      if (name === local('checkout-emails')) return { ...require('../netlify/functions/utils/checkout-emails'), loadCheckoutEmailDetails: async () => ({ sessionData: f.data, itemRecords: [f.record] }) };
      if (isInvite && name === './invite-tokens') return require('../netlify/functions/utils/invite-tokens');
      if (name === local('new-message')) return require('../netlify/functions/utils/new-message');
      if (name === local('message-text')) return require('../netlify/functions/utils/message-text');
      if (name === local('plan-guests-loader')) return { loadPlanGuests: async () => ({ ...await import('../netlify/functions/utils/plan-guests.mjs'),
        readGuestIds: async () => guests, readSharedIds: async () => new Set(shared), readPlanRole: async () => role }) };
      if (name === 'crypto') return require('node:crypto');
      throw new Error(`Unexpected test dependency: ${name}`);
    }
  });
  context.module.exports = context.exports;
  vm.runInContext(source, context, { importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER, filename: require('node:path').resolve(path) });
  if (isInvite) {
    const store = { setJSON: async () => {} };
    return async body => {
      const { statusCode, body: payload } = await context.module.exports.sendInvite(store, JSON.stringify(body), recordSentInvite,
        async details => (await import('../netlify/functions/utils/guest-invite-email.mjs')).buildGuestInviteEmail(details));
      return { statusCode, body: JSON.stringify(payload) };
    };
  }
  return body => context.exports.handler({ httpMethod: 'POST', body: JSON.stringify(body) });
}

test('an invite enters the collaborator roster only after the provider accepts the email', async () => {
  const f = fixture(); const sent = []; const recorded = [];
  const body = { sessionId: 'recPlan', email: 'invitee@example.test', role: 'viewer' };
  const recordSentInvite = async details => {
    assert.equal(sent.length, 1);
    recorded.push(details);
  };
  const rejected = await handler('send-invite', f, sent, {}, {
    sendMail: async () => { throw new Error('Provider rejected email'); }, recordSentInvite
  })(body);
  assert.equal(rejected.statusCode, 500);
  assert.equal(recorded.length, 0);
  const delivered = await handler('send-invite', f, sent, {}, { recordSentInvite })(body);
  assert.equal(delivered.statusCode, 200);
  assert.equal(JSON.parse(delivered.body).rosterUpdated, true);
  assert.deepEqual(recorded.map(({ sessionId, email, role }) => ({ sessionId, email, role })), [body]);
});

test('a roster storage failure does not report an accepted email as unsent', async () => {
  const sent = [];
  const delivered = await handler('send-invite', fixture(), sent, {}, {
    recordSentInvite: async () => { throw new Error('Roster unavailable'); }
  })({ sessionId: 'recPlan', email: 'invitee@example.test' });
  assert.equal(sent.length, 1);
  assert.equal(delivered.statusCode, 200);
  assert.equal(JSON.parse(delivered.body).rosterUpdated, false);
});

test('message notifications include the snapshot while preserving preferences and sender exclusion', async () => {
  const f = fixture(); const sent = [];
  const result = await handler('send-email-notification', withMessage(f, { Content: '<script>not markup</script>' }), sent)({ recordId: 'recMessage' });
  assert.equal(result.statusCode, 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'recipient@example.test');
  assert.ok(sent[0].subject.startsWith('New Message'));
  assert.ok(sent[0].html.includes('Book equipment'));
  assert.ok(sent[0].text.includes('Confirm budget'));
  assert.ok(!sent[0].html.includes('<script>'));
});

test('guests are emailed about conversations they can see, without the plan’s tasks', async () => {
  for (const [shared, expected] of [[[], 0], [['recMessage'], 1]]) {
    const f = fixture(); const sent = [];
    withMessage(f, { Content: 'Bring a coat' });
    await handler('send-email-notification', f, sent, {}, { guests: ['recRecipient'], shared })({ recordId: 'recMessage' });
    assert.equal(sent.length, expected);
    if (expected) assert.doesNotMatch(sent[0].html + sent[0].text, /Book equipment|Bring banners|Custom idea|subtotal|\$\d/i);
  }
});

test('the store default chat email is notified only when no collaborator would get a real-time email', async () => {
  const body = { recordId: 'recMessage' };
  // Collaborators with real-time email: the default is not added.
  let sent = [];
  await handler('send-email-notification', withMessage(fixture()), sent, {}, { defaultChatEmail: 'team@store.test' })(body);
  assert.deepEqual(sent.map(m => m.to), ['recipient@example.test']);
  // No collaborators at all: the default gets it.
  let f = withMessage(fixture()); f.session.fields.Collaborators = []; sent = [];
  let result = await handler('send-email-notification', f, sent, {}, { defaultChatEmail: 'team@store.test' })(body);
  assert.equal(result.statusCode, 200);
  assert.deepEqual(sent.map(m => m.to), ['team@store.test']);
  assert.ok(sent[0].subject.includes('New Message'));
  // Only the sender is real-time: the default gets it.
  f = withMessage(fixture()); f.session.fields.Collaborators = ['recActor', 'recDigest']; sent = [];
  const allUsers = f.fetcher;
  f.fetcher = async url => {
    const res = await allUsers(url);
    if (!new URL(url).pathname.endsWith('/Users')) return res;
    const { records } = await res.json();
    return { ok: true, json: async () => ({ records: records.filter(r => r.id !== 'recRecipient') }) };
  };
  await handler('send-email-notification', f, sent, {}, { defaultChatEmail: 'team@store.test' })(body);
  assert.deepEqual(sent.map(m => m.to), ['team@store.test']);
  // The default address is the sender's own: nobody is emailed.
  sent = [];
  await handler('send-email-notification', f, sent, {}, { defaultChatEmail: 'Actor@example.test' })(body);
  assert.equal(sent.length, 0);
  // No default set: unchanged behaviour.
  f = withMessage(fixture()); f.session.fields.Collaborators = []; sent = [];
  result = await handler('send-email-notification', f, sent)(body);
  assert.equal(result.statusCode, 200);
  assert.equal(sent.length, 0);
});

test('the admin chat copy goes out only for stores without a default chat email', async () => {
  let f = withMessage(fixture(), { Content: '<b>Hi</b>' }); let sent = [];
  await handler('send-chat-to-admin', f, sent)({ recordId: 'recMsg' });
  assert.deepEqual(sent.map(m => m.to), ['admin@example.test']);
  assert.ok(sent[0].html.includes('&lt;b&gt;Hi'));
  f = withMessage(fixture()); sent = [];
  const result = await handler('send-chat-to-admin', f, sent, {}, { defaultChatEmail: 'team@store.test' })({ recordId: 'recMsg' });
  assert.equal(result.statusCode, 200);
  assert.equal(sent.length, 0);
});

test('a message is announced once it is posted, by anyone in the chat, and never again later', async () => {
  const anHourAgo = new Date(Date.now() - 3600000).toISOString();
  for (const [name, emails] of [['send-email-notification', 2], ['send-chat-to-admin', 1]]) { // texts: text-replies.test.mjs
    // Someone who isn't signed in has no SenderID that matches a collaborator.
    const sent = [];
    const fresh = await handler(name, withMessage(fixture(), { SenderID: 'guest-1', SenderName: 'Visitor' }), sent)({ recordId: 'recMessage' });
    assert.equal(fresh.statusCode, 200);
    assert.equal(sent.length, emails, name);
    const old = await handler(name, withMessage(fixture(), {}, anHourAgo), sent)({ recordId: 'recMessage' });
    assert.equal(old.statusCode, 200);
    assert.equal(sent.length, emails, `${name} does not repeat an old message`);
  }
  for (const name of ['send-email-notification', 'send-notification', 'send-chat-to-admin']) {
    const sent = [];
    for (const body of [{}, { sessionId: 'recPlan', content: 'Made up', senderName: 'Nobody' }, { recordId: '../Users/recActor' }]) {
      assert.equal((await handler(name, fixture(), sent)(body)).statusCode, 400);
    }
    assert.equal(sent.length, 0);
  }
});

test('a plan saved for later is emailed with no more than the visitor can see', async () => {
  const body = { sessionId: 'recPlan', customerEmail: 'customer@example.test', amountDue: 30, unpaid: true };
  for (const [role, detailed] of [['owner', true], ['editor', true], ['open', true], ['guest', false]]) {
    const sent = [];
    assert.equal((await handler('send-checkout-confirmation', fixture(), sent, {}, { role })(body)).statusCode, 200);
    assert.equal(/Book equipment|Bring banners/.test(sent[0].html + sent[0].text), detailed, role);
  }
  const sent = [];
  assert.equal((await handler('send-checkout-confirmation', fixture(), sent)({ ...body, customerEmail: 'not an email' })).statusCode, 400);
  assert.equal(sent.length, 0);
});

test('invitations preserve their join link and role while including the saved snapshot', async () => {
  const f = fixture(); const sent = [];
  const result = await handler('send-invite', f, sent)({ sessionId: 'recPlan', email: 'invitee@example.test', inviterName: 'Owner', role: 'viewer', sessionName: 'Outdated client title', storeId: 'recStore', view: 'plan' });
  assert.equal(result.statusCode, 200);
  assert.equal(sent.length, 1);
  const inviteUrl = new URL(sent[0].html.match(/href="([^"]*invite_token=[^"]*)"/)[1].replaceAll('&amp;', '&'));
  assert.equal(inviteUrl.searchParams.get('session'), 'recPlan');
  assert.equal(inviteUrl.searchParams.get('view'), 'present', 'guests land on the event, whatever view it was sent from');
  assert.ok(inviteUrl.searchParams.get('invite_token'));
  assert.ok(sent[0].text.includes(inviteUrl.href));
  assert.ok(sent[0].html.includes('<strong>guest</strong>'));
  assert.ok(sent[0].subject.includes('Team <day>'));
  assert.doesNotMatch(sent[0].subject + sent[0].text, /collaborate|editor/i);
  // Nothing about how it is made: tasks, items, ideas, notes and prices are the hosts' own.
  assert.doesNotMatch(sent[0].html + sent[0].text, /Bring banners|Custom idea|subtotal|Quantity|\$\d/i);
  assert.ok(sent[0].text.includes('Celebrate the team'));
  assert.doesNotMatch(sent[0].html + sent[0].text, /Book equipment|Plan-wide tasks|Confirm budget/);

  // The plan view sends the role capitalized; it is the same invitation.
  await handler('send-invite', f, sent)({ sessionId: 'recPlan', email: 'invitee@example.test', role: 'Viewer' });
  assert.ok(sent[1].html.includes('<strong>guest</strong>'));
  await handler('send-invite', f, sent)({ sessionId: 'recPlan', email: 'invitee@example.test', role: 'Editor' });
  assert.ok(sent[2].subject.includes('collaborate'));
  assert.ok(sent[2].html.includes('Book equipment'));
});

test('presentation invitations open presentation and unsupported views fall back to the catalog plan', async () => {
  const f = fixture(); const sent = [];
  const sendInvite = handler('send-invite', f, sent);
  for (const [view, expectedView] of [['present', 'present'], ['checkout', 'plan'], [undefined, 'plan']]) {
    const result = await sendInvite({ sessionId: 'recPlan', email: 'invitee@example.test', view });
    assert.equal(result.statusCode, 200);
    const inviteUrl = new URL(sent.at(-1).html.match(/href="([^"]*invite_token=[^"]*)"/)[1]);
    assert.equal(inviteUrl.searchParams.get('session'), 'recPlan');
    assert.equal(inviteUrl.searchParams.get('view'), expectedView);
    assert.ok(inviteUrl.searchParams.get('invite_token'));
    assert.ok(sent.at(-1).text.includes(inviteUrl.href));
  }
});

test('snapshot failures do not send a misleading partial invitation or update', async () => {
  const f = fixture(); const sent = [];
  const overrides = { loadPlanSnapshot: async () => { throw new Error('Snapshot unavailable'); } };
  const invite = await handler('send-invite', f, sent, overrides)({ sessionId: 'recPlan', email: 'invitee@example.test' });
  const update = await handler('send-email-notification', withMessage(f), sent, overrides)({ recordId: 'recMessage' });
  assert.equal(invite.statusCode, 500);
  assert.equal(update.statusCode, 500);
  assert.equal(sent.length, 0);
});

test('saved-plan receipt formatting accepts the snapshot without changing paid receipt behavior', async () => {
  const f = fixture();
  const snapshot = buildSnapshotEmailParts(await loadPlanSnapshot(f.session, options(f)));
  const payment = { amount: 30, method: 'Card', date: '2026-10-25T12:00:00Z', customerEmail: 'customer@example.test' };
  const receipt = buildReceiptEmail(f.session, payment, null, 'https://example.test', { unpaid: true, snapshotHtml: snapshot.html });
  const merchant = buildMerchantNotificationEmail(f.session, payment, null, 'https://example.test', { unpaid: true, snapshotHtml: snapshot.html });
  assert.ok(receipt.html.includes('Book equipment'));
  assert.ok(merchant.html.includes('Follow up on removed item'));
  assert.ok(receipt.html.includes('Open Plan &amp; Pay'));
  const paid = buildReceiptEmail(f.session, payment, null, 'https://example.test', { sessionData: f.data, itemRecords: [f.record] });
  assert.ok(paid.subject.includes('Payment Receipt'));
  assert.ok(paid.html.includes('Amount Paid'));
  assert.ok(paid.html.includes('Premium'));
  assert.ok(!paid.html.includes('Plan snapshot:'));
});


test('a saved checkout sends one group email with the snapshot to the purchaser and the store, or the platform when none is set', async () => {
  const { SENDER_EMAIL } = emailConfig;
  const customer = 'customer@example.test';
  for (const [ContactEmail, expected] of [['merchant@example.test', [customer, 'merchant@example.test']], [undefined, [customer, SENDER_EMAIL]], ['not an email', [customer, SENDER_EMAIL]], ['Customer@example.test', [customer]]]) {
    const f = fixture(); const sent = []; const normal = f.fetcher;
    f.fetcher = async url => new URL(url).pathname.endsWith('/recStore')
      ? { ok: true, json: async () => ({ id: 'recStore', fields: { Name: 'Store', ContactEmail, OwnerDashboardID: 'private-dashboard' } }) } : normal(url);
    const result = await handler('send-checkout-confirmation', f, sent)({ sessionId: 'recPlan', customerEmail: customer, customerName: 'Pat', amountDue: 30, unpaid: true });
    assert.equal(sent.length, 1);
    const [message] = JSON.parse(JSON.stringify(sent));
    assert.deepEqual(message.to, expected);
    assert.deepEqual(message.replyToList.map(r => r.email), expected);
    assert.equal(message.from.email, SENDER_EMAIL);
    assert.ok(message.html.includes('Pat (customer@example.test)'));
    assert.ok(message.html.includes('Book equipment'));
    assert.ok(message.html.includes('Open Plan &amp; Pay'));
    assert.ok(message.text.includes('Confirm budget'));
    assert.ok(message.text.includes('Amount due: $30.00'));
    assert.ok(!JSON.stringify(message).includes('private-dashboard'));
    assert.deepEqual(JSON.parse(result.body), { ok: true, customerEmailed: true, storeEmailed: true });
  }
});

test('a guest’s sign-in link is emailed to the guest only, never on the group email', async () => {
  const f = fixture(); const sent = []; const normal = f.fetcher;
  f.fetcher = async (url, options) => url.includes('Magic%20Links') ? { ok: true, json: async () => ({}) } : normal(url, options);
  await handler('send-checkout-confirmation', f, sent)({ sessionId: 'recPlan', customerEmail: 'customer@example.test', signInChannelId: 'channel' });
  assert.equal(sent.length, 2);
  assert.equal(sent[0].to.length, 2);
  assert.ok(!JSON.stringify(sent[0]).includes('auth-confirm'));
  assert.equal(sent[1].to, 'customer@example.test');
  assert.ok(sent[1].html.includes('auth-confirm?token='));
});

test('a failed confirmation is reported', async () => {
  const f = fixture();
  const result = await handler('send-checkout-confirmation', f, [], {}, { sendMail: async () => { throw new Error('Rejected'); } })({ sessionId: 'recPlan', customerEmail: 'customer@example.test' });
  assert.deepEqual(JSON.parse(result.body), { ok: false, customerEmailed: false, storeEmailed: false });
});


test('subtasks inherit their parent item and duplicate records do not inflate task totals', async () => {
  const f = fixture();
  f.tasks.push({ id: 'child', fields: { ProjectId: ['recPlan'], ParentTask: ['one'], Name: 'Check chair delivery' } });
  f.tasks.push(f.tasks[0]);
  const snapshot = await loadPlanSnapshot(f.session, options(f));
  assert.equal(snapshot.tasks.length, 5);
  assert.ok(snapshot.items[0].tasks.some(task => task.id === 'child'));
  assert.ok(!snapshot.planTasks.some(task => task.id === 'child'));
});

test('saved public item versions are read using their store and approved visibility', async () => {
  const f = fixture();
  f.data.lockedInItems.recVenue.variationId = 7;
  f.session.fields['Items with Variations'] = JSON.stringify(f.data);
  let checked = false;
  const context = vm.createContext({
    module: { exports: {} }, exports: {}, process: { env: {} }, URLSearchParams, Buffer,
    require: name => {
      if (name === 'node-fetch') return f.fetcher;
      if (name === './checkout-emails') return require('../netlify/functions/utils/checkout-emails');
      if (name === '@netlify/database') return { getDatabase: () => ({ pool: { query: async (sql, params) => {
        checked = true;
        assert.ok(sql.includes('p.store_id = $2'));
        assert.ok(sql.includes("v.status = 'approved'"));
        assert.equal(params[1], 'recStore');
        assert.equal(params[0][0], 7);
        return { rows: [{ id: 7, catalog_item_id: 'recVenue', name: 'Approved version' }] };
      } } }) };
      throw new Error('Unexpected snapshot dependency');
    }
  });
  vm.runInContext(fs.readFileSync('netlify/functions/utils/plan-snapshot-email.js', 'utf8'), context);
  const snapshot = await context.module.exports.loadPlanSnapshot(f.session, { fetcher: f.fetcher });
  assert.equal(checked, true);
  assert.equal(snapshot.items[0].name, 'Approved version');
});

test('a guest invitation says when, where and what it costs, and asks for one thing', async () => {
  const { buildGuestInviteEmail } = await import('../netlify/functions/utils/guest-invite-email.mjs');
  const plan = data => ({ id: 'recPlan', fields: { Name: 'Garden <party>', Date: '2027-06-05', Goals: 'Come as you are', 'Items with Variations': JSON.stringify({ eventDetails: { startTime: '5:00 PM' }, ...data }) } });
  const link = 'https://example.test/?session=recPlan&invite_token=t&view=present';
  const items = [{ id: 'recA', status: 'Included', name: 'Rose garden', place: '1 Main St' }, { id: 'recB', status: 'Included', name: 'Security team', place: 'Back gate' }];
  const page = { join: 'ticket', items: { recA: 'location', recB: 'behind' }, tickets: { general: { price: 50, onSale: true }, vip: { name: 'VIP', price: 120.5 } } };
  const ticket = buildGuestInviteEmail({ plan: plan({ guestPage: page }), items, senderName: 'Ana', link });
  assert.match(ticket.text, /When: Saturday, June 5, 2027 at 5:00 PM\nWhere: Rose garden, 1 Main St\nTickets: \$50 – \$120\.50 per person/);
  assert.match(ticket.text, /Get tickets: https/);
  assert.doesNotMatch(ticket.text + ticket.html, /Security|Back gate/);
  assert.ok(ticket.html.includes('Garden &lt;party&gt;'));
  assert.match(buildGuestInviteEmail({ plan: plan({}), senderName: 'Ana', link, rsvpsOpen: true }).text, /RSVP: https/);
  assert.match(buildGuestInviteEmail({ plan: plan({}), senderName: 'Ana', link }).text, /See your invitation: https/);
  // Answering takes one press, except yes on a ticketed event.
  const answers = { yes: 'https://example.test/?rsvp=yes', maybe: 'https://example.test/?rsvp=maybe', no: 'https://example.test/?rsvp=no' };
  const free = buildGuestInviteEmail({ plan: plan({}), senderName: 'Ana', link, rsvpsOpen: true, answers });
  assert.match(free.text, /Are you going\?\nYes: \S+rsvp=yes\nMaybe: \S+\nNo: \S+\n\nSee your invitation: https/);
  assert.ok(free.html.includes('rsvp=maybe'));
  const paid = buildGuestInviteEmail({ plan: plan({ guestPage: page }), items, senderName: 'Ana', link, rsvpsOpen: true, answers }).text;
  assert.match(paid, /Get tickets: https/);
  assert.doesNotMatch(paid, /rsvp=yes/);
  assert.doesNotMatch(buildGuestInviteEmail({ plan: plan({}), senderName: 'Ana', link, answers }).text, /rsvp=/);
});

/** A chat: Recipient asked, a third person is on the plan, and Actor has just answered. */
function withChat(f, { starter = 'recRecipient', extra = [] } = {}) {
  const normal = f.fetcher;
  const chat = (id, fields) => ({ id, createdTime: new Date().toISOString(), fields: { Content: id, SessionID: ['recPlan'], SenderName: 'Owner', ...fields } });
  const messages = [chat('recRoot', { SenderID: starter }), chat('recReply', { SenderID: 'recActor', ParentMessageID: 'recRoot', Content: 'Yes\n<b>6pm</b>' }), ...extra.map(([id, fields]) => chat(id, fields))];
  f.fetcher = async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith('/Messages')) return response({ records: messages.filter(m => searchParams.get('filterByFormula').includes(`'${m.fields.ParentMessageID}'`)) });
    if (pathname.includes('/Messages/')) return response(messages.find(m => m.id === pathname.split('/').at(-1)));
    const result = await normal(url, init);
    if (!pathname.endsWith('/Users')) return result;
    const { records } = await result.json();
    return response({ records: [...records, { id: 'recThird', fields: { Email: 'third@example.test', NotificationFrequency: 'Real-Time' } }] });
  };
  return f;
}

test('a reply is emailed to the people in that chat, not to everyone on the plan, and without the plan summary', async () => {
  let sent = [];
  await handler('send-email-notification', withChat(fixture()), sent)({ recordId: 'recReply', reply: true });
  assert.deepEqual(sent.map(m => m.to), ['recipient@example.test']);
  assert.match(sent[0].subject, /^New reply/);
  assert.match(sent[0].html, /Yes<br>&lt;b&gt;6pm/);
  assert.doesNotMatch(sent[0].html, /Book equipment/);
  assert.equal(sent[0].replyTo, undefined); // replies by email are not set up here
  // Someone who answered further down is in the chat too.
  sent = [];
  await handler('send-email-notification', withChat(fixture(), { extra: [['recOther', { SenderID: 'recThird', ParentMessageID: 'recRoot' }]] }), sent)({ recordId: 'recReply', reply: true });
  assert.deepEqual(sent.map(m => m.to).sort(), ['recipient@example.test', 'third@example.test']);
  // The store's default chat email hears it when its team is in the chat.
  sent = [];
  await handler('send-email-notification', withChat(fixture(), { extra: [['recTeam', { SenderID: 'store-team-recStore', ParentMessageID: 'recRoot' }]] }), sent, {}, { defaultChatEmail: 'team@store.test' })({ recordId: 'recReply', reply: true });
  assert.deepEqual(sent.map(m => m.to), ['recipient@example.test', 'team@store.test']);
  // Callers that don't say it is a reply (comments on items) still reach everyone, as before.
  sent = [];
  await handler('send-email-notification', withChat(fixture()), sent)({ recordId: 'recReply' });
  assert.deepEqual(sent.map(m => m.to), ['recipient@example.test', 'third@example.test']);
});

test('someone who gets chats as texts is not emailed them too, and counts as reached', async () => {
  const mailed = async options => {
    const sent = [];
    await handler('send-email-notification', withMessage(fixture(), { SenderID: 'guest-1', SenderName: 'Visitor' }), sent, {}, { defaultChatEmail: 'team@store.test', ...options })({ recordId: 'recMessage' });
    return sent.map(m => m.to).sort();
  };
  const everyone = await mailed({});
  assert.equal(everyone.length, 2);
  const ids = ['recActor', 'recRecipient', 'recThird'];
  assert.deepEqual(await mailed({ texted: ids }), [], 'the store is not told when someone was');
  const some = await mailed({ texted: ['recRecipient'] });
  assert.deepEqual(some, everyone.filter(to => to !== 'recipient@example.test'));
});

test('a mention reaches someone who gets the rest in a digest right away, and says so', async () => {
  for (const [Content, expected] of [['@Recipient, can you?', 1], ['Can anyone?', 0]]) {
    const f = withMessage(fixture(), { Content });
    const normal = f.fetcher, sent = [];
    f.fetcher = async (url, init) => {
      const result = await normal(url, init);
      if (!new URL(url).pathname.endsWith('/Users')) return result;
      const { records } = await result.json();
      return response({ records: records.map(user => ({ ...user, fields: { ...user.fields, NotificationFrequency: undefined } })) });
    };
    await handler('send-email-notification', f, sent)({ recordId: 'recMessage' });
    assert.equal(sent.length, expected);
    if (expected) assert.match(sent[0].subject, /mentioned you in/);
  }
});

test('chat emails say what was written, not how the app stores it', () => {
  const { messageText } = require('../netlify/functions/utils/message-text');
  assert.equal(messageText('[PLAN_COMMENT:item:manual-1] [CHAT_TASK:recTask] Bring [two] chairs'), 'Bring [two] chairs');
  assert.equal(messageText('[IDEA] Kayaks'), 'Kayaks');
  assert.equal(messageText('Look[ATTACHMENTS:[{"url":"https://x.test/[1].png"},{"url":"b"}]]'), 'Look\n📎 2 attachments');
  assert.equal(messageText('[ATTACHMENTS:broken'), '[ATTACHMENTS:broken');
});
