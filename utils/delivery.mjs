// Local delivery: what the pages and the server both need to agree on. The server's rules are in
// netlify/functions/utils/delivery-desk.mjs.
import { isAlcoholItem } from './ageGate.mjs';
import { processingFee } from './ticketFees.mjs';

/**
 * How people travel. `route` is the street network used, `pace` stretches its times (an e-bike is
 * quicker than a bicycle, a car meets traffic), `arrive` is minutes for parking or locking up at each
 * stop, and `mph` is used when the streets can't be looked up. `radius` is the distance suggested at sign-up.
 */
export const MODES = {
    walk: { name: 'Walking', route: 'foot', pace: 1, arrive: 0, mph: 3, radius: 1 },
    bike: { name: 'Bicycle', route: 'bike', pace: 1, arrive: 1, mph: 9, radius: 3 },
    ebike: { name: 'E-bike or scooter', route: 'bike', pace: 0.75, arrive: 1, mph: 12, radius: 4 },
    car: { name: 'Car', route: 'car', pace: 1.3, arrive: 4, mph: 15, radius: 6 },
};
export const MAX_RADIUS = 25;
export const MAX_PER_ITEM = 20;

/** As people see an order. `who` is who reads it. */
export function orderWords(order, who = 'customer') {
    const helper = order.provider?.name;
    if (order.status === 'placed') return who === 'customer' ? `Waiting for ${order.storeName} to confirm` : 'New order';
    if (order.status === 'accepted') {
        if (order.selfDelivered) return order.ready ? 'Ready, about to leave the shop' : 'Being prepared';
        return helper ? `${helper} is picking it up` : 'Being prepared, finding someone to deliver';
    }
    if (order.status === 'on_the_way') return 'On the way';
    return { checkout: 'Payment not finished', expired: 'Payment not finished', delivered: 'Delivered', cancelled: 'Cancelled' }[order.status] || '';
}

/** What an order comes to. The card fee is added only for paying by card, as for tickets. */
export function deliveryAmounts({ lines, feeCents, tipCents = 0, card = false }) {
    const itemsCents = lines.reduce((sum, { priceCents, quantity }) => sum + priceCents * quantity, 0);
    const before = itemsCents + feeCents + tipCents;
    const cardFeeCents = card ? processingFee(before, 'card') : 0;
    return { itemsCents, feeCents, tipCents, cardFeeCents, totalCents: before + cardFeeCents };
}

/** Minutes as a range people can plan with: 27 → "25–35 min". */
export function minutesRange(minutes) {
    const low = Math.max(5, Math.floor(minutes / 5) * 5);
    const high = Math.max(low + 10, Math.ceil(minutes * 1.25 / 5) * 5);
    return `${low}–${high} min`;
}

/** Things that need an age check at the door, which deliveries don't have. */
const RESTRICTED = /\b(?:cigarettes?|cigars?|cigarillos?|tobacco|vapes?|vaping|nicotine|cannabis|marijuana|thc|edibles|kratom|lagers?|ipas?|rum|gin|soju|hard (?:seltzers?|ciders?|kombuchas?))\b/i;
export const needsAgeCheck = ({ name, description }) => isAlcoholItem({ fields: { Name: name, Description: description } }) || RESTRICTED.test(`${name} ${description || ''}`);

const clock = value => { const [hours, minutes] = value.split(':').map(Number); return hours * 60 + minutes; };
/** Whether a shop is in its hours, in Pacific time. Hours may run past midnight; without any it is always open. */
export function isOpenNow({ openFrom, openUntil }, now = new Date()) {
    if (!openFrom || !openUntil || openFrom === openUntil) return true;
    const at = clock(new Intl.DateTimeFormat('en-GB', { timeZone: 'America/Los_Angeles', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now));
    const [from, until] = [clock(openFrom), clock(openUntil)];
    return from < until ? at >= from && at < until : at >= from || at < until;
}
