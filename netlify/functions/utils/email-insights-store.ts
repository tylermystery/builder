import { accessTokenForConnection, gmailRequest } from "./crm-google.js";
import { requestAirtable } from "./plan-packages.mjs";
import { availableItems } from "./public-index.mjs";

type Mailbox = { encrypted_refresh_token: string; token_iv: string; token_tag: string };

// A long search can briefly read faster than Gmail allows, so wait and try again before giving up.
async function patiently<T>(request: () => Promise<T>): Promise<T> {
  for (const wait of [2000, 8000]) {
    try {
      return await request();
    } catch (error) {
      const { status = 0, reason = "" } = error as { status?: number; reason?: string };
      if (status !== 429 && status < 500 && !/ratelimit/i.test(reason)) throw error;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
  return request();
}

export const insightGmail = {
  accessToken: (mailbox: Mailbox) =>
    accessTokenForConnection({ encryptedRefreshToken: mailbox.encrypted_refresh_token, tokenIv: mailbox.token_iv, tokenTag: mailbox.token_tag }),
  listThreads: (token: string, params: URLSearchParams) => patiently(() => gmailRequest(token, "/threads", params)),
  getThread: (token: string, id: string) => patiently(() => gmailRequest(token, `/threads/${encodeURIComponent(id)}`, new URLSearchParams({ format: "full" }))),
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
