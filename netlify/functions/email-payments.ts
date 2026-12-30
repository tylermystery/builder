import { getDatabase } from "@netlify/database";
import signedIn from "./utils/signed-in-user.js";
import ledger from "./utils/payment-ledger-lock.js";
import { createEmailPaymentsHandler } from "./utils/email-payments-handler.mjs";
import { readSyncedPlanBill } from "./utils/linked-plan-bill.mjs";
import { sharedPackageLinks } from "./utils/shared-package-links.mjs";
import { isRecordId, readPlansDue, requestAirtable } from "./utils/plan-packages.mjs";
import { finishConnection, mailboxConfigured, mailboxRedirectUri, revokeConnection, runMailboxSync, startConnection } from "./utils/payment-mailbox.js";
import { sharedEmailPayments } from "./utils/shared-email-payments.mjs";
import { ticketPayments } from "./utils/ticket-payments-live.mjs";

const pool = () => getDatabase().pool;

function authenticate(req: Request) {
  const id = process.env.JWT_SECRET
    ? signedIn.signedInUserId({ headers: { authorization: req.headers.get("authorization") || "" } })
    : null;
  return isRecordId(id) ? { id } : null;
}

async function save(path: string, fields: Record<string, unknown>) {
  const response = await fetch(`https://api.airtable.com/v0/${process.env.BASE_ID}/${path}`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${process.env.AIRTABLE_PAT}`, "Content-Type": "application/json" },
    body: JSON.stringify({ fields }),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`Could not save the plan (${response.status})`);
}

export default async (req: Request) => {
  if (new URL(req.url).pathname.endsWith("/google/callback")) {
    return req.method === "GET" ? finishConnection(req, pool()) : new Response("Method not allowed", { status: 405 });
  }
  return createEmailPaymentsHandler({
    authenticate,
    pool,
    shared: sharedEmailPayments,
    tickets: ticketPayments,
    load: requestAirtable,
    save,
    lockLedger: ledger.withPaymentLedgerLock,
    readDue: async (ids: string[]) => {
      await sharedPackageLinks.sync(pool());
      return readPlansDue(ids, pool());
    },
    readBill: (id: string, url: string) => readSyncedPlanBill(id, pool(), url),
    readParents: async (ids: string[]) => {
      const { rows } = await pool().query("SELECT DISTINCT parent_plan_id FROM plan_package_links WHERE counts AND parent_plan_id = ANY($1::text[])", [ids]);
      return rows.map((row: { parent_plan_id: string }) => row.parent_plan_id);
    },
    sync: (id: string, deadline: number) => runMailboxSync(id, pool(), deadline),
    google: {
      isConfigured: mailboxConfigured,
      redirectUri: mailboxRedirectUri(req),
      start: (input: Parameters<typeof startConnection>[1]) => startConnection(req, input),
      revoke: revokeConnection,
    },
  })(req);
};

export const config = { path: ["/api/email-payments", "/api/email-payments/google/callback"] };
