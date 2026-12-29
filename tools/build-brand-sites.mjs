// Builds each brand's website into brands/<slug>/ and writes the rules that serve it on
// the brand's own domain. Runs from build.js; to preview locally run
// `node tools/build-brand-sites.mjs` and open /brands/<slug>/.
//
// Every rule starts with a brand's hostname, so other domains (whatthefun.wtf, previews)
// are never affected by them. Links between pages are relative, so a site works both at
// its own domain and at /brands/<slug>/ on a preview.
//
// /shop and /item/* on a brand's domain are the WTFun app itself (index.html) with the
// brand's header above it, opening that brand's store. The app's files and endpoints are
// therefore served on the brand's domain too; other WTFun pages forward to whatthefun.wtf.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import brandList from '../netlify/functions/utils/brands.js';
import tylersMysteryTours from './brand-sites/tylers-mystery-tours.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const START = '# brand-domains:start';
const END = '# brand-domains:end';

export const SITES = { 'tylers-mystery-tours': tylersMysteryTours };

// The app's own rules in netlify.toml come after these, so the not-found rule below would
// hide them: each /api address is repeated for the brand's domain.
export function apiRules(toml) {
    return [...toml.matchAll(/from = "(\/(?:api|watch)\/[^"]+)"\s+to = "([^"]+)"\s+status = (\d+)/g)].map(([, from, to, status]) => [from, to, status]);
}

// Pages about WTFun as a whole, which belong to its own address.
const WTFUN_PAGES = ['/shops', '/shops/*', '/site-index', '/partner', '/partners', '/sell', '/start-a-plan.html', '/start-a-plan'];

/** Redirect rules for one brand. The first matching rule wins, so order matters. */
export function brandRules(brand, site, api = []) {
    const at = `https://${brand.host}`;
    const dir = `/brands/${brand.slug}`;
    return [
        ...brand.otherHosts.map(host => `https://${host}/* ${at}/:splat 301!`),
        ...site.redirects.map(([from, to]) => `${at}${from} ${to.startsWith('/') ? at + to : to} 301!`),
        ...site.pages.filter(page => page.path !== '404').map(page =>
            `${at}/${page.path} ${dir}/${page.path || 'index'}.html 200!`),
        `${at}/shop ${dir}/shop.html 200!`,
        `${at}/item/* ${dir}/shop.html 200!`,
        `${at}/robots.txt ${dir}/robots.txt 200!`,
        `${at}/sitemap.xml ${dir}/sitemap.xml 200!`,
        // The brand's items, listed from the live catalog.
        `${at}/sitemap-activities.xml /.netlify/functions/sitemap?brand=${brand.slug} 200!`,
        `${at}/favicon.ico ${dir}/assets/favicon.webp 200!`,
        ...WTFUN_PAGES.map(from => `${at}${from} https://whatthefun.wtf${from.replace('*', ':splat')} 302!`),
        ...api.map(([from, to, status]) => `${at}${from} ${to} ${status}`),
        // Endpoints that set their own address.
        `${at}/api/* /api/:splat 200`,
        // Images, styles and the contact form's address.
        `${at}${dir}/* ${dir}/:splat 200`,
        // Everything else that isn't a file or an endpoint. Not forced, so those still answer.
        `${at}/* ${dir}/404.html 404`,
    ];
}

/** The app's page with the brand's header above it, for the brand's own domain. */
export function shopPage(index, brand, site, css) {
    const base = `https://${brand.host}`;
    const dir = `/brands/${brand.slug}`;
    const esc = value => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
    const swap = (html, find, put) => {
        if (!find.test(html)) throw new Error(`index.html no longer has ${find}, needed for ${brand.host}/shop`);
        return html.replace(find, () => put);
    };
    const { title, description, fonts } = site.shop;
    let html = index;
    html = swap(html, /<html lang="en">/, `<html lang="en" data-app-root="/shop" data-home-store="${brand.storeId}">`);
    html = swap(html, /<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`);
    html = swap(html, /<meta name="description"[^>]*>/, `<meta name="description" content="${esc(description)}">`);
    html = swap(html, /<link rel="canonical"[^>]*>/, `<link rel="canonical" href="${base}/shop">\n    <link rel="stylesheet" href="${esc(fonts)}">`);
    // Social cards and structured data describe WTFun's homepage.
    html = html.replace(/<meta (?:property|name)="(?:og|twitter):[^>]*>\s*/g, '').replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>\s*/g, '');
    // The header's dark colours are set on the page itself, for the header to inherit.
    const night = /:root\[data-theme="dark"\] \{[^}]*\}/.exec(css)?.[0] || '';
    html = swap(html, /<\/head>/, `<style>${night}</style><meta property="og:site_name" content="${esc(brand.name)}"><meta property="og:title" content="${esc(title)}"><meta property="og:url" content="${base}/shop"><meta property="og:image" content="${base}${dir}/assets/share.jpg"><meta name="twitter:card" content="summary_large_image">${site.visitSourceScript}\n</head>`);
    html = html.replace(/<!-- home-directory:start -->[\s\S]*?<!-- home-directory:end -->/, '');
    // A shadow root keeps the site's styles and the app's from affecting each other.
    const styles = css.replace(/url\(assets\//g, `url(${dir}/assets/`).replace(/<\//g, '<\\/');
    const bar = `<div id="brand-bar"><template shadowrootmode="open"><style>${styles}</style>${site.header('shop', path => `/${path}`)}</template></div>
    <script>
    // Previews have no brand domain: there the site is at ${dir}/.
    if (location.pathname.startsWith('${dir}/')) {
        document.documentElement.dataset.appRoot = '${dir}/shop';
        document.getElementById('brand-bar').shadowRoot?.querySelectorAll('a').forEach(a => a.setAttribute('href', '${dir}' + a.getAttribute('href')));
    }
    </script>${site.showShopLabel("document.getElementById('brand-bar').shadowRoot")}`;
    return swap(html, /<body>/, `<body>\n    ${bar}`);
}

/** The _redirects text with the brand rules on top, replacing any from an earlier run. */
export function withBrandRules(current, rules) {
    const rest = current.replace(new RegExp(`${START}[\\s\\S]*?${END}\\n*`), '');
    return `${START}\n${rules.join('\n')}\n${END}\n\n${rest}`;
}

export function renderSite(brand, site) {
    const base = `https://${brand.host}`;
    const files = Object.fromEntries(site.pages.map(page => [`${page.path || 'index'}.html`, site.render(page, brand, base)]));
    files['robots.txt'] = `User-agent: *\nAllow: /\n\nSitemap: ${base}/sitemap.xml\nSitemap: ${base}/sitemap-activities.xml\n`;
    files['sitemap.xml'] = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${
        [...site.pages.filter(page => !page.noindex).map(page => page.path), 'shop'].map(path => `  <url><loc>${base}/${path}</loc></url>`).join('\n')}\n</urlset>\n`;
    return files;
}

export function buildBrandSites(root = ROOT) {
    const rules = [];
    const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const api = apiRules(fs.readFileSync(path.join(root, 'netlify.toml'), 'utf8'));
    for (const brand of brandList.BRANDS) {
        const site = SITES[brand.slug];
        if (!site) throw new Error(`No website content for ${brand.slug}`);
        const dir = path.join(root, 'brands', brand.slug);
        fs.mkdirSync(dir, { recursive: true });
        const files = renderSite(brand, site);
        files['shop.html'] = shopPage(index, brand, site, fs.readFileSync(path.join(dir, 'site.css'), 'utf8'));
        for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);
        rules.push(`# ${brand.name}`, ...brandRules(brand, site, api));
        console.log(`✅ Built ${brand.host} (${Object.keys(files).length} files)`);
    }
    const file = path.join(root, '_redirects');
    fs.writeFileSync(file, withBrandRules(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '', rules));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) buildBrandSites();
