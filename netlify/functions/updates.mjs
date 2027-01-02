// GET /api/updates: everything new in the signed-in person's plans since they last read each of them, at
// most 30 days back: chats and, where they work on the plan, what others changed. Private messages have their
// own list (/api/direct-messages). GET ?count=1 reads only the chats, for the number on the button.
import roster from './utils/plan-email-invites.mjs';
import messageTexts from './utils/message-text.js';
import { inChunks, list } from './utils/daily-digest.mjs';
import { mentionedIds } from '../../utils/notificationRules.mjs';
import { notificationRecords, planKey, readKey, readUntil } from './utils/notification-settings.mjs';
import { guestCanSeeMessage, openPool, readPlanRole, readSharedIds } from './utils/plan-guests.mjs';
import { sources } from './utils/my-calendar.mjs';

const DAY = 86400000, FIRST_LOOK = 14 * DAY, MOST_BACK = 30 * DAY, MOST_CHATS = 20, MOST_CHANGES = 8, TEXT = 220;
const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
const short = text => (text.length > TEXT ? `${text.slice(0, TEXT - 1).trimEnd()}…` : text);
const hasLeft = (plan, id) => { try { return Boolean(JSON.parse(plan.fields['Items with Variations'] || '{}')?.leftCollaborators?.includes(id)); } catch { return false; } };

export const live = {
    authenticate: roster.getActor, records: notificationRecords, plans: sources.plans,
    messages: since => list('Messages', `AND(IS_AFTER(CREATED_TIME(), '${new Date(since).toISOString()}'), {SenderID}!='system')`, ['Content', 'SenderName', 'SenderID', 'SessionID', 'ParentMessageID', 'IsDeleted']),
    messagesById: ids => inChunks(ids, formula => list('Messages', formula, ['Content', 'SenderID', 'SessionID', 'ParentMessageID', 'SenderName', 'IsDeleted'])),
    role: (actor, plan) => readPlanRole(actor, plan), shared: planId => readSharedIds(planId),
    async changes(planIds, since, userId) {
        const { rows } = await (await openPool()).query(`SELECT plan_id, actor_name, changes, created_at FROM plan_replay_events
            WHERE plan_id = ANY($1) AND kind = 'change' AND created_at > $2 AND actor_id IS DISTINCT FROM $3 ORDER BY sequence DESC LIMIT 400`, [planIds, new Date(since), userId]);
        return rows;
    }
};

export function createUpdatesHandler(overrides = {}, now = Date.now) {
    const on = { ...live, ...overrides };
    return async function updates(request) {
        if (request.method !== 'GET') return json(405, { error: 'Method not allowed.' });
        const actor = on.authenticate(request);
        if (!actor) return json(401, { error: 'Sign in to see what’s new in your plans.' });
        const countOnly = new URL(request.url).searchParams.has('count');
        try {
            const at = now();
            const [found, read] = await Promise.all([on.plans(actor.id), on.records.read(readKey(actor.id))]);
            const plans = found.filter(plan => plan.fields.Collaborators?.includes(actor.id) && !hasLeft(plan, actor.id));
            if (!plans.length) return json(200, countOnly ? { chats: 0, forYou: 0 } : { plans: [], chats: 0, forYou: 0, at: new Date(at).toISOString() });
            const since = new Map(plans.map(plan => [plan.id, Math.max(at - MOST_BACK, readUntil(read, plan.id) || at - FIRST_LOOK)]));
            const oldest = Math.min(...since.values());
            const fresh = (await on.messages(oldest)).filter(({ fields, createdTime }) => !fields.IsDeleted && fields.Content && fields.SenderID !== actor.id && Date.parse(createdTime) > (since.get(fields.SessionID?.[0]) ?? Infinity));

            // The start of each chat says what it is about, and whether a guest may read it.
            const known = new Map(fresh.map(message => [message.id, message]));
            for (let depth = 0; depth < 10; depth++) {
                const missing = [...new Set([...known.values()].map(message => message?.fields.ParentMessageID).filter(id => /^rec\w{14}$/.test(id) && !known.has(id)))];
                if (!missing.length) break;
                for (const id of missing) known.set(id, null);
                for (const message of await on.messagesById(missing)) known.set(message.id, message);
            }
            const rootOf = message => {
                let root = message;
                for (let depth = 0; root.fields.ParentMessageID && depth < 10; depth++) {
                    const parent = known.get(root.fields.ParentMessageID);
                    if (!parent?.fields.SessionID?.includes(message.fields.SessionID[0])) break;
                    root = parent;
                }
                return root;
            };
            const roles = new Map(await Promise.all(plans.map(async plan => [plan.id, fresh.some(message => message.fields.SessionID[0] === plan.id) || !countOnly ? await on.role(actor, plan) : null])));
            const works = plan => ['owner', 'editor'].includes(roles.get(plan.id));
            const [changes, ...perPlan] = await Promise.all([
                countOnly ? [] : on.changes(plans.filter(works).map(plan => plan.id), oldest, actor.id).catch(error => { console.error('updates: without plan changes:', error?.message || error); return []; }),
                ...plans.map(async plan => {
                    let messages = fresh.filter(message => message.fields.SessionID[0] === plan.id);
                    if (!messages.length) return { plan, chats: [] };
                    const urgent = new Set((await on.records.read(planKey(plan.id)).catch(() => null))?.urgent || []);
                    if (!works(plan) && roles.get(plan.id) !== 'open') {
                        const shared = await on.shared(plan.id);
                        const seen = await Promise.all(messages.map(message => guestCanSeeMessage(message, { shared, selfId: actor.id, find: id => known.get(id) || null })));
                        messages = messages.filter((_, index) => seen[index]);
                    }
                    const chats = new Map();
                    for (const message of messages.sort((a, b) => a.createdTime.localeCompare(b.createdTime))) {
                        const root = rootOf(message);
                        const chat = chats.get(root.id) || { id: root.id, about: root === message ? '' : short(messageTexts.messageText(root.fields.Content)), count: 0, mentioned: false, urgent: false };
                        chat.count++;
                        chat.mentioned ||= mentionedIds(message.fields.Content, [{ id: actor.id, name: actor.name }]).size > 0;
                        chat.urgent ||= urgent.has(message.id);
                        chat.last = { from: message.fields.SenderName || 'Someone', text: short(messageTexts.messageText(message.fields.Content)), at: message.createdTime };
                        chats.set(root.id, chat);
                    }
                    return { plan, chats: [...chats.values()] };
                })
            ]);
            const byNeed = (a, b) => Number(b.urgent || b.mentioned) - Number(a.urgent || a.mentioned) || b.last.at.localeCompare(a.last.at);
            const result = perPlan.map(({ plan, chats }) => {
                // The history has the chats too; they are listed already.
                const changed = changes.filter(row => row.plan_id === plan.id && +new Date(row.created_at) > since.get(plan.id))
                    .flatMap(row => (row.changes || []).filter(change => change.text && change.type !== 'chat').map(change => ({ by: row.actor_name || 'Someone', text: short(change.text), at: new Date(row.created_at).toISOString() })));
                const needs = chats.filter(chat => chat.urgent || chat.mentioned).length;
                return { id: plan.id, name: plan.fields.Name || 'Untitled plan', chats: chats.sort(byNeed).slice(0, MOST_CHATS), chatCount: chats.length, forYou: needs, changes: changed.slice(0, MOST_CHANGES), changeCount: changed.length,
                    at: [chats.map(chat => chat.last.at), changed.map(change => change.at)].flat().sort().at(-1) || '' };
            }).filter(plan => plan.chatCount || plan.changeCount).sort((a, b) => Number(b.forYou > 0) - Number(a.forYou > 0) || b.at.localeCompare(a.at));
            const totals = { chats: result.reduce((sum, plan) => sum + plan.chatCount, 0), forYou: result.reduce((sum, plan) => sum + plan.forYou, 0) };
            return json(200, countOnly ? totals : { plans: result, ...totals, at: new Date(at).toISOString() });
        } catch (error) {
            console.error('updates failed:', error?.message || error);
            return json(503, { error: 'Your updates couldn’t be loaded. Please try again.' });
        }
    };
}

export default createUpdatesHandler();
export const config = { path: '/api/updates' };
