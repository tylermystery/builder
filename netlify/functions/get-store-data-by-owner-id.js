// In: netlify/functions/get-store-data-by-owner-id.js
// Action: REPLACE THE ENTIRE FILE with this code.

const fetch = require('node-fetch');
const jwt = require('jsonwebtoken');
const { AIRTABLE_PAT, BASE_ID } = process.env;

const isRecordId = value => typeof value === 'string' && /^rec[A-Za-z0-9]{14}$/.test(value);

// The signed-in app user's record id from the Bearer JWT, or null.
function requestUserId(event) {
    const headers = event.headers || {};
    const header = headers.authorization || headers.Authorization || '';
    if (!header.startsWith('Bearer ') || !process.env.JWT_SECRET) return null;
    try {
        const payload = jwt.verify(header.slice(7), process.env.JWT_SECRET);
        return isRecordId(payload?.userId) ? payload.userId : null;
    } catch {
        return null;
    }
}

const STORES_TABLE = 'Stores';
const ITEMS_TABLE = 'tblUA4uuS8IYlhKpD';

async function fetchItems(storeRecord) {
    const itemIds = (storeRecord.fields.Items || []).filter(isRecordId);
    const records = [];
    // Airtable formulas get long quickly; fetch in chunks.
    for (let i = 0; i < itemIds.length; i += 50) {
        const itemsFormula = `OR(${itemIds.slice(i, i + 50).map(itemId => `RECORD_ID()='${itemId}'`).join(',')})`;
        let offset;
        do {
            const itemsUrl = `https://api.airtable.com/v0/${BASE_ID}/${ITEMS_TABLE}?filterByFormula=${encodeURIComponent(itemsFormula)}${offset ? `&offset=${offset}` : ''}`;
            const itemsResponse = await fetch(itemsUrl, { headers: { 'Authorization': `Bearer ${AIRTABLE_PAT}` } });
            if (!itemsResponse.ok) {
                console.warn(`Could not fetch items for store ${storeRecord.id}`);
                return records;
            }
            const itemsData = await itemsResponse.json();
            records.push(...(itemsData.records || []));
            offset = itemsData.offset;
        } while (offset);
    }
    return records;
}

exports.handler = async (event) => {
    // queryStringParameters can be null when no query string is present, and a
    // malformed percent-encoded value (e.g. an OwnerDashboardID containing a raw
    // '%') can cause the runtime to drop the parameter entirely. Guard for both
    // so we fail with a clear message instead of throwing on a null destructure.
    const id = event.queryStringParameters && event.queryStringParameters.id;
    // Publishers can also open a store's dashboard by its record id (?storeId=),
    // so stores without an OwnerDashboardID still get their own dashboard. This
    // path requires the signed-in user to be in the store's PublishPermission.
    const storeId = event.queryStringParameters && event.queryStringParameters.storeId;
    if (!id && storeId) {
        if (!isRecordId(storeId)) return { statusCode: 400, body: JSON.stringify({ error: 'Invalid store ID.' }) };
        const userId = requestUserId(event);
        if (!userId) return { statusCode: 401, body: JSON.stringify({ error: 'Sign in as a publisher for this store to open its dashboard.' }) };
        try {
            const storeResponse = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${STORES_TABLE}/${storeId}`, { headers: { 'Authorization': `Bearer ${AIRTABLE_PAT}` } });
            if (!storeResponse.ok) return { statusCode: 404, body: JSON.stringify({ error: 'Store not found.' }) };
            const storeRecord = await storeResponse.json();
            const publishers = Array.isArray(storeRecord.fields?.PublishPermission) ? storeRecord.fields.PublishPermission : [];
            if (!publishers.includes(userId)) return { statusCode: 403, body: JSON.stringify({ error: 'Only this store’s publishers can open its dashboard.' }) };
            return { statusCode: 200, body: JSON.stringify({ store: storeRecord, items: await fetchItems(storeRecord) }) };
        } catch (error) {
            console.error('Error in get-store-data-by-owner-id (storeId):', error);
            return { statusCode: 500, body: JSON.stringify({ error: error.message }) };
        }
    }
    console.log('get-store-data-by-owner-id invoked. Raw query:', event.rawQuery || event.queryStringParameters, '| Parsed id:', id);

    if (!id) {
        console.warn('get-store-data-by-owner-id: missing or unparseable dashboard ID.');
        return { statusCode: 400, body: JSON.stringify({ error: 'Missing dashboard ID.' }) };
    }

    try {
        // 1. Find the Store record using the OwnerDashboardID.
        // Escape single quotes so IDs containing them don't break the formula.
        const safeId = String(id).replace(/'/g, "\\'");
        const storeFormula = `({OwnerDashboardID} = '${safeId}')`;
        const storeUrl = `https://api.airtable.com/v0/${BASE_ID}/${STORES_TABLE}?filterByFormula=${encodeURIComponent(storeFormula)}`;
        
        const storeResponse = await fetch(storeUrl, { headers: { 'Authorization': `Bearer ${AIRTABLE_PAT}` } });
        const storeData = await storeResponse.json();

        if (!storeData.records || storeData.records.length === 0) {
            console.warn(`get-store-data-by-owner-id: no store matched OwnerDashboardID '${id}'.`);
            return { statusCode: 404, body: JSON.stringify({ error: 'Store not found for this ID.' }) };
        }
        
        const storeRecord = storeData.records[0];
        const itemRecords = await fetchItems(storeRecord);

        // 3. Return all the data together
        return {
            statusCode: 200,
            body: JSON.stringify({
                store: storeRecord,
                items: itemRecords
            }),
        };
    } catch (error) {
        console.error('Error in get-store-data-by-owner-id:', error);
        return { statusCode: 500, body: JSON.stringify({ error: error.message }) };
    }
};
