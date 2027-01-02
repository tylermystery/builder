// /api/service-work: being a provider. Signed in only. Platform publishers also review people here.
//
//   GET                            my details, certifications, jobs and ratings
//   GET ?view=review&show&page     platform publishers: applications and low ratings
//   POST { action: 'save', name, phone, area, travelMiles } | 'sign' { version, signedName }
//        'apply' { service, experience, references, credentials, confirm } | 'listing' { service, listed, about, rateCents, rateUnit }
//        'accept' { id, priceCents, message? } | 'decline' | 'cancel' { id, message? } | 'done' { id } | 'paid' { id, how } | 'reply' { ratingId, reply }
//        'decide' { userId, service, decision, note, checks, seen, submittedAt } | 'looked-at' { ratingId, hide }   platform publishers
import { deliveryReply } from './utils/delivery-reply.mjs';
import { createServicesDesk } from './utils/services-desk.mjs';
import { directoryAccess, isWtfPublisher, publisherEmail, requestUser } from './utils/wtf-directory.mjs';

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

export function createServiceWorkHandler({ desk = live => createServicesDesk({ live }), authenticate = requestUser, isPublisher = isWtfPublisher, emailFor = publisherEmail } = {}) {
    return request => deliveryReply('service-work', async () => {
        const user = authenticate(request) || fail(401, 'Sign in to offer your services.');
        const url = new URL(request.url);
        const { either, providers, reviewers } = desk(directoryAccess(url) === 'live');
        const input = request.method === 'GET' ? Object.fromEntries(url.searchParams) : request.method === 'POST' ? await request.json().catch(() => null) : fail(405, 'Method not allowed.');
        const { action } = input || {};
        if (input?.view === 'review' || ['decide', 'looked-at'].includes(action)) {
            if (!await isPublisher(user)) fail(403, 'Only platform publishers can review providers.');
            if (action === 'decide') await reviewers.decide(user, input);
            if (action === 'looked-at') await reviewers.lookedAt(user, input);
            return reviewers.view(input);
        }
        if (request.method === 'POST') {
            if (action === 'save') await providers.save({ ...user, email: await emailFor(user) }, input);
            else if (['sign', 'apply', 'listing', 'accept', 'decline', 'reply'].includes(action)) await providers[action](user.userId, input);
            else if (['cancel', 'done', 'paid'].includes(action)) await either[action]('provider', user.userId, input);
            else fail(400, 'Unknown request.');
        }
        const [view, reviewer] = await Promise.all([providers.view(user.userId), isPublisher(user)]);
        return { ...view, reviewer, suggestedName: user.name || '' };
    });
}

export default createServiceWorkHandler();
export const config = { path: '/api/service-work' };
