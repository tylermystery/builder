// /api/create-partner-store: a store for a business added on the partner page.
//
// A new business gets its own store, with the signed-in person as its publisher.
// When the store already exists only its publishers get its dashboard link; anyone
// else who is signed in files a request (see store-publishers.mjs).
//
// `export default` rather than `handler`, because only those can use the database.
import crypto from 'node:crypto';
import { getDatabase } from '@netlify/database';
import { directoryAccess, publisherEmail, requestUser } from './utils/wtf-directory.mjs';
import { publisherIds, requestStoreAccess } from './utils/store-publishers.mjs';

const json = (status, data, headers = {}) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store', ...headers } });

async function airtable(path, init = {}) {
    const { AIRTABLE_PAT, BASE_ID } = process.env;
    if (!AIRTABLE_PAT || !BASE_ID) throw Object.assign(new Error('Store configuration unavailable'), { status: 503 });
    const response = await fetch(`https://api.airtable.com/v0/${BASE_ID}/${path}`, {
        ...init,
        headers: {
            Authorization: `Bearer ${AIRTABLE_PAT}`,
            ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        },
        signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) {
        const errorText = await response.text();
        console.error('[create-partner-store] Airtable error:', response.status, errorText);
        throw Object.assign(new Error(`Airtable request failed (${response.status})`), { status: response.status === 404 ? 404 : 502 });
    }
    return response.json();
}

const formulaValue = value => String(value || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
const cleanText = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

const ACCESS_MESSAGES = {
    'sign-in': 'This business already has a store. Sign in, then add it here again to ask for access.',
    pending: 'This business already has a store, so your request to publish for it was sent. You get access once a publisher approves it.',
    declined: 'This business already has a store, and your request to publish for it was declined.',
    unavailable: 'This business already has a store. Ask for access on the live site.',
};

// What someone who doesn't publish for an existing store gets: never its dashboard link.
async function askForAccess(request, store, user, getPool) {
    let access = 'sign-in';
    if (user && directoryAccess(new URL(request.url)) === 'read-only') access = 'unavailable';
    else if (user) access = await requestStoreAccess(getPool(), { storeId: store.id, storeName: store.fields?.Name || '', user, email: await publisherEmail(user) });
    return json(200, {
        ok: true, isExisting: true, access, message: ACCESS_MESSAGES[access], storeId: store.id,
        storeName: store.fields?.Name || '', storeUrl: `/?shopId=${encodeURIComponent(store.id)}`,
    });
}

export const createPartnerStoreHandler = ({ getPool = () => getDatabase().pool } = {}) => async request => {
    if (request.method !== 'POST') return json(405, { error: 'Method Not Allowed' }, { Allow: 'POST' });

    try {
        const body = await request.json().catch(() => null) || {};
        const name = cleanText(body.name, 120);
        const description = cleanText(body.description, 5000);
        const websiteUrl = cleanText(body.websiteUrl, 500);
        const location = cleanText(body.location, 200);
        const contactEmail = cleanText(body.contactEmail, 200);

        if (!name) {
            return json(400, { error: 'Store name is required.' });
        }

        const user = requestUser(request);
        const userId = user?.userId || null;

        // Check if a store with this name already exists
        const params = new URLSearchParams({ maxRecords: '1', filterByFormula: `LOWER({Name})='${formulaValue(name.toLowerCase())}'` });
        for (const f of ['Name', 'OwnerDashboardID', 'PublishPermission']) params.append('fields[]', f);

        const existing = await airtable(`Stores?${params}`).catch(() => null);
        if (existing?.records?.length > 0) {
            const store = existing.records[0];
            if (!userId || !publisherIds(store).includes(userId)) return await askForAccess(request, store, user, getPool);
            let dashboardId = store.fields?.OwnerDashboardID;

            // If the store lacks an OwnerDashboardID, assign one now
            if (!dashboardId) {
                dashboardId = `dash_${crypto.randomBytes(12).toString('hex')}`;
                await airtable(`Stores/${store.id}`, {
                    method: 'PATCH',
                    body: JSON.stringify({ typecast: true, fields: { OwnerDashboardID: dashboardId } }),
                });
            }

            return json(200, {
                ok: true,
                isExisting: true,
                storeId: store.id,
                dashboardId,
                storeName: store.fields?.Name || name,
                dashboardUrl: `/store-dashboard.html?id=${encodeURIComponent(dashboardId)}`,
                storeUrl: `/?shopId=${encodeURIComponent(store.id)}`,
            });
        }

        // Generate a new secure dashboard ID
        const ownerDashboardId = `dash_${crypto.randomBytes(12).toString('hex')}`;

        const storeDetails = {
            websiteUrl: websiteUrl || '',
            contact: { supportEmail: contactEmail || '' },
        };

        const fields = {
            Name: name,
            Description: description || '',
            OwnerDashboardID: ownerDashboardId,
            'Location or service area': location || '',
            'Shop Type': 'Events',
            'Store Details json': JSON.stringify(storeDetails),
        };

        if (userId) {
            fields.PublishPermission = [userId];
        }

        const created = await airtable('Stores', {
            method: 'POST',
            body: JSON.stringify({ typecast: true, fields }),
        });

        if (!created?.id) {
            throw new Error('Failed to create store record');
        }

        return json(200, {
                ok: true,
                storeId: created.id,
                dashboardId: ownerDashboardId,
                storeName: name,
                dashboardUrl: `/store-dashboard.html?id=${encodeURIComponent(ownerDashboardId)}`,
                storeUrl: `/?shopId=${encodeURIComponent(created.id)}`,
            });
    } catch (error) {
        console.error('[create-partner-store] Error:', error);
        return json(error.status || 500, { error: error.status ? error.message : 'Failed to create partner store.' });
    }
};

export default createPartnerStoreHandler();
