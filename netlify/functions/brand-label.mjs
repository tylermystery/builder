// The name a brand's website gives its shop: the store dashboard's "Shop type label".
// GET /api/brand-label?brand=<slug> → { label } ('' when unset). Cached for a few minutes.
import brands from './utils/brands.js';
import { firstLabel } from '../../utils/shopLabel.mjs';

export default async function handler(request) {
    const brand = brands.brandBySlug(new URL(request.url).searchParams.get('brand'));
    if (!brand) return Response.json({ error: 'Unknown brand' }, { status: 404 });
    try {
        const { AIRTABLE_PAT, BASE_ID } = process.env;
        const response = await fetch(`https://api.airtable.com/v0/${BASE_ID}/Stores/${brand.storeId}`, {
            headers: { Authorization: `Bearer ${AIRTABLE_PAT}` },
            signal: AbortSignal.timeout(8000)
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const { fields } = await response.json();
        return Response.json({ label: firstLabel(fields?.['Shop Type Label']) }, { headers: {
            'Cache-Control': 'public, max-age=0, must-revalidate',
            'Netlify-CDN-Cache-Control': 'public, durable, s-maxage=300, stale-while-revalidate=86400',
            'Netlify-Vary': 'query=brand'
        } });
    } catch (error) {
        console.error('[brand-label] Could not read the store:', error.message);
        return Response.json({ error: 'The label is unavailable right now' }, { status: 502, headers: { 'Cache-Control': 'no-store' } });
    }
}

export const config = { path: '/api/brand-label', method: 'GET' };
