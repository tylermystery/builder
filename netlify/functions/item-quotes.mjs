// /api/item-quotes: the order of an item's approved client quotes, and which ones it hides.
// Publishers of a store that offers the item only.
//
//   GET  ?storeId&itemId                        The item's quotes as visitors see them, hidden ones included.
//   POST { storeId, itemId, order, hidden }     Lists of quote ids. The first one shown leads.
//
// The choice applies in every shop that offers the item. Hiding a quote here leaves it approved, and
// one about the company in general still shows with other items.
import { getDatabase } from '@netlify/database';
import { airtable, loadStoreForPublisher } from './store-settings.mjs';
import { approvedQuotes } from './utils/client-quotes.mjs';
import { readQuoteChoice, saveQuoteChoice } from './utils/quote-choices.mjs';
import { sharedEmailInsights } from './utils/shared-email-insights.mjs';
import { isRecordId, requestUser } from './utils/wtf-directory.mjs';

const MOST = 500;
const HEADERS = { 'Cache-Control': 'private, no-store' };
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const inStep = storeId => sharedEmailInsights.sync(getDatabase().pool, storeId);

function ids(value) {
    if (!Array.isArray(value) || value.length > MOST || !value.every(id => typeof id === 'string' && /^[\w-]{1,64}$/.test(id))) fail(400, 'That order isn’t valid.');
    return [...new Set(value)];
}

export function createItemQuotesHandler({ authenticate = requestUser, loadStore = loadStoreForPublisher, loadItem = id => airtable(`tblUA4uuS8IYlhKpD/${id}`), quotesOf = (...about) => approvedQuotes(getDatabase().pool, ...about), sync = inStep, read = readQuoteChoice, write = saveQuoteChoice } = {}) {
    return async function itemQuotes(request) {
        try {
            if (!['GET', 'POST'].includes(request.method)) fail(405, 'Method not allowed.');
            const user = authenticate(request);
            if (!user) fail(401, 'Sign in to arrange quotes.');
            const data = request.method === 'GET' ? Object.fromEntries(new URL(request.url).searchParams) : await request.json().catch(() => null);
            if (!isRecordId(data?.storeId) || !isRecordId(data.itemId)) fail(400, 'Choose an item in the store catalog.');
            await loadStore(data.storeId, user);
            const stores = (await loadItem(data.itemId))?.fields?.Stores || [];
            if (!stores.includes(data.storeId)) fail(403, 'This store doesn’t offer that item.');
            if (request.method === 'POST') {
                const order = ids(data.order);
                await write(data.itemId, { order, hidden: ids(data.hidden).filter(id => order.includes(id)), updatedAt: new Date().toISOString(), updatedBy: user.userId });
                return Response.json({ ok: true }, { headers: HEADERS });
            }
            await sync(data.storeId).catch(error => console.error('[item-quotes] Quotes could not be brought in step.', { name: error?.name }));
            const quotes = await quotesOf(stores.slice(0, 20), data.itemId, await read(data.itemId));
            return Response.json({ quotes }, { headers: HEADERS });
        } catch (error) {
            if (error?.status) return Response.json({ error: error.message }, { status: error.status, headers: HEADERS });
            console.error('[item-quotes]', { name: error?.name, code: typeof error?.code === 'string' ? error.code : null });
            return Response.json({ error: 'Quotes could not be saved or loaded. Try again shortly.' }, { status: 503, headers: HEADERS });
        }
    };
}

export default createItemQuotesHandler();
export const config = { path: '/api/item-quotes' };
