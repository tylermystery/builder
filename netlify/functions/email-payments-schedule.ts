import { getDatabase } from "@netlify/database";
import { mailboxConfigured, runMailboxSync } from "./utils/payment-mailbox.js";

// Scheduled functions stop after 30 seconds. Mailboxes checked longest ago go first,
// so any that don't fit are picked up next time.
export default async () => {
  if (!mailboxConfigured()) return;
  const { pool } = getDatabase();
  const deadline = Date.now() + 18000;
  const { rows } = await pool.query("SELECT id FROM payment_mailboxes WHERE status = 'active' AND find_payments ORDER BY last_checked_at NULLS FIRST LIMIT 20");
  for (const { id } of rows) {
    if (Date.now() >= deadline) break;
    await runMailboxSync(id, pool, deadline);
  }
};

export const config = { schedule: "*/30 * * * *" };
