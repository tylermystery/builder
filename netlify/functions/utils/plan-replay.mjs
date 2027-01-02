import { isDeepStrictEqual } from 'node:util';
import { describePlanChanges } from '../../../utils/planMerge.js';

export const recordId = /^rec[A-Za-z0-9]{10,20}$/;
export const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export const planTables = {
    Sessions: ['Name', 'Items with Variations', 'Collaborators', 'Guest Count', 'Goals', 'Stores', 'Date', 'Archived', 'LinkedItem', 'LinkedPackage', 'LinkedEvent', 'Status', 'PaymentHistory', 'Payment History', 'Amount Received', 'StreamLink', 'StreamPlatform', 'StreamStatus', 'StreamMetadata', 'Stream_URL', 'Stream_Platform', 'Stream_Status', 'Agora_Channel', 'Stream_Start_Time', 'Stream_End_Time', 'IsTopLevel', 'ParentPlan'],
    Tasks: ['Name', 'Description', 'Status', 'DueDate', 'DueTime', 'Assignee', 'ProjectId', 'ParentTask', 'Priority', 'Order', 'LinkedItem', 'CreatedTime'],
    Messages: ['SessionID', 'SenderID', 'SenderName', 'Content', 'Item Link', 'Timestamp', 'IsDeleted', 'ParentMessageID', 'Reactions', 'EditedAt', 'IsAdmin', 'IsFlagged'],
    Collaborator_Permissions: ['ProjectId', 'UserId', 'Role']
};

const sensitive = /^(?:agora.?token|access.?token|refresh.?token|invite.?token|password|secret|api.?key|authorization|client.?secret|card.?number|cvc|cvv)$/i;
const serialized = new Set(['Items with Variations', 'PaymentHistory', 'Payment History', 'StreamMetadata']);
const sanitize = (value) => {
    if (Array.isArray(value)) return value.map(sanitize);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).filter(([key]) => !sensitive.test(key)).map(([key, entry]) => [key, sanitize(entry)]));
};

export function projectRecord(table, record, planId) {
    if (!record?.fields) return null;
    const fields = Object.fromEntries(Object.entries(record.fields).filter(([key]) => planTables[table].includes(key) && !sensitive.test(key)).map(([key, value]) => {
        if (typeof value === 'string' && serialized.has(key)) {
            try { return [key, sanitize(JSON.parse(value))]; } catch { return [key, null]; }
        }
        return [key, sanitize(value)];
    }));
    const link = table === 'Messages' ? 'SessionID' : table === 'Sessions' ? null : 'ProjectId';
    if (link) fields[link] = fields[link]?.filter(id => id === planId) || [];
    return { id: record.id, fields };
}

export function linkedPlans(table, record) {
    if (!record?.fields) return [];
    if (table === 'Sessions') return recordId.test(record.id || '') ? [record.id] : [];
    const links = record.fields[table === 'Messages' ? 'SessionID' : 'ProjectId'];
    return Array.isArray(links) ? links.filter(id => typeof id === 'string' && recordId.test(id)) : [];
}

function reactionPairs(value) {
    try {
        return new Set(Object.entries(JSON.parse(value || '{}')).flatMap(([emoji, users]) =>
            Array.isArray(users) ? users.map(user => JSON.stringify([emoji, user])) : []));
    } catch { return new Set(); }
}

export function describeRecordChange(table, previous, current) {
    const before = previous?.fields || {};
    const after = current?.fields || {};
    const itemId = (after['Item Link'] || before['Item Link'] || after.LinkedItem || before.LinkedItem)?.[0];
    if (table === 'Messages') {
        const note = (text) => ({ type: 'chat', text, ...(itemId ? { itemId } : {}) });
        const noun = String(after.Content || before.Content || '').startsWith('[PLAN_COMMENT:') ? 'comment' : after.ParentMessageID || before.ParentMessageID ? 'reply' : 'message';
        if (!previous) return [note(`Posted a ${noun}`)];
        if (!current || (!before.IsDeleted && after.IsDeleted)) return [note(`Deleted a ${noun}`)];
        const oldReactions = reactionPairs(before.Reactions);
        const newReactions = reactionPairs(after.Reactions);
        const changes = [];
        if (before.Content !== after.Content) changes.push(note(`Edited a ${noun}`));
        for (const reaction of newReactions) if (!oldReactions.has(reaction)) changes.push(note(`Added ${JSON.parse(reaction)[0]} to a ${noun}`));
        for (const reaction of oldReactions) if (!newReactions.has(reaction)) changes.push(note(`Removed ${JSON.parse(reaction)[0]} from a ${noun}`));
        return changes.length ? changes : [note(`Updated a ${noun}`)];
    }
    const verb = !previous ? 'Created' : !current ? 'Deleted' : 'Updated';
    if (table === 'Tasks') {
        const label = `task “${String(after.Name || before.Name || 'Untitled').slice(0, 100)}”`;
        const text = previous && current && before.Status !== after.Status ? `Changed ${label} status to ${after.Status || 'unset'}`
            : previous && current && before.Order !== after.Order ? `Reordered ${label}` : `${verb} ${label}`;
        return [{ type: 'task', text, ...(itemId ? { itemId } : {}) }];
    }
    if (table === 'Collaborator_Permissions') return [{ type: 'group', text: !previous ? `Added a collaborator (${after.Role || 'member'})` : !current ? 'Removed a collaborator' : `Changed a collaborator’s role to ${after.Role || 'member'}` }];
    if (!previous || !current) return [{ type: 'details', text: `${verb} the plan` }];
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(key => !isDeepStrictEqual(before[key], after[key]));
    return keys.flatMap(key => {
        if (key !== 'Items with Variations') return [{ type: key === 'Collaborators' ? 'group' : 'details', text: key === 'Archived' ? after.Archived ? 'Archived the plan' : 'Restored the plan' : `Changed ${key}` }];
        const oldData = before[key] || {};
        const newData = after[key] || {};
        const name = id => newData.aiRecords?.[id]?.fields?.Name || oldData.aiRecords?.[id]?.fields?.Name || 'an item';
        let changes;
        try { changes = describePlanChanges(oldData, newData, name); } catch { changes = []; }
        const oldReactions = oldData.itemReactions || {};
        const newReactions = newData.itemReactions || {};
        for (const id of new Set([...Object.keys(oldReactions), ...Object.keys(newReactions)])) {
            const pairs = entry => new Set(Object.entries(entry || {}).flatMap(([userId, emojis]) =>
                [].concat(emojis || []).filter(emoji => typeof emoji === 'string').map(emoji => JSON.stringify([emoji, userId]))));
            const oldPairs = pairs(oldReactions[id]);
            const newPairs = pairs(newReactions[id]);
            for (const reaction of newPairs) if (!oldPairs.has(reaction)) changes.push({ type: 'reaction', itemId: id, text: `Added ${JSON.parse(reaction)[0]} to “${name(id)}”` });
            for (const reaction of oldPairs) if (!newPairs.has(reaction)) changes.push({ type: 'reaction', itemId: id, text: `Removed ${JSON.parse(reaction)[0]} from “${name(id)}”` });
        }
        return changes.length ? changes : [{ type: 'details', text: 'Updated plan items or details' }];
    });
}

export async function appendPlanRecords(client, planId, actor, changes, records, operationId = null) {
    if (!records.length) return;
    await client.query(`INSERT INTO plan_replay_events (plan_id, operation_id, kind, actor_id, actor_name, changes, records)
        VALUES ($1, $2, 'change', $3, $4, $5, $6)`, [planId, operationId, actor?.id || actor?.userId || null,
        actor?.name?.slice(0, 100) || (actor ? 'A collaborator' : 'System'), JSON.stringify(changes), JSON.stringify(records)]);
}

export function buildPlanChanges(table, pairs, planId) {
    const changes = [];
    const records = [];
    for (const { previous, current } of pairs) {
        const before = linkedPlans(table, previous).includes(planId) ? projectRecord(table, previous, planId) : null;
        const after = linkedPlans(table, current).includes(planId) ? projectRecord(table, current, planId) : null;
        if (isDeepStrictEqual(before, after)) continue;
        records.push({ table, id: (after || before).id, before, after });
        changes.push(...describeRecordChange(table, before, after));
    }
    return { changes, records };
}

export function replayPlan(events) {
    const records = new Map();
    for (const event of events) {
        for (const change of event.records) {
            const key = `${change.table}/${change.id}`;
            if (change.after) records.set(key, change.after);
            else records.delete(key);
        }
    }
    return records;
}
