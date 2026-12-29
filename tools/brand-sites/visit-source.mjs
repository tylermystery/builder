// Remembers, in the visitor's own browser, how they reached a brand's website, so an inquiry
// can say what brought it. Runs on every page including the shop, because people often arrive
// on an activity and open the contact page later. Only a source name, a campaign name and the
// first page's path are kept, for 90 days; they are sent only with the contact form.
//
// Links in posts and emails can name their source: ?utm_source=instagram&utm_campaign=fort-battle
export function rememberVisitSource() {
    try {
        const query = new URLSearchParams(location.search);
        const clean = name => (query.get(name) || '').trim().slice(0, 80);
        const host = document.referrer ? new URL(document.referrer).hostname : '';
        // Coming back from signing in or paying is not a new visit.
        const outside = host && host !== location.hostname && !/^accounts\.|(^|\.)stripe\.com$/.test(host);
        const known = [
            [/^mail\.|outlook|android\.gm$/, 'email'], [/instagram/, 'instagram'], [/facebook|^fb\./, 'facebook'], [/linkedin|^lnkd\.in$/, 'linkedin'],
            [/yelp/, 'yelp'], [/chatgpt|openai/, 'chatgpt'], [/(^|\.)google\./, 'google'], [/(^|\.)bing\./, 'bing'], [/duckduckgo/, 'duckduckgo'],
        ];
        const source = [clean('utm_source'), clean('utm_medium')].filter(Boolean).join(' / ')
            || (query.has('gclid') ? 'google ads' : '')
            || (outside ? (known.find(([pattern]) => pattern.test(host)) || [0, host.replace(/^www\./, '')])[1] : '')
            || (query.has('fbclid') ? 'facebook or instagram' : '');
        let saved = JSON.parse(localStorage.getItem('visitSource') || 'null');
        if (saved && Date.now() - saved.at > 90 * 864e5) saved = null;
        // A later direct visit keeps the source that first introduced them.
        if (source || !saved) localStorage.setItem('visitSource', JSON.stringify({ source, campaign: clean('utm_campaign'), page: location.pathname.slice(0, 200), at: Date.now() }));
    } catch { /* storage unavailable: the inquiry simply has no source */ }
}

/** Fills the contact form's hidden fields. */
export function fillVisitSource(form) {
    let visit = null;
    try { visit = JSON.parse(localStorage.getItem('visitSource')); } catch { /* storage unavailable */ }
    form.elements.source.value = visit?.source || 'direct or unknown';
    form.elements.campaign.value = visit?.campaign || '';
    form.elements.first_page.value = visit?.page || '';
}

export const visitSourceScript = `<script>(${rememberVisitSource})()</script>`;
