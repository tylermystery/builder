// Builds each brand's website into brands/<slug>/ and writes the rules that serve it on
// the brand's own domain. Runs from build.js; to preview locally run
// `node tools/build-brand-sites.mjs` and open /brands/<slug>/.
//
// Every rule starts with a brand's hostname, so other domains (whatthefun.wtf, previews)
// are never affected by them. Links between pages are relative, so a site works both at
// its own domain and at /brands/<slug>/ on a preview.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import brandList from '../netlify/functions/utils/brands.js';
import tylersMysteryTours from './brand-sites/tylers-mystery-tours.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const START = '# brand-domains:start';
const END = '# brand-domains:end';

export const SITES = { 'tylers-mystery-tours': tylersMysteryTours };

/** Redirect rules for one brand. The first matching rule wins, so order matters. */
export function brandRules(brand, site) {
    const at = `https://${brand.host}`;
    const dir = `/brands/${brand.slug}`;
    return [
        ...brand.otherHosts.map(host => `https://${host}/* ${at}/:splat 301!`),
        ...site.redirects.map(([from, to]) => `${at}${from} ${to.startsWith('/') ? at + to : to} 301!`),
        ...site.pages.filter(page => page.path !== '404').map(page =>
            `${at}/${page.path} ${dir}/${page.path || 'index'}.html 200!`),
        `${at}/robots.txt ${dir}/robots.txt 200!`,
        `${at}/sitemap.xml ${dir}/sitemap.xml 200!`,
        `${at}/favicon.ico ${dir}/assets/favicon.webp 200!`,
        // Images, styles and the contact form's address.
        `${at}${dir}/* ${dir}/:splat 200`,
        // Everything else in this project belongs to WTFun, not to the brand's domain.
        `${at}/* ${dir}/404.html 404!`,
    ];
}

/** The _redirects text with the brand rules on top, replacing any from an earlier run. */
export function withBrandRules(current, rules) {
    const rest = current.replace(new RegExp(`${START}[\\s\\S]*?${END}\\n*`), '');
    return `${START}\n${rules.join('\n')}\n${END}\n\n${rest}`;
}

export function renderSite(brand, site) {
    const base = `https://${brand.host}`;
    const files = Object.fromEntries(site.pages.map(page => [`${page.path || 'index'}.html`, site.render(page, brand, base)]));
    files['robots.txt'] = `User-agent: *\nAllow: /\n\nSitemap: ${base}/sitemap.xml\n`;
    files['sitemap.xml'] = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${
        site.pages.filter(page => !page.noindex).map(page => `  <url><loc>${base}/${page.path}</loc></url>`).join('\n')}\n</urlset>\n`;
    return files;
}

export function buildBrandSites(root = ROOT) {
    const rules = [];
    for (const brand of brandList.BRANDS) {
        const site = SITES[brand.slug];
        if (!site) throw new Error(`No website content for ${brand.slug}`);
        const dir = path.join(root, 'brands', brand.slug);
        fs.mkdirSync(dir, { recursive: true });
        const files = renderSite(brand, site);
        for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);
        rules.push(`# ${brand.name}`, ...brandRules(brand, site));
        console.log(`✅ Built ${brand.host} (${Object.keys(files).length} files)`);
    }
    const file = path.join(root, '_redirects');
    fs.writeFileSync(file, withBrandRules(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '', rules));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) buildBrandSites();
