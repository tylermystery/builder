function tally() {
    return { done: 0, total: 0 };
}

function count(tally, done) {
    tally.total++;
    if (done) tally.done++;
}

function summarize(done, total) {
    const status = !total ? 'empty' : done === total ? 'complete' : done ? 'in-progress' : 'open';
    return { done, total, status, percent: total ? Math.floor(done / total * 100) : 0 };
}

/** @param {number} games - games and questions finished on the plan. Each is one more thing done, once there is something to do. */
export function calculatePlanCompletion(itemIds, completedItems, archivedItems, conversations, games = 0) {
    const byItem = new Map();
    for (const itemId of itemIds) {
        if (!archivedItems?.has(itemId)) byItem.set(itemId, { done: Number(!!completedItems?.has(itemId)), total: 1 });
    }
    const counts = { items: tally(), tasks: tally(), chats: tally(), rsvps: tally(), games: tally() };
    let done = 0;
    for (const item of byItem.values()) done += item.done;

    for (const entry of conversations) {
        count(counts[entry.type], entry.done);
        if (entry.done) done++;
        for (const itemId of new Set(entry.itemIds)) {
            const item = byItem.get(itemId);
            if (item) count(item, entry.done);
        }
    }
    for (const [itemId, item] of byItem) {
        const summary = summarize(item.done, item.total);
        byItem.set(itemId, summary);
        count(counts.items, summary.status === 'complete');
    }
    const work = byItem.size + conversations.length;
    const played = work ? games : 0; // playing alone doesn't settle an empty plan
    counts.games = { done: played, total: played };
    return { ...summarize(done + played, work + played), byItem, counts };
}

/**
 * The event's date and description as tasks, for collaborators. They count once the plan has
 * something on it, whether or not they are filled in: a date nobody has set is still to decide.
 * @param {Map} details - the plan's details; `_taskStatuses` holds what was chosen for each
 */
export function planDetailTasks(details, started) {
    if (!started && !details.get('date') && !details.get('goals')) return [];
    const statuses = details.get('_taskStatuses') || {};
    return [['date', 'Event date'], ['goals', 'Description']].map(([id, name]) => {
        const status = statuses[`detail:${id}`] || 'none';
        return { type: 'tasks', id, name, status, done: ['gtg', 'no-action'].includes(status), itemIds: [] };
    });
}

/**
 * RSVPs as tasks. An answer (yes, no or maybe) is good to go unless a host marked it otherwise; without
 * one it is still open, unless a host settled it for them.
 * @param {{ id: string, inviteId?: string, name: string, response: string|null }[]} people
 */
export function planRsvpTasks(people, statuses = {}) {
    return people.map(person => {
        const status = statuses[`rsvp:${person.id}`] || statuses[`rsvp:${person.inviteId}`] || (person.response ? 'gtg' : 'none');
        return { ...person, type: 'rsvps', status, done: ['gtg', 'no-action'].includes(status), itemIds: [] };
    });
}

/** What's left to decide and how much is settled: "7 TBD · 41% settled". */
export function planStatusText({ done, total, percent }) {
    if (!total) return 'Nothing here yet';
    return done === total ? 'All settled' : `${total - done} TBD · ${percent}% settled`;
}
