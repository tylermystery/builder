// /api/services: finding certified providers, and hiring one. Looking needs no account; hiring does.
// The rules are in utils/services-desk.mjs.
//
//   GET ?service&lat&lng&page  who is certified       GET ?provider       one person
//   (coordinates come from GET /api/delivery?place, which has the rate limit that place lookups need)
//   GET ?view=requests         my requests            GET ?planId         what a plan says, for its hosts
//   POST { action: 'request', id, provider, service, title, startsAt, hours, location, details, name, phone, planId?, agree }
//        { action: 'agree', id, priceCents } | 'cancel' { id, message? } | 'done' | 'no-show' { id } | 'paid' { id, how } | 'rate' { id, stars, comment? }
import { deliveryReply } from './utils/delivery-reply.mjs';
import { createServicesDesk } from './utils/services-desk.mjs';
import { directoryAccess, publisherEmail, requestUser } from './utils/wtf-directory.mjs';

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

export function createServicesHandler({ desk = live => createServicesDesk({ live }), authenticate = requestUser, emailFor = publisherEmail } = {}) {
    return request => deliveryReply('services', async () => {
        const url = new URL(request.url);
        const live = directoryAccess(url) === 'live';
        const { clients, either } = desk(live);
        const input = request.method === 'GET' ? Object.fromEntries(url.searchParams) : request.method === 'POST' ? await request.json().catch(() => null) : fail(405, 'Method not allowed.');
        if (request.method === 'GET' && !input.view && !input.planId) return { ...(input.provider ? await clients.profile(input.provider) : await clients.browse(input)), practice: !live };
        const user = authenticate(request) || fail(401, 'Sign in to hire someone.');
        if (request.method === 'GET' && input.planId) return { plan: await clients.plan(user, input.planId) };
        if (request.method === 'POST') {
            const { action } = input || {};
            if (action === 'request') await clients.request({ ...user, email: await emailFor(user) }, input);
            else if (action === 'agree') await clients.agree(user.userId, input);
            else if (action === 'no-show') await clients.noShow(user.userId, input);
            else if (action === 'rate') await clients.rate(user.userId, input);
            else if (['cancel', 'done', 'paid'].includes(action)) await either[action]('client', user.userId, input);
            else fail(400, 'Unknown request.');
        }
        return { jobs: await clients.mine(user.userId), practice: !live };
    });
}

export default createServicesHandler();
export const config = { path: '/api/services' };
