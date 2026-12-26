// Names every public shop and offering in the homepage's own HTML, so search
// engines and AI assistants that only read "/" can see what WTFun has. Runs at
// build time (from build.js); visitors get it as a collapsed list in the footer.
import { escapeHtml } from '../netlify/functions/business-pages.mjs';
import { SITE_URL, groupByShop } from '../netlify/functions/utils/public-index.mjs';

const BLOCK = /(<!-- home-directory:start -->)[\s\S]*?(<!-- home-directory:end -->)/;

export function renderHomeDirectory(index) {
    const { groups, other } = groupByShop(index);
    const link = ({ url, name }) => `<a href="${escapeHtml(url.slice(SITE_URL.length))}">${escapeHtml(name)}</a>`;
    const list = items => items.length ? `<ul>${items.map(item => `<li>${link(item)}</li>`).join('')}</ul>` : '';
    return [
        ...groups.map(shop => `<section><h3>${link(shop)}</h3>${list(shop.items)}</section>`),
        ...(other.length ? [`<section><h3>More on WTFun</h3>${list(other)}</section>`] : []),
    ].join('\n');
}

export function fillHomeDirectory(html, index) {
    if (!BLOCK.test(html)) throw new Error('The homepage has no directory placeholder');
    if (!index.shops.length || !index.items.length) throw new Error('No public shops or items were found');
    return html.replace(BLOCK, (_match, start, end) => `${start}\n${renderHomeDirectory(index)}\n${end}`);
}
