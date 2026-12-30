import { getDatabase } from "@netlify/database";
import { sharedEventSpots } from "./utils/shared-event-spots.mjs";
import { sharedPlanPeople } from "./utils/shared-plan-people.mjs";

// A plan's people are shared with every release when the plan is used. This shares those of plans
// nobody has opened since this release went live, and anything that couldn't be shared at the time.
// Scheduled functions stop after 30 seconds, so the order is random: what doesn't fit comes later.
export default async () => {
  const { pool } = getDatabase();
  const deadline = Date.now() + 20000;
  const { rows } = await pool.query(`SELECT id, kind FROM (
      SELECT plan_id AS id, 'plan' AS kind FROM plan_guests
      UNION SELECT plan_id, 'plan' FROM plan_guest_shares
      UNION SELECT session_id, 'plan' FROM plan_email_invites
      UNION SELECT plan_id, 'plan' FROM task_collaborator_assignments
      UNION SELECT event_id, 'event' FROM event_rsvps
    ) known ORDER BY random()`);
  const next = async (): Promise<void> => {
    const row = Date.now() < deadline ? rows.pop() : null;
    if (!row) return;
    await (row.kind === "plan" ? sharedPlanPeople : sharedEventSpots).sync(row.id, pool);
    return next();
  };
  await Promise.all([next(), next(), next(), next()]);
};

export const config = { schedule: "15 * * * *" };
