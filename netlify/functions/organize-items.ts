// /api/organize-items: bulk category and tag changes for a store's items.
// See ./utils/organize-items-handler.mjs.
import { getDatabase } from "@netlify/database";
import { createOrganizeItemsHandler } from "./utils/organize-items-handler.mjs";
import { syncAllSharedStores } from "./utils/shared-catalog.js";

type Context = { waitUntil?: (promise: Promise<unknown>) => void };

export default createOrganizeItemsHandler({
  getPool: () => getDatabase().pool,
  // Copy the new versions to the shared catalog record, as /api/public-catalog does.
  afterWrite: async (context?: Context) => {
    const sync = syncAllSharedStores({ force: true }).catch((error: unknown) => console.error("[organize-items] sync", error));
    if (context?.waitUntil) context.waitUntil(sync);
    else await Promise.race([sync, new Promise((resolve) => setTimeout(resolve, 8000))]);
  },
});

export const config = { path: "/api/organize-items" };
