// /api/delivery-team: signing up to deliver, being available, and taking deliveries. Signed in only.
// Certification, which decides who may deliver, is in service-work.mjs.
//
//   GET                                  me, my deliveries and ones I can take
//   POST { action: 'save', name, phone, mode, start, radius }
//        { action: 'available', hours }  0 to stop      { action: 'location', lat, lng }  null to stop
//        { action: 'take' | 'give-back' | 'picked-up' | 'delivered', orderId }
import { createDeliveryDesk } from './utils/delivery-desk.mjs';
import { deliveryReply } from './utils/delivery-reply.mjs';
import { directoryAccess, publisherEmail, requestUser } from './utils/wtf-directory.mjs';

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

export function createDeliveryTeamHandler({ desk = live => createDeliveryDesk({ live }), authenticate = requestUser, emailFor = publisherEmail } = {}) {
    return request => deliveryReply('delivery-team', async () => {
        const user = authenticate(request) || fail(401, 'Sign in to deliver.');
        const { team } = desk(directoryAccess(new URL(request.url)) === 'live');
        if (request.method !== 'GET') {
            const input = request.method === 'POST' ? await request.json().catch(() => null) : null;
            const { action, orderId } = input || {};
            if (action === 'location') { await team.location(user.userId, input); return { ok: true }; }
            if (action === 'save') await team.save({ ...user, email: await emailFor(user) }, input);
            else if (action === 'available') await team.available(user.userId, input.hours);
            else if (action === 'take') await team.take(user.userId, orderId);
            else if (action === 'give-back') await team.giveBack(user.userId, orderId);
            else if (action === 'picked-up') await team.pickedUp(user.userId, orderId);
            else if (action === 'delivered') await team.delivered(user.userId, orderId);
            else fail(400, 'Unknown request.');
        }
        return { ...await team.view(user.userId), suggestedName: user.name || '' };
    });
}

export default createDeliveryTeamHandler();
export const config = { path: '/api/delivery-team' };
