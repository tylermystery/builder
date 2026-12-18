export const LIVE_CATALOG_ORIGIN = 'https://whatthefun.wtf';

export function isLiveCatalogOrigin(origin) {
    return origin === LIVE_CATALOG_ORIGIN;
}

export function isLocalCatalogHost(hostname) {
    return ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
}

export function canEditCatalogFromPage(location = globalThis.location) {
    return !!location && (isLiveCatalogOrigin(location.origin) || isLocalCatalogHost(location.hostname));
}
