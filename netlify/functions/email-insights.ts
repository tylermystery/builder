import { getDatabase } from "@netlify/database";
import signedIn from "./utils/signed-in-user.js";
import { createEmailInsightsHandler } from "./utils/email-insights-handler.mjs";
import { itemsForInsights } from "./utils/email-insights-store.js";
import { isRecordId, requestAirtable } from "./utils/plan-packages.mjs";
import { mailboxConfigured, mailboxRedirectUri, revokeConnection, startConnection } from "./utils/payment-mailbox.js";
import { sharedEmailPayments } from "./utils/shared-email-payments.mjs";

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
