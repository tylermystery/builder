import { getDatabase } from "@netlify/database";
import { clientQuotes } from "./utils/client-quotes.mjs";
import { sharedEmailInsights } from "./utils/shared-email-insights.mjs";

const EVERY = 60_000;
const checked = new Map<string, number>();

// Brings in quotes approved in another release. Visitors never wait long for it.
async function bringInStep(storeIds: string[]) {
  const due = storeIds.filter((id) => Date.now() - (checked.get(id) || 0) > EVERY);
  for (const id of due) checked.set(id, Date.now());
  const work = (async () => {
    for (const id of due) await sharedEmailInsights.sync(getDatabase().pool, id);
  })().catch((error) => {
    for (const id of due) checked.delete(id);
    console.error("[client-quotes] Quotes could not be brought in step.", { name: error?.name });
  });
  await Promise.race([work, new Promise((resolve) => setTimeout(resolve, 2500))]);
}

export default (req: Request) => clientQuotes(req, getDatabase().pool, bringInStep);

export const config = { path: "/api/client-quotes" };
