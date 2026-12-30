// The open plan's guest settings (see guestPageData.mjs), and what they hide from the visitor.
import { state } from '../state.js';
import { isPlanGuest } from './planAccess.js';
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

export function showGuestPriceRules() {
    document.body?.classList.toggle('guest-prices-hidden', pricesHidden());
    document.body?.classList.toggle('guest-total-hidden', isTotalHidden());
}
