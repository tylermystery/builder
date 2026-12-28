// The brand's header above the app on the brand's own domain (tools/build-brand-sites.mjs).
// It already shows the store's logo and the shop's name, so the app's own are hidden there
// (css/workspace.css) unless a partner store is open. On whatthefun.wtf this does nothing.
import { homeStoreId } from './appRoot.js';
import { firstLabel } from './shopLabel.mjs';

/** `openCatalog` returns to the top of the catalog without reloading, as the app's title does. */
export function syncBrandBar(store, openCatalog) {
    if (!homeStoreId()) return;
    const isPartner = store.id !== homeStoreId();
    document.documentElement.toggleAttribute('data-partner-store', isPartner);
    const tab = document.getElementById('brand-bar')?.shadowRoot?.querySelector('nav [data-shop-label]');
    if (!tab || isPartner) return;
    const label = firstLabel(store.fields['Shop Type Label']);
    if (label) {
        tab.textContent = label;
        try { localStorage.setItem('shopLabel', label); } catch { /* storage unavailable */ }
    }
    tab.closest('a').addEventListener('click', event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; // a new tab or window
        event.preventDefault();
        openCatalog();
    });
}
