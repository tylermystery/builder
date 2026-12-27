// Brands with their own website domain on this project. Each brand's site is built
// from tools/brand-sites/<slug>.mjs by tools/build-brand-sites.mjs and served only on
// its own domain; its shop stays on whatthefun.wtf, so plans can mix brands.
//
// To add a brand: add it here, add its content file and images, deploy, and only then
// attach its domain in Netlify (before that the domain would show the WTFun homepage).
//
// sender.verified: turn on only after SendGrid shows the domain as authenticated.
// SendGrid rejects mail from unverified domains, which would stop the store's emails.
const BRANDS = [
  {
    slug: 'tylers-mystery-tours',
    name: "Tyler's Mystery Tours",
    storeId: 'reclj1bpe0wjlZsFz',
    host: 'www.tylersmysterytours.com', // the address search engines should list
    otherHosts: ['tylersmysterytours.com'], // forwarded to host
    inquiryEmail: 'support@tylersmysterytours.com',
    sender: { email: 'info@tylersmysterytours.com', verified: false },
  },
];

const key = name => String(name || '').toLowerCase().replace(/[‘’']/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

const brandBySlug = (slug, brands = BRANDS) => brands.find(b => b.slug === slug) || null;

// The brand's own From address, or null while its domain is not verified for sending.
function brandSender(storeName, brands = BRANDS) {
  const brand = brands.find(b => key(b.name) === key(storeName));
  return brand?.sender?.verified ? { name: brand.name, email: brand.sender.email } : null;
}

module.exports = { BRANDS, brandBySlug, brandSender };
