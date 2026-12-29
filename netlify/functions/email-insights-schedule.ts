import { getDatabase } from "@netlify/database";

// Restarts searches that were waiting to try again, or whose last run was cut off.
export default async () => {
  const base = process.env.URL || process.env.DEPLOY_PRIME_URL;
  if (!base) return;
  const { rows } = await getDatabase().pool.query(
    "SELECT id FROM email_insight_scans WHERE status = 'running' AND (lease_until IS NULL OR lease_until < now()) ORDER BY updated_at LIMIT 5",
  );
  await Promise.all(
    rows.map(({ id }: { id: string }) =>
      fetch(new URL("/api/email-insights/run", base), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scanId: id }),
      }),
    ),
  );
};

export const config = { schedule: "*/10 * * * *" };
