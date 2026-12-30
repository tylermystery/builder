// Where a published event's RSVP email leads: back to where the person answered. From the
// plan's presentation view that is the presentation view; from the shop, the event in the shop.
const isRecordId = value => typeof value === 'string' && /^rec[A-Za-z0-9]{10,20}$/.test(value);
const has = (value, id) => Array.isArray(value) && value.includes(id);

/**
 * @param event the event's record
 * @param planId the plan it was answered from, or nothing. Only used if it is this event's plan.
 * @param loadPlan reads a plan by id; events published long ago are only linked from their plan
 */
async function rsvpEventLink({ event, planId, baseUrl, loadPlan }) {
  if (isRecordId(planId)) {
    const isItsPlan = has(event.fields.LinkedSession, planId) ||
      has((await Promise.resolve(loadPlan(planId)).catch(() => null))?.fields?.LinkedItem, event.id);
    if (isItsPlan) {
      const url = new URL('/', baseUrl);
      url.searchParams.set('session', planId);
      url.searchParams.set('view', 'present');
      return url.href;
    }
  }
  const slug = (event.fields.Name || 'Event').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').substring(0, 60);
  // Resolved against the site, whose address may end in "/": "//item/…" opens the shop only.
  const url = new URL(`/item/${slug ? `${slug}-` : ''}${event.id}`, baseUrl);
  // The event's store comes along so the right catalog loads for a new visitor.
  if (event.fields.Stores?.[0]) url.searchParams.set('shopId', event.fields.Stores[0]);
  return url.href;
}

module.exports = { rsvpEventLink };
