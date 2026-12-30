import { getDatabase } from "@netlify/database";
import { combineQuestions, readConversations } from "./utils/email-insights-ai.mjs";
import { runScan } from "./utils/email-insights-scan.mjs";
import { insightGmail, storeForInsights } from "./utils/email-insights-store.js";
import { sharedEmailInsights } from "./utils/shared-email-insights.mjs";
import { sharedEmailPayments } from "./utils/shared-email-payments.mjs";

const WORKING_TIME = 7 * 60 * 1000; // background functions stop after 15 minutes, and the last batch can take several

// Runs a search that a publisher started from the store dashboard. Calling this for any other
// search does nothing: it must be marked running, and only one run at a time can hold it.
export default async (req: Request) => {
  const { scanId } = (await req.json().catch(() => ({}))) as { scanId?: string };
  if (!/^[0-9a-f-]{36}$/i.test(scanId || "")) return;
  const outcome = await runScan(scanId, {
    pool: getDatabase().pool,
    shared: sharedEmailPayments,
    insights: sharedEmailInsights,
    gmail: insightGmail,
    ai: { readConversations, combineQuestions },
    loadStore: storeForInsights,
    deadline: Date.now() + WORKING_TIME,
  });
  if (outcome === "more") {
    await fetch(req.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ scanId }) });
  }
};

export const config = { path: "/api/email-insights/run", background: true };
