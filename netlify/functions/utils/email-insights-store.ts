import { accessTokenForConnection, gmailRequest } from "./crm-google.js";
import { createPace, gmailCost } from "./gmail-pace.mjs";
import { requestAirtable } from "./plan-packages.mjs";
import { availableItems } from "./public-index.mjs";

type Mailbox = { encrypted_refresh_token: string; token_iv: string; token_tag: string };

const paced = createPace();

export const insightGmail = {
  accessToken: (mailbox: Mailbox) =>
    accessTokenForConnection({ encryptedRefreshToken: mailbox.encrypted_refresh_token, tokenIv: mailbox.token_iv, tokenTag: mailbox.token_tag }),
  listThreads: (token: string, params: URLSearchParams) => paced(gmailCost.list, () => gmailRequest(token, "/threads", params)),
  getThread: (token: string, id: string) => paced(gmailCost.thread, () => gmailRequest(token, `/threads/${encodeURIComponent(id)}`, new URLSearchParams({ format: "full" }))),
};

/** The store's offerings a quote or question can be about; category pages are left out. */
export async function itemsForInsights(storeId: string) {
  const records = await availableItems(["Item Type"]);
  return records
    .filter(({ fields }: any) => fields?.Name?.trim() && fields.Stores?.includes(storeId) && fields["Item Type"] !== "Grouping")
    .map(({ id, fields }: any) => ({ id: id as string, name: fields.Name.trim() as string }))
    .sort((a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name));
}

export async function storeForInsights(storeId: string) {
  const [store, items] = await Promise.all([requestAirtable(`Stores/${storeId}`), itemsForInsights(storeId)]);
  return { storeName: String(store?.fields?.Name || "the company"), items };
}
