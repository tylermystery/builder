// What a signed-in publisher may change with the catalog tools: WTF publishers everything, a
// store's publishers their own stores' items, and any publisher an item that is in no store.
import { isWtfPublisher, requestUser } from './wtf-directory.mjs';

const ids = value => (Array.isArray(value) ? value : []);

async function readStores() {
    const response = await fetch(`https://api.airtable.com/v0/${process.env.BASE_ID}/Stores?${new URLSearchParams([['fields[]', 'PublishPermission']])}`, {
        headers: { Authorization: `Bearer ${process.env.AIRTABLE_PAT}` }, signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error(`Could not read stores: ${response.status}`);
    return (await response.json()).records;
}

/** Resolves to `{ canChange(item) }` for a publisher, or to the Response that turns anyone else away. */
export async function requirePublisher(request, { isWtf = isWtfPublisher, stores = readStores } = {}) {
    const refuse = (status, error) => ({ refused: Response.json({ error }, { status }) });
    const user = requestUser(request);
    if (!user) return refuse(401, 'Sign in as a publisher to use this tool.');
    if (await isWtf(user)) return { user, canChange: () => true };
    const mine = new Set((await stores()).filter(store => ids(store.fields?.PublishPermission).includes(user.userId)).map(store => store.id));
    if (!mine.size) return refuse(403, 'Only publishers can use this tool.');
    return { user, canChange: item => { const listed = ids(item?.fields?.Stores); return !listed.length || listed.some(id => mine.has(id)); } };
}
