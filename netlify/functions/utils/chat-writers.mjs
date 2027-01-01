/**
 * Who wrote in the chat this message belongs to: its first message and every reply under it.
 * @param get reads a path in Airtable and returns the answer, or null when it isn't there
 */
export async function chatWriters(message, planId, get) {
    const inPlan = record => record?.fields?.SessionID?.includes(planId);
    let root = message;
    for (let depth = 0; root.fields.ParentMessageID && depth < 10; depth++) {
        const parent = await get(`Messages/${root.fields.ParentMessageID}`);
        if (!inPlan(parent)) break;
        root = parent;
    }
    const found = new Map([[root.id, root]]);
    let level = [root.id];
    for (let depth = 0; level.length && depth < 10; depth++) {
        const replies = [];
        for (let i = 0; i < level.length; i += 50) {
            const query = new URLSearchParams({ filterByFormula: `OR(${level.slice(i, i + 50).map(id => `{ParentMessageID}='${id}'`).join(',')})` });
            let offset;
            do {
                if (offset) query.set('offset', offset);
                const page = await get(`Messages?${query}`);
                if (!page) throw new Error('Failed to fetch the chat from Airtable.');
                replies.push(...page.records);
                offset = page.offset;
            } while (offset);
        }
        const fresh = replies.filter(record => inPlan(record) && !found.has(record.id));
        for (const record of fresh) found.set(record.id, record);
        level = fresh.map(record => record.id);
    }
    return { root, writers: new Set([...found.values()].filter(record => !record.fields.IsDeleted).map(record => record.fields.SenderID)) };
}
