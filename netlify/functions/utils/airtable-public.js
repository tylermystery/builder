// What browsers may see of the shared catalog and store records.
//
// CommonJS so both the classic airtable-backup function and the modern
// airtable-data endpoint return exactly the same view of a record.

// Links to other people's plans, chats and accounts. A plan's record id is what
// lets someone open that plan, so these lists must not travel with an item or store.
const HIDDEN_ITEM_FIELDS = new Set([
    'Liked By Users', 'ReviewQueue', 'ItemMessages', 'Messages', 'Sessions', 'Tasks',
    'SessionRecordID (from Session Record ID)', 'Internal vendor notes'
]);
const HIDDEN_STORE_FIELDS = new Set(['Sessions', 'Users', 'Users copy', 'ContactEmail']);

const without = (fields, hidden) => Object.fromEntries(Object.entries(fields || {}).filter(([key]) => !hidden.has(key)));

const publicItem = record => ({ ...record, fields: without(record.fields, HIDDEN_ITEM_FIELDS) });

// `userId` is the verified signed-in user, if any. The dashboard link is a key to
// the store's dashboard, so only that store's publishers receive it.
function publicStore(record, userId = null) {
    const fields = without(record.fields, HIDDEN_STORE_FIELDS);
    const publishers = Array.isArray(fields.PublishPermission) ? fields.PublishPermission : [];
    if (!userId || !publishers.includes(userId)) delete fields.OwnerDashboardID;
    const details = fields['Store Details json'];
    if (typeof details === 'string') {
        try {
            const parsed = JSON.parse(details);
            if (parsed && typeof parsed === 'object') {
                delete parsed.notifications; // private alert address
                fields['Store Details json'] = JSON.stringify(parsed);
            }
        } catch { /* not JSON; the app ignores it too */ }
    }
    return { ...record, fields };
}

module.exports = { HIDDEN_ITEM_FIELDS, HIDDEN_STORE_FIELDS, publicItem, publicStore };
