// Connects a store's Gmail for finding payments. It is separate from the CRM's mailbox import:
// nothing found here becomes a CRM contact, and only known payment senders are searched.
import { randomBytes } from "node:crypto";
import { requestAirtable } from "./plan-packages.mjs";
import { decryptSecret, encryptSecret, hashValue, signCrmToken, verifyCrmToken } from "./crm-crypto.js";
import { accessTokenForConnection, exchangeGoogleCode, gmailProfile, gmailRequest, googleAuthorizationUrl } from "./crm-google.js";
import { htmlToText } from "./payment-email-parser.mjs";
import { syncMailbox } from "./payment-email-sync.mjs";
import { sharedEmailPayments } from "./shared-email-payments.mjs";

type Mailbox = { id: string; email: string; encrypted_refresh_token: string; token_iv: string; token_tag: string };
type State = { use?: "insights"; purpose: string; storeId: string; actorId: string; from: string; timeZone: string; nonce: string };

const CALLBACK = "/api/email-payments/google/callback";
const COOKIE = "payment_mailbox_state";
const PURPOSE = "payment_mailbox_oauth";
const READ_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";

export const mailboxConfigured = () =>
  Boolean(process.env.GOOGLE_CRM_CLIENT_ID && process.env.GOOGLE_CRM_CLIENT_SECRET && process.env.CRM_TOKEN_ENCRYPTION_KEY);

// The site's main address, so Google only needs one return address. Previews use their own.
export function mailboxRedirectUri(req: Request) {
  const { origin, hostname } = new URL(req.url);
  const main = process.env.URL ? new URL(process.env.URL) : null;
  const sameSite = main && main.hostname.replace(/^www\./, "") === hostname.replace(/^www\./, "");
  return `${sameSite ? main.origin : origin}${CALLBACK}`;
}

export function startConnection(req: Request, input: { storeId: string; actorId: string; from: string; timeZone: string; use?: "insights" }) {
  // The cookie ties the reply to this browser, so nobody can be sent a link that adds their mailbox to another store.
  const nonce = randomBytes(24).toString("base64url");
  const state = signCrmToken({ ...input, purpose: PURPOSE, nonce: hashValue(nonce) }, "15m");
  return Response.json(
    { authorizationUrl: googleAuthorizationUrl(state, req, mailboxRedirectUri(req)) },
    {
      headers: {
        "Cache-Control": "private, no-store",
        "Set-Cookie": `${COOKIE}=${nonce}; Path=${CALLBACK}; Max-Age=900; HttpOnly; Secure; SameSite=Lax`,
      },
    },
  );
}

/** What to tell the publisher when Google turns the connection down. */
export function connectionProblem(reason?: string) {
  if (reason === "invalid_client" || reason === "unauthorized_client") return "credentials";
  if (reason === "accessNotConfigured" || reason === "SERVICE_DISABLED") return "gmail-off";
  return reason === "invalid_grant" ? "expired" : "error";
}

export async function finishConnection(req: Request, pool: any, shared: Pick<typeof sharedEmailPayments, "change"> = sharedEmailPayments) {
  const params = new URL(req.url).searchParams;
  let storeId = "";
  let forInsights = false;
  let step = "check-request";
  const finish = (result: string) =>
    new Response(null, {
      status: 302,
      headers: {
        Location: `/store-dashboard.html?${new URLSearchParams({ ...(storeId ? { storeId } : {}), [forInsights ? "quotes" : "mailbox"]: result })}#email-${forInsights ? "insights" : "payments"}-section`,
        "Set-Cookie": `${COOKIE}=; Path=${CALLBACK}; Max-Age=0; HttpOnly; Secure; SameSite=Lax`,
        "Cache-Control": "no-store",
      },
    });
  try {
    const state = verifyCrmToken<State>(params.get("state") || "");
    const nonce = req.headers.get("cookie")?.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]+)`))?.[1] || "";
    if (state.purpose !== PURPOSE || !nonce || hashValue(nonce) !== state.nonce) return finish("expired");
    storeId = state.storeId;
    forInsights = state.use === "insights";
    const code = params.get("code");
    if (!code) return finish("cancelled");
    step = "check-store";
    const store = await requestAirtable(`Stores/${storeId}`);
    if (!store?.fields?.PublishPermission?.includes(state.actorId)) return finish("error");

    step = "exchange-code";
    const tokens = await exchangeGoogleCode(code, req, mailboxRedirectUri(req));
    if (!tokens.scope?.split(" ").includes(READ_SCOPE)) return finish("permission");
    if (!tokens.refresh_token) return finish("error");
    step = "read-gmail";
    const { emailAddress } = await gmailProfile(tokens.access_token);
    step = "save-mailbox";
    const { encrypted, iv, tag } = encryptSecret(tokens.refresh_token);
    // Connected for quotes only: payments are not searched, and a payment search already set up keeps its place.
    if (forInsights) {
      await shared.change(pool, storeId, (client: any) => client.query(
        `INSERT INTO payment_mailboxes (store_id, email, encrypted_refresh_token, token_iv, token_tag, time_zone, history_from, scan_from, connected_by, find_payments)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8, false)
         ON CONFLICT (store_id, email) DO UPDATE SET encrypted_refresh_token = $3, token_iv = $4, token_tag = $5,
           find_payments = payment_mailboxes.find_payments AND payment_mailboxes.status <> 'disconnected', status = 'active', last_error = NULL, updated_at = now()`,
        [storeId, emailAddress.toLowerCase(), encrypted, iv, tag, state.timeZone, state.from, state.actorId],
      ));
      return finish("connected");
    }
    await shared.change(pool, storeId, (client: any) => client.query(
      `INSERT INTO payment_mailboxes (store_id, email, encrypted_refresh_token, token_iv, token_tag, time_zone, history_from, scan_from, connected_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $7, $8)
       ON CONFLICT (store_id, email) DO UPDATE SET encrypted_refresh_token = $3, token_iv = $4, token_tag = $5, time_zone = $6,
         history_from = $7, scan_from = $7, connected_by = $8, find_payments = true, status = 'active', page_token = NULL, scan_started_at = NULL,
         scanned_through = NULL, last_error = NULL, updated_at = now()`,
      [storeId, emailAddress.toLowerCase(), encrypted, iv, tag, state.timeZone, state.from, state.actorId],
    ));
    return finish("connected");
  } catch (error) {
    const { status, reason } = error as { status?: number; reason?: string };
    console.error("[email-payments] Could not connect a mailbox.", { step, name: (error as Error).name, status, reason });
    return finish(storeId ? connectionProblem(reason) : "expired");
  }
}

/** Withdraw access at Google, unless the CRM still uses the same Google account: Google withdraws both together. */
export async function revokeConnection(mailbox: Mailbox, pool: any) {
  if (!mailbox.encrypted_refresh_token) return;
  await sharedEmailPayments.syncAll(pool); // other stores may use this account too
  const { rows } = await pool.query(
    `SELECT 1 FROM crm_mailbox_connections WHERE mailbox_email = $1 AND status = 'active'
     UNION ALL SELECT 1 FROM payment_mailboxes WHERE email = $1 AND id <> $2 AND status = 'active'`,
    [mailbox.email, mailbox.id],
  );
  if (rows.length) return;
  try {
    const token = decryptSecret({ encrypted: mailbox.encrypted_refresh_token, iv: mailbox.token_iv, tag: mailbox.token_tag });
    await fetch("https://oauth2.googleapis.com/revoke", { method: "POST", body: new URLSearchParams({ token }) });
  } catch {
    // The saved access is deleted either way.
  }
}

const gmail = {
  accessToken: (mailbox: Mailbox) =>
    accessTokenForConnection({ encryptedRefreshToken: mailbox.encrypted_refresh_token, tokenIv: mailbox.token_iv, tokenTag: mailbox.token_tag }),
  list: (token: string, params: URLSearchParams) => gmailRequest(token, "/messages", params),
  get: (token: string, id: string) => gmailRequest(token, `/messages/${encodeURIComponent(id)}`, new URLSearchParams({ format: "full" })),
};

export const runMailboxSync = (id: string, pool: any, deadline: number) =>
  sharedEmailPayments.scanMailbox(pool, id, () => syncMailbox(id, { pool, gmail, htmlToText, deadline }));
