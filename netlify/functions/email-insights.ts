import { getDatabase } from "@netlify/database";
import signedIn from "./utils/signed-in-user.js";
import { createEmailInsightsHandler } from "./utils/email-insights-handler.mjs";
import { itemsForInsights } from "./utils/email-insights-store.js";
import { isRecordId, requestAirtable } from "./utils/plan-packages.mjs";
import { mailboxConfigured, mailboxRedirectUri, revokeConnection, startConnection } from "./utils/payment-mailbox.js";
import { sharedEmailInsights } from "./utils/shared-email-insights.mjs";
import { sharedEmailPayments } from "./utils/shared-email-payments.mjs";

// The release that was live until December 29, 2026 at 08:12 UTC kept what it found in its own copy
// of the database. A publisher of the store opening this section brings it here, once, with their own
// sign-in. Remove this once every store's record is marked `recovered`; old releases are deleted in time.
const EARLIER_RELEASE = "https://6b336446abf807cc3b292c38--whatthefunfinder.netlify.app";

async function earlierInsights(req: Request, storeId: string) {
  const url = new URL("/api/email-insights", EARLIER_RELEASE);
  url.searchParams.set("storeId", storeId);
  const response = await fetch(url, {
    headers: { authorization: req.headers.get("authorization") || "" },
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`The earlier release answered ${response.status}`);
  return response.json();
}

function authenticate(req: Request) {
  const id = process.env.JWT_SECRET
    ? signedIn.signedInUserId({ headers: { authorization: req.headers.get("authorization") || "" } })
    : null;
  return isRecordId(id) ? { id } : null;
}

export default (req: Request) =>
  createEmailInsightsHandler({
    authenticate,
    pool: () => getDatabase().pool,
    shared: sharedEmailPayments,
    insights: sharedEmailInsights,
    earlier: earlierInsights,
    load: requestAirtable,
    loadItems: itemsForInsights,
    google: {
      isConfigured: mailboxConfigured,
      redirectUri: mailboxRedirectUri(req),
      start: (input: Parameters<typeof startConnection>[1]) => startConnection(req, { ...input, use: "insights" }),
      revoke: revokeConnection,
    },
    run: async (scanId: string) => {
      const response = await fetch(new URL("/api/email-insights/run", req.url), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scanId }),
      });
      if (!response.ok) throw new Error(`The search could not be started (${response.status})`);
    },
  })(req);

export const config = { path: "/api/email-insights" };
