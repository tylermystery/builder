// The public index of WTFun, readable without JavaScript:
//   /site-index  a page for people and search engines
//   /llms.txt    the same content as Markdown, for AI assistants
import { escapeHtml } from './business-pages.mjs';
import { SITE_SUMMARY, SITE_URL, groupByShop, loadPublicIndex } from './utils/public-index.mjs';

const path = url => url.slice(SITE_URL.length);

export function renderSiteIndex(index) {
    const e = escapeHtml;
    const { groups, other } = groupByShop(index);
    const list = items => `<ul>${items.map(item => `<li><a href="${e(path(item.url))}">${e(item.name)}</a>${item.description ? `<p>${e(item.description)}</p>` : ''}</li>`).join('')}</ul>`;
    const schema = {
        '@context': 'https://schema.org', '@type': 'CollectionPage', name: 'WTFun site index', url: `${SITE_URL}/site-index`,
        description: SITE_SUMMARY, isPartOf: { '@id': `${SITE_URL}/#website` },
        mainEntity: { '@type': 'ItemList', itemListElement: index.shops.map((shop, i) => ({ '@type': 'ListItem', position: i + 1, name: shop.name, url: shop.url })) },
    };
    return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Site Index: Local Shops, Experiences &amp; Creative Offerings | WTFun</title><meta name="description" content="Every shop, experience and creative offering on WTFun, all in one place. Find something fun and local to do together.">
<link rel="canonical" href="${SITE_URL}/site-index"><meta name="robots" content="index, follow"><link rel="icon" type="image/svg+xml" href="/favicon.svg">
<meta property="og:type" content="website"><meta property="og:title" content="Everything on WTFun"><meta property="og:description" content="${e(SITE_SUMMARY)}"><meta property="og:url" content="${SITE_URL}/site-index"><meta property="og:site_name" content="WTFun">
<script src="/theme.js"></script><link rel="stylesheet" href="/css/business-pages.css">
<style>.site-index h1{font-size:clamp(2.8rem,6vw,5rem)}.site-index .group{padding:45px 0;border-bottom:1px solid var(--line)}.site-index .group:last-child{border:0}.site-index h2{font-size:clamp(1.8rem,3vw,2.6rem);margin:0 0 24px}.site-index ul{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(min(280px,100%),1fr));gap:24px 40px}.site-index li{overflow-wrap:anywhere}.site-index li a{font-weight:700}.site-index li p{margin:4px 0 0;font-size:.92rem}</style>
<script type="application/ld+json">${JSON.stringify(schema).replace(/</g, '\\u003c')}</script></head>
<body class="site-index"><a class="skip" href="#main">Skip to content</a>
<header><a class="platform" href="/">WTFun<span>Independent businesses. Shared possibilities.</span></a><a href="/shops/">Explore businesses</a></header>
<main id="main"><section class="intro"><h1>Everything on WTFun</h1><p class="description">${e(SITE_SUMMARY)}</p></section>
${groups.map(shop => `<section class="group"><h2><a href="${e(path(shop.url))}">${e(shop.name)}</a></h2>${shop.items.length ? list(shop.items) : '<p>Visit the shop page to learn more.</p>'}</section>`).join('\n')}
${other.length ? `<section class="group"><h2>More on WTFun</h2>${list(other)}</section>` : ''}
</main><footer><a class="platform" href="/">WTFun</a><nav style="display:flex;gap:16px;flex-wrap:wrap;"><a href="/shops/">All businesses</a><a href="/start-a-plan.html">Start a plan</a><a href="/partner">Partner with us</a></nav></footer><div class="theme-picker-foot" data-theme-picker></div></body></html>`;
}

export function renderLlmsText(index) {
    const { groups, other } = groupByShop(index);
    const line = ({ name, url, description }) => `- [${name.replace(/[[\]]/g, '')}](${url})${description ? `: ${description}` : ''}`;
    const section = (title, items) => items.length ? `\n## ${title}\n\n${items.map(line).join('\n')}\n` : '';
    return `# WTFun

> ${SITE_SUMMARY}

Visitors browse shops, choose activities, venues, food and creative services, and combine them into a shared plan that their group can discuss and vote on. Independent businesses can list their own offerings.
${section('Main pages', [
        { name: 'Home', url: `${SITE_URL}/`, description: 'Browse offerings and build a plan' },
        { name: 'Site index', url: `${SITE_URL}/site-index`, description: 'Every shop and offering on one page' },
        { name: 'Start a plan', url: `${SITE_URL}/start-a-plan.html`, description: 'Describe an idea and get planning' },
        { name: 'Partner with us', url: `${SITE_URL}/partner`, description: 'How local businesses list on WTFun' },
    ])}${section('Shops', index.shops)}${groups.map(shop => section(`Offered by ${shop.name}`, shop.items)).join('')}${section('More on WTFun', other)}`;
}

export default async function handler(request) {
    if (!['GET', 'HEAD'].includes(request.method)) return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
    const url = new URL(request.url);
    const isText = url.pathname === '/llms.txt';
    try {
        const index = await loadPublicIndex(url);
        return new Response(request.method === 'HEAD' ? null : isText ? renderLlmsText(index) : renderSiteIndex(index), {
            headers: {
                'Content-Type': `text/${isText ? 'plain' : 'html'}; charset=utf-8`,
                'Cache-Control': 'public, max-age=0, must-revalidate',
                'Netlify-CDN-Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400',
                'X-Content-Type-Options': 'nosniff',
            },
        });
    } catch (error) {
        console.error('[site-index] Could not be built:', error.message);
        return new Response(request.method === 'HEAD' ? null : 'The site index is temporarily unavailable. Please try again shortly.', {
            status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '300' },
        });
    }
}

export const config = { path: ['/site-index', '/llms.txt'] };
