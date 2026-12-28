// Where the app lives. On whatthefun.wtf it is the homepage; on a brand's own domain the
// homepage is the brand's website and the app is at /shop (tools/build-brand-sites.mjs).
const page = () => globalThis.document?.documentElement?.dataset || {};

export const appRoot = () => page().appRoot || '/';

/** The store a brand's domain opens with, or '' on whatthefun.wtf. */
export const homeStoreId = () => page().homeStore || '';
