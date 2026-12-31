// How an activity opens for someone arriving from outside: a link in a message or a post, or a
// search result. They get the full page. A card clicked inside the shop opens the usual window.

// These addresses do something of their own: a shared plan, a checkout, an invitation, a payment.
const OWN_PURPOSE = ['session', 'view', 'action', 'invite', 'invite_token', 'rsvp_link', 'stream', 'token', 'payment_success', 'payment_intent', 'redirect_status'];

/**
 * @param {string} address the page's address
 * @param {{ referrer?: string, navigation?: string, appRoot?: string }} visit where the visitor was
 *   before, how they got here (PerformanceNavigationTiming.type), and where the app lives on this domain
 */
export function arrivesFromOutside(address, { referrer = '', navigation = 'navigate', appRoot = '/' } = {}) {
    const url = new URL(address);
    const params = url.searchParams;
    if (navigation !== 'navigate') return false; // a reload or the Back button keeps what was there
    if (!url.pathname.startsWith('/item/') && !params.get('openItem')) return false;
    if (params.has('full') || OWN_PURPOSE.some(key => params.has(key))) return false;
    let from;
    try { from = new URL(referrer); } catch { return true; } // typed, or opened from an app
    if (from.origin !== url.origin) return true;
    // On a brand's domain the rest of the website isn't the shop.
    return appRoot !== '/' && !from.pathname.startsWith(appRoot) && !from.pathname.startsWith('/item/');
}

/** Asks for the full page, before the activity opens. Activities that can't be one open as usual. */
export function openFullPageOnArrival(appRoot) {
    const navigation = performance.getEntriesByType?.('navigation')[0]?.type;
    if (!arrivesFromOutside(location.href, { referrer: document.referrer, navigation, appRoot })) return;
    const url = new URL(location.href);
    url.searchParams.set('full', '1');
    history.replaceState(history.state, '', url);
}
