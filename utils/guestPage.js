// The open plan's guest settings (see guestPageData.mjs), and what they hide from the visitor.
import { state } from '../state.js';
import { isPlanGuest } from './planAccess.js';
import { rsvpsOpen } from './planRsvps.js';
import { guestRoleOf, isTicketed, itemPricesHidden, ticketsOnSale, totalHidden } from './guestPageData.mjs';

export const getGuestPage = () => state.session.guestPage || null;
export const guestRole = id => guestRoleOf(getGuestPage(), id);
export const isTicketedPlan = () => isTicketed(getGuestPage());
/** This visitor gets in with a ticket, and can buy one. Collaborators don't need one. */
export const needsTicket = () => isPlanGuest() && ticketsOnSale(getGuestPage());
/** Item prices on this plan aren't shown to this visitor. */
export const pricesHidden = () => isPlanGuest() && itemPricesHidden(getGuestPage());
/** The plan's total and balance aren't shown to this visitor, and they can't pay it. */
export const isTotalHidden = () => isPlanGuest() && totalHidden(getGuestPage());
/**
 * What the event costs isn't shown: also not on a free event, unless its host chose to. It isn't secret there, as
 * each item has its price, and nothing else changes. A signed-out visitor to a plan without RSVPs may be the person
 * it was made for, so they see it and can pay.
 */
export const isCostHidden = () => isTotalHidden() || (isPlanGuest() && getGuestPage()?.showTotal !== true && (!!state.session.user?.isAuthenticated || rsvpsOpen() === true));

export function showGuestPriceRules() {
    document.body?.classList.toggle('guest-cost-hidden', isCostHidden());
    document.body?.classList.toggle('guest-prices-hidden', pricesHidden());
    document.body?.classList.toggle('guest-total-hidden', isTotalHidden());
}
