// Decides which Airtable reads a browser may make.
//
// The app describes a read with the same table, filter and sort parameters it
// always used. Nothing is forwarded as written: the request must match one of the
// shapes below, and the upstream query is rebuilt from the parts that were checked.
//
// Access follows the app's existing model: a plan's record id is the key that opens
// it, while anything that looks up plans or messages *by person* needs that person.
import shared from './airtable-public.js';

const { HIDDEN_ITEM_FIELDS, HIDDEN_STORE_FIELDS, publicItem, publicStore } = shared;

export const ITEMS_TABLE = 'tblUA4uuS8IYlhKpD';
const ID = 'rec[A-Za-z0-9]{10,20}';
const exact = source => new RegExp(`^${source}$`);
const isId = value => exact(ID).test(value || '');

const RECORD_IDS = exact(`OR\\((?:RECORD_ID\\(\\) ?= ?'${ID}'(?:, ?(?=R))?)+\\)`);
const MAX_IDS = 400;

const PLAN_MESSAGES = `FIND\\('(${ID})', \\{SessionID_Rollup\\}\\)`;
const COMMENT_TAG = `FIND\\('\\[PLAN_COMMENT:[^'"\\\\{}()]{0,200}', \\{Content\\}\\)(?: > 0)?`;
const HAS_ITEM = `\\{Item Link\\} != ''`;
const MESSAGE_FILTERS = [
    exact(PLAN_MESSAGES),
    exact(`AND\\(${PLAN_MESSAGES}, ${HAS_ITEM}\\)`),
    exact(`AND\\(${PLAN_MESSAGES}, ${COMMENT_TAG}\\)`),
    exact(`AND\\(${PLAN_MESSAGES}, OR\\(${HAS_ITEM}, ${COMMENT_TAG}\\)\\)`)
];
const REPLIES = exact(`\\{ParentMessageID\\} ?= ?'${ID}'`);
const BY_SENDER = exact(`\\{SenderID\\} ?= ?'([A-Za-z0-9_-]{6,100})'`);

const MEMBER = `FIND\\('(${ID})', ARRAYJOIN\\(\\{Collaborators\\}\\)\\)`;
const MY_PLANS = exact(MEMBER);
const MY_PLANS_OR_STORE = exact(`OR\\(${MEMBER}, FIND\\('${ID}', ARRAYJOIN\\(\\{Stores\\}\\)\\)\\)`);
const MEMBER_LIST = `FIND\\("(${ID})", ARRAYJOIN\\(\\{Collaborators\\}, ","\\)\\)`;
const MY_ACTIVE_PLANS = exact(`AND\\((?:${MEMBER_LIST}|AND\\(${MEMBER_LIST}, FIND\\("${ID}", ARRAYJOIN\\(\\{Stores\\}, ","\\)\\)\\)), OR\\(\\{Archived\\} = FALSE\\(\\), \\{Archived\\} = BLANK\\(\\)\\)\\)`);

const PLAN_LINK = `FIND\\('(${ID})', ARRAYJOIN\\(\\{ProjectId\\}\\)\\)`;
const PLAN_TASKS = exact(PLAN_LINK);
const PLAN_ROLES = exact(`(?:${PLAN_LINK}|AND\\(${PLAN_LINK}, FIND\\('${ID}', ARRAYJOIN\\(\\{UserId\\}\\)\\)\\))`);

const TABLES = {
    [ITEMS_TABLE]: { single: true, open: true, hidden: HIDDEN_ITEM_FIELDS, clean: publicItem, filters: [RECORD_IDS] },
    Stores: { open: true, hidden: HIDDEN_STORE_FIELDS, clean: publicStore, filters: [RECORD_IDS] },
    Image_Gallery: { only: ['ImageURL'], sorts: ['isBestOf'], filters: [RECORD_IDS] },
    Users: { only: ['Name'], filters: [RECORD_IDS] },
    Sessions: { single: true, filters: [RECORD_IDS], mine: [MY_PLANS, MY_PLANS_OR_STORE, MY_ACTIVE_PLANS] },
    Messages: { single: true, sorts: ['Timestamp'], filters: [...MESSAGE_FILTERS, REPLIES], sender: BY_SENDER },
    Tasks: { sorts: ['Order', 'DueDate'], plan: PLAN_TASKS },
    Collaborator_Permissions: { filters: [PLAN_ROLES] }
};

const refuse = (status, error) => ({ status, error });
const whole = (value, max) => /^\d{1,3}$/.test(value) && Number(value) >= 1 && Number(value) <= max;

/**
 * @param {string} table
 * @param {string|null} record - a single record id, or null for a list
 * @param {URLSearchParams} params
 * @param {{ userId?: string|null, guestId?: string|null }} who - verified user, or this browser's guest id
 * @returns {{ status, error } | { path, clean, planId? }} `planId` means "return every
 *   record whose ProjectId holds this plan"; Airtable cannot filter linked ids itself.
 *   `own` marks a person's own messages, and `planHint` the plan whose messages are read.
 */
export function planAirtableRead(table, record, params, { userId = null, guestId = null } = {}) {
    const rules = Object.hasOwn(TABLES, table) ? TABLES[table] : null;
    if (!rules) return refuse(404, 'Unknown data');
    const clean = row => (rules.clean ? rules.clean(row, userId) : row);
    if (record) return rules.single && isId(record) ? { path: `${table}/${record}`, clean } : refuse(400, 'Invalid record');

    const query = new URLSearchParams();
    const filter = params.get('filterByFormula');
    let planId;
    if (filter) {
        const mine = rules.mine?.map(shape => filter.match(shape)).find(Boolean);
        const sender = rules.sender && filter.match(rules.sender);
        const plan = rules.plan && filter.match(rules.plan);
        if (mine) {
            if (!userId) return refuse(401, 'Sign in to see your plans');
            if (mine.slice(1).some(id => id && id !== userId)) return refuse(403, 'You can only list your own plans');
            // Matching store ids never worked here: Airtable joins store *names*. Ask only for the
            // part that does, so a store id cannot be used to reach other people's plans.
            query.set('filterByFormula', MY_PLANS_OR_STORE.test(filter) ? `FIND('${userId}', ARRAYJOIN({Collaborators}))` : filter);
        } else if (sender) {
            if (sender[1] !== userId && (isId(sender[1]) || sender[1] !== guestId)) return refuse(403, 'You can only list your own chats');
            query.set('filterByFormula', filter);
        } else if (plan) {
            planId = plan[1];
        } else if (rules.filters?.some(shape => shape.test(filter))) {
            if ((filter.match(/RECORD_ID/g) || []).length > MAX_IDS) return refuse(400, 'Too many records requested');
            query.set('filterByFormula', filter);
        } else return refuse(400, 'Unsupported query');
    } else if (!rules.open) return refuse(400, 'Unsupported query');

    const requested = params.getAll('fields[]');
    const fields = rules.only || requested.filter(name => !rules.hidden?.has(name));
    // Needed to tell whether a guest may see each message (see onlyVisible in airtable-data.mjs).
    if (table === 'Messages' && fields.length) for (const name of ['SessionID', 'ParentMessageID', 'SenderID', 'Content']) if (!fields.includes(name)) fields.push(name);
    if (fields.length > 60 || fields.some(name => name.length > 80) || (requested.length && !fields.length)) return refuse(400, 'Unsupported fields');
    if (planId && fields.length && !fields.includes('ProjectId')) fields.push('ProjectId');
    fields.forEach(name => query.append('fields[]', name));

    for (let i = 0; i < 2; i++) {
        const field = params.get(`sort[${i}][field]`);
        if (field === null) break;
        if (!rules.sorts?.includes(field)) return refuse(400, 'Unsupported sort');
        query.set(`sort[${i}][field]`, field);
        query.set(`sort[${i}][direction]`, params.get(`sort[${i}][direction]`) === 'desc' ? 'desc' : 'asc');
    }
    for (const [key, max] of [['pageSize', 100], ['maxRecords', 100]]) {
        const value = params.get(key);
        if (value === null) continue;
        if (!whole(value, max)) return refuse(400, 'Unsupported page');
        query.set(key, value);
    }
    const offset = params.get('offset');
    if (offset !== null && !planId) {
        if (!/^[A-Za-z0-9/_-]{1,120}$/.test(offset)) return refuse(400, 'Unsupported page');
        query.set('offset', offset);
    }
    const own = Boolean(rules.sender && filter?.match(rules.sender));
    return { path: `${table}?${query}`, clean, planId, own, planHint: planId || filter?.match(/FIND\('(rec[A-Za-z0-9]{10,20})', \{SessionID_Rollup\}\)/)?.[1] };
}
