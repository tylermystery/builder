import test from 'node:test';
import assert from 'node:assert/strict';
import { handler } from '../netlify/functions/create-partner-store.mjs';

test('create-partner-store validates request method and required name', async () => {
    const getRes = await handler({ httpMethod: 'GET' });
    assert.equal(getRes.statusCode, 405);

    const emptyRes = await handler({ httpMethod: 'POST', body: JSON.stringify({ name: '' }) });
    assert.equal(emptyRes.statusCode, 400);
});

test('create-partner-store creates store and returns storeId, dashboardId and URLs', async t => {
    const realFetch = globalThis.fetch;
    t.after(() => { globalThis.fetch = realFetch; });

    let createdRecord = null;
    globalThis.fetch = async (url, init = {}) => {
        const strUrl = String(url);
        if (strUrl.includes('/Stores?')) {
            // Not existing
            return Response.json({ records: [] });
        }
        if (strUrl.endsWith('/Stores') && init.method === 'POST') {
            const parsed = JSON.parse(init.body);
            createdRecord = {
                id: 'recNewStore123456',
                fields: parsed.fields,
            };
            return Response.json(createdRecord);
        }
        return new Response('Not Found', { status: 404 });
    };

    const previousPat = process.env.AIRTABLE_PAT;
    const previousBase = process.env.BASE_ID;
    process.env.AIRTABLE_PAT = 'test-pat';
    process.env.BASE_ID = 'test-base';
    t.after(() => {
        if (previousPat === undefined) delete process.env.AIRTABLE_PAT; else process.env.AIRTABLE_PAT = previousPat;
        if (previousBase === undefined) delete process.env.BASE_ID; else process.env.BASE_ID = previousBase;
    });

    const res = await handler({
        httpMethod: 'POST',
        body: JSON.stringify({
            name: 'Seattle Puzzle Adventures',
            description: 'Immersive urban quests.',
            websiteUrl: 'https://seattlepuzzle.test',
            location: 'Seattle, WA',
            contactEmail: 'hello@seattlepuzzle.test',
        }),
    });

    assert.equal(res.statusCode, 200);
    const data = JSON.parse(res.body);
    assert.equal(data.ok, true);
    assert.equal(data.storeId, 'recNewStore123456');
    assert.ok(data.dashboardId.startsWith('dash_'));
    assert.match(data.dashboardUrl, /\/store-dashboard\.html\?id=dash_/);
    assert.match(data.storeUrl, /\/\?shopId=recNewStore123456/);

    assert.equal(createdRecord.fields.Name, 'Seattle Puzzle Adventures');
    assert.ok(createdRecord.fields.OwnerDashboardID.startsWith('dash_'));
});
