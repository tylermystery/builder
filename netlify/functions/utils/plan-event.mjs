// A plan as an event: what its emails say about when and where it is.

import { richTextToPlain } from '../../../utils/richText.mjs';

/** What a confirmation email says about a plan. */
export function planEventData(plan, baseUrl) {
    const fields = plan.fields || {};
    let details = {};
    try { details = JSON.parse(fields['Items with Variations'] || '{}')?.eventDetails || {}; } catch { /* the plan's own fields are enough */ }
    const date = String(fields.Date || details.date || '').slice(0, 10);
    const url = new URL('/', baseUrl);
    url.searchParams.set('session', plan.id);
    url.searchParams.set('view', 'present');
    return {
        name: fields.Name || details.eventName || 'Your event',
        description: richTextToPlain(fields.Goals || details.goals),
        location: typeof details.location === 'string' ? details.location : '',
        date: /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '',
        time: details.startTime || '',
        duration: Math.min(Math.max(Math.round(parseFloat(details.duration)) || 2, 1), 72),
        wtfLink: url.href
    };
}
