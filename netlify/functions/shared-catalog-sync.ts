// netlify/functions/shared-catalog-sync.ts
//
// Scheduled backup for the shared store catalog record (see
// ./utils/shared-catalog.ts). The catalog API already syncs on every read and
// write; this run also covers changes made by other functions, such as
// reactions added from an emailed digest, and brings a newly published release
// up to date even before anyone opens a store.
import { syncAllSharedStores } from "./utils/shared-catalog.js";

export default async (_req: Request, context?: { deploy?: { published?: boolean } }) => {
  // Only the live release syncs; scheduled runs elsewhere do nothing.
  if (context?.deploy?.published === false) return new Response(null, { status: 204 });
  await syncAllSharedStores({ force: true });
  return new Response(null, { status: 204 });
};

export const config = { schedule: "*/10 * * * *" };
