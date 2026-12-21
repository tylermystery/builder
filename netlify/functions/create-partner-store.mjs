// In: netlify/functions/create-partner-store.mjs
// Creates or claims a draft store for a partner from website ingestion / preview.
// Sets OwnerDashboardID and grants PublishPermission to signed-in user.

import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';

const isRecordId = value => typeof value === 'string' && /^rec[A-Za-z0-9]{14}$/.test(value);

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

export async function handler(event) {
    if (event.httpMethod !== 'POST') {
        return { statusCode: 405, headers: { Allow: 'POST' }, body: JSON.stringify({ error: 'Method Not Allowed' }) };
    }

    try {
        const body = JSON.parse(event.body || '{}');
        const name = cleanText(body.name, 120);
        const description = cleanText(body.description, 5000);
        const websiteUrl = cleanText(body.websiteUrl, 500);
        const location = cleanText(body.location, 200);
        const contactEmail = cleanText(body.contactEmail, 200);

        if (!name) {
            return {
                statusCode: 400,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ error: 'Store name is required.' }),
            };
        }

        const userId = requestUserId(event);

        // Check if a store with this name already exists
        const params = new URLSearchParams({ maxRecords: '1', filterByFormula: `LOWER({Name})='${formulaValue(name.toLowerCase())}'` });
        for (const f of ['Name', 'OwnerDashboardID', 'PublishPermission']) params.append('fields[]', f);

        const existing = await airtable(`Stores?${params}`).catch(() => null);
        if (existing?.records?.length > 0) {
            const store = existing.records[0];
            let dashboardId = store.fields?.OwnerDashboardID;

            // If the store lacks an OwnerDashboardID, assign one now
            if (!dashboardId) {
                dashboardId = `dash_${crypto.randomBytes(12).toString('hex')}`;
                await airtable(`Stores/${store.id}`, {
                    method: 'PATCH',
                    body: JSON.stringify({ typecast: true, fields: { OwnerDashboardID: dashboardId } }),
                });
            }

            // If user is signed in and not yet in PublishPermission, append them
            if (userId) {
                const publishers = Array.isArray(store.fields?.PublishPermission) ? store.fields.PublishPermission : [];
                if (!publishers.includes(userId)) {
                    await airtable(`Stores/${store.id}`, {
                        method: 'PATCH',
                        body: JSON.stringify({ typecast: true, fields: { PublishPermission: [...publishers, userId] } }),
                    });
                }
            }

            return {
                statusCode: 200,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    ok: true,
                    isExisting: true,
                    storeId: store.id,
                    dashboardId,
                    storeName: store.fields?.Name || name,
                    dashboardUrl: `/store-dashboard.html?id=${encodeURIComponent(dashboardId)}`,
                    storeUrl: `/?shopId=${encodeURIComponent(store.id)}`,
                }),
            };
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

        return {
            statusCode: 200,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                ok: true,
                storeId: created.id,
                dashboardId: ownerDashboardId,
                storeName: name,
                dashboardUrl: `/store-dashboard.html?id=${encodeURIComponent(ownerDashboardId)}`,
                storeUrl: `/?shopId=${encodeURIComponent(created.id)}`,
            }),
        };
    } catch (error) {
        console.error('[create-partner-store] Error:', error);
        return {
            statusCode: error.status || 500,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ error: error.message || 'Failed to create partner store.' }),
        };
    }
}
