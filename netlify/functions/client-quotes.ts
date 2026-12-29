import { getDatabase } from "@netlify/database";
import { clientQuotes } from "./utils/client-quotes.mjs";

export default (req: Request) => clientQuotes(req, getDatabase().pool);

export const config = { path: "/api/client-quotes" };
