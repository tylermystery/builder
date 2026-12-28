export const LIVE_CATALOG_ORIGIN = 'https://whatthefun.wtf';

// Brand domains are served by the same live release and database (utils/brands.js).
const LIVE_ORIGINS = [LIVE_CATALOG_ORIGIN, 'https://www.tylersmysterytours.com'];

export function isLiveCatalogOrigin(origin) {
    return LIVE_ORIGINS.includes(origin);
}

export function isLocalCatalogHost(hostname) {
    return ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
}

export function canEditCatalogFromPage(location = globalThis.location) {
    return !!location && (isLiveCatalogOrigin(location.origin) || isLocalCatalogHost(location.hostname));
}
