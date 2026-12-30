// The ticket side of "Payments from Email", with the site's own records.
import { airtable } from '../store-settings.mjs';
import { createTicketOffice } from './event-ticket-orders.mjs';
import { createTicketPayments } from './event-ticket-payments.mjs';
import { readPlan } from './plan-guests.mjs';
import { sharedEmailPayments } from './shared-email-payments.mjs';

export const ticketPayments = createTicketPayments({
    office: createTicketOffice({ loadPlan: readPlan, loadStore: id => (id ? airtable(`Stores/${id}`) : null) }), shared: sharedEmailPayments,
});
