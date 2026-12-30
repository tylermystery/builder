import { getDatabase } from "@netlify/database";
import { mailboxConfigured, runMailboxSync } from "./utils/payment-mailbox.js";
import { sharedEmailPayments } from "./utils/shared-email-payments.mjs";
import { ticketPayments } from "./utils/ticket-payments-live.mjs";

// Scheduled functions stop after 30 seconds. Mailboxes checked longest ago go first,
// so any that don't fit are picked up next time.
export default async () => {
  if (!mailboxConfigured()) return;
  const { pool } = getDatabase();
  const deadline = Date.now() + 18000;
  await sharedEmailPayments.syncAll(pool); // mailboxes connected in other releases
  const { rows } = await pool.query("SELECT id, store_id FROM payment_mailboxes WHERE status = 'active' AND find_payments ORDER BY last_checked_at NULLS FIRST LIMIT 20");
  for (const { id, store_id: storeId } of rows) {
    if (Date.now() >= deadline) break;
    try {
      await runMailboxSync(id, pool, deadline);
      await ticketPayments.matchStore(pool, storeId); // payments with a ticket order's code confirm it
    } catch (error) {
      console.error("[email-payments] A scheduled check failed.", { mailboxId: id, name: (error as Error).name });
    }
  }
};

export const config = { schedule: "*/30 * * * *" };
