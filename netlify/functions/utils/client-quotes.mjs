import { isRecordId } from './plan-packages.mjs';
import { publicQuote } from '../../../utils/quoteIdentity.mjs';
import { orderQuotes, readQuoteChoice } from './quote-choices.mjs';

const MOST = 30;

/** An item's approved quotes as visitors see them, in the publishers' order. Hidden ones are marked, for the caller to leave out. */
export async function approvedQuotes(pool, stores, itemId, choice) {
    const { rows } = await pool.query(`SELECT id, item_id, text, permission, credit, public_label, client_name, client_company, client_email FROM email_insights
        WHERE store_id = ANY($1::text[]) AND kind = 'quote' AND status = 'approved' AND permission <> 'declined' AND text IS NOT NULL AND (item_id = $2 OR item_id IS NULL)
        ORDER BY item_id IS NULL, said_at DESC NULLS LAST, id LIMIT 200`, [stores, itemId]);
    return orderQuotes(rows.map(row => ({ id: row.id, ...publicQuote(row), general: !row.item_id })), choice);
}

/** Approved client quotes and answers about one item, then ones about its store in general. Only what visitors may see leaves here. */
export async function clientQuotes(request, pool, bringInStep = async () => {}, choiceOf = readQuoteChoice) {
    const params = new URL(request.url).searchParams;
    const itemId = params.get('itemId');
    const stores = (params.get('stores') || '').split(',').filter(Boolean);
    if (request.method !== 'GET') return Response.json({ error: 'Method not allowed.' }, { status: 405 });
    if (!isRecordId(itemId) || !stores.length || stores.length > 20 || !stores.every(isRecordId)) return Response.json({ error: 'Choose an item.' }, { status: 400 });
    try {
        await bringInStep(stores);
        const [quotes, { rows: faqs }] = await Promise.all([choiceOf(itemId).then(choice => approvedQuotes(pool, stores, itemId, choice)),
        pool.query(`SELECT item_id, text, answer FROM email_insights
            WHERE store_id = ANY($1::text[]) AND kind = 'faq' AND status = 'approved' AND text IS NOT NULL AND answer IS NOT NULL AND (item_id = $2 OR item_id IS NULL)
            ORDER BY item_id IS NULL, times_asked DESC, id LIMIT 8`, [stores, itemId])]);
        // Short, so a quote taken off the site is gone within a minute.
        return Response.json({ quotes: quotes.filter(quote => !quote.hidden).slice(0, MOST).map(({ text, credit, general }) => ({ text, credit, general })), faqs: faqs.map(row => ({ question: row.text, answer: row.answer, general: !row.item_id })) }, { headers: { 'Cache-Control': 'public, max-age=60' } });
    } catch (error) {
        console.error('[client-quotes] Quotes could not be loaded.', { name: error?.name, code: typeof error?.code === 'string' ? error.code : null });
        return Response.json({ error: 'Quotes are unavailable.' }, { status: 503 });
    }
}
