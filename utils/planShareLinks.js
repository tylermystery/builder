import { appRoot } from './appRoot.js';

export function buildPlanShareUrl(origin, sessionId, view) {
    const url = new URL(appRoot(), origin);
    url.searchParams.set('session', sessionId);
    url.searchParams.set('view', view);
    return url.href;
}
