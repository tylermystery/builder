// Search and AI crawlers that run the app's JavaScript to read a page.
const CRAWLER = /bot[/;]|crawler|spider|slurp|google-inspectiontool|googleother|bingpreview|facebookexternalhit|chrome-lighthouse/i;

export const isCrawler = (userAgent = globalThis.navigator?.userAgent || '') => CRAWLER.test(userAgent);
