// /sitemap.xml: every public page, shop and item, for search engines. Items that belong to a
// brand with its own website are listed there instead, at /sitemap-activities.xml, because
// each page names that address as the one to index (utils/shareBrand.mjs).
import { escapeHtml } from './business-pages.mjs';
import { SITE_URL, loadPublicIndex } from './utils/public-index.mjs';
import brands from './utils/brands.js';
import { WTFUN } from '../../utils/shareBrand.mjs';

const PAGES = ['/', '/site-index', '/shops/', '/start-a-plan.html', '/partner', '/privacy-policy.html', '/terms-of-service.html', '/text-updates.html', '/delivery', '/deliver-with-us', '/providers', '/work-with-us'];

export function renderSitemap({ shops, items }, storeId = null) {
    const urls = storeId
        ? items.filter(({ brand }) => brand?.storeId === storeId).map(({ url, brand }) => brand.siteUrl + url.slice(SITE_URL.length))
        : [...PAGES.map(path => SITE_URL + path), ...shops.map(shop => shop.url), ...items.filter(({ brand = WTFUN }) => brand === WTFUN).map(item => item.url)];
    // No <lastmod>: real edit times are not known here, and search engines stop
    // trusting a sitemap that claims every page changed today.
    return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${[...new Set(urls)].map(url => `  <url><loc>${escapeHtml(url)}</loc></url>`).join('\n')}
</urlset>
`;
}

export default async function handler(request) {
    if (!['GET', 'HEAD'].includes(request.method)) return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
    try {
        const url = new URL(request.url);
        const brand = brands.BRANDS.find(({ host, slug }) => host === url.host || slug === url.searchParams.get('brand'));
        const xml = renderSitemap(await loadPublicIndex(url), brand?.storeId);
        return new Response(request.method === 'HEAD' ? null : xml, {
            headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600' },
        });
    } catch (error) {
        console.error('[sitemap] Could not be built:', error.message);
        // 503 tells search engines to keep the sitemap they have and come back.
        return new Response('Sitemap temporarily unavailable', { status: 503, headers: { 'Cache-Control': 'no-store', 'Retry-After': '300' } });
    }
}
