export function buildPlanShareUrl(origin, sessionId, view) {
    const url = new URL('/', origin);
    url.searchParams.set('session', sessionId);
    url.searchParams.set('view', view);
    return url.href;
}
