// Keeps some database rows the same in every release.
//
// Each release starts with its own, empty copy of the database, so rows written in one are missing
// in the next. Here they are also kept in one shared record per plan or event in Netlify Blobs
// (shared-record.mjs), and `sync` brings the two in step both ways, so the rest of the code can keep
// querying the tables.
//
//   { <kind>: { <id>: { ...entry } | { removedAt } } }
//
// A removed row leaves `removedAt`, the time of the row that was removed, so an older copy can't
// bring it back while adding it again later still works.
//
// A kind says how its rows are stored:
//   select            a query for the rows of $1
//   id(row)           what the row is called in the record
//   entry(row)        what is kept of it
//   at(entry)         when it last changed, in ms
//   join(a, b)        one entry out of the shared one (a) and this database's (b)
//   save(key, id, e)  [sql, values] that puts it in the database
//   drop(key, id, e)  [sql, values] that takes it out
import { isDeepStrictEqual } from 'node:util';

const FRESH_MS = 1500;

export const toMs = value => { const time = value ? new Date(value).getTime() : NaN; return Number.isFinite(time) ? time : 0; };
export const toIso = value => (value ? new Date(toMs(value)).toISOString() : null);

/** One kind's entries from the shared record and this database, put together. */
function mergeKind(kind, shared = {}, local = {}) {
    const merged = { ...shared };
    for (const [id, ours] of Object.entries(local)) {
        const theirs = shared[id];
        if (!theirs) merged[id] = ours;
        else if (!theirs.removedAt) merged[id] = kind.join(theirs, ours);
        else if (kind.at(ours) > toMs(theirs.removedAt)) merged[id] = ours;
    }
    return merged;
}

export function mergeRows(kinds, record, local) {
    // Anything a later release keeps in the record stays in it.
    return { ...record, ...Object.fromEntries(Object.entries(kinds).map(([name, kind]) => [name, mergeKind(kind, record?.[name], local[name])])) };
}

/**
 * @param kinds      see above
 * @param records    the shared records (shared-record.mjs)
 * @param recordKey  the record a plan or event is kept in
 * @param recover    entries to add where neither side knows anything: async key => { kind: { id: entry } } or null
 * @param beforeSave runs before a changed record is saved
 */
export function createSharedRows({ kinds, records, recordKey = key => key, recover = async () => null, beforeSave = async () => {} }) {
    const recent = new Map();
    const query = `SELECT ${Object.entries(kinds).map(([name, { select }]) => `(SELECT json_agg(found) FROM (${select}) found) AS "${name}"`).join(', ')}`;

    async function readLocal(pool, key) {
        const { rows: [found] } = await pool.query(query, [key]);
        return Object.fromEntries(Object.entries(kinds).map(([name, kind]) =>
            [name, Object.fromEntries((found?.[name] || []).map(row => [kind.id(row), kind.entry(row)]))]));
    }

    function combine(record, local, recovered, edit = merged => merged) {
        const merged = mergeRows(kinds, record, local);
        for (const [name, entries] of Object.entries(recovered || {})) merged[name] = { ...entries, ...merged[name] };
        const next = edit(merged);
        const changed = record ? !isDeepStrictEqual(mergeRows(kinds, record, {}), next) : Object.keys(kinds).some(name => Object.keys(next[name]).length);
        return { next, changed };
    }

    /** Save what `edit` makes of the merged record. Returns the record as saved. */
    async function change(key, local, edit) {
        const recovered = await recover(key);
        return records.change(recordKey(key), async record => {
            const { next, changed } = combine(record, local, recovered, edit);
            if (!changed) return undefined;
            await beforeSave(key, next);
            return next;
        });
    }

    async function writeLocal(pool, key, local, record) {
        for (const [name, kind] of Object.entries(kinds)) {
            // In a fixed order, so two requests doing this at once wait for each other instead of deadlocking.
            for (const [id, entry] of Object.entries(record?.[name] || {}).sort(([a], [b]) => (a < b ? -1 : 1))) {
                const ours = local[name][id];
                if (entry.removedAt) { if (ours) await pool.query(...kind.drop(key, id, entry)); }
                else if (!isDeepStrictEqual(entry, ours)) await pool.query(...kind.save(key, id, entry));
            }
        }
    }

    async function bringInStep(pool, key) {
        const record = await records.read(recordKey(key));
        const recovered = await recover(key);
        const local = await readLocal(pool, key);
        await writeLocal(pool, key, local, combine(record, local, recovered).changed ? await change(key, local) : record);
    }

    return {
        /**
         * Bring this database and the shared record in step. Never throws: without the record, this
         * release's own rows still work. Checks within a moment of each other are done once, unless `fresh`.
         */
        async sync(key, pool, { fresh = false } = {}) {
            const known = recent.get(key);
            if (!fresh && known && known.pool === pool && Date.now() - known.at < FRESH_MS) return known.done;
            const done = bringInStep(pool, key).then(() => true, error => {
                console.error('People could not be synced between releases:', error?.message || error);
                recent.delete(key);
                return false;
            });
            if (recent.size > 500) recent.clear();
            recent.set(key, { pool, at: Date.now(), done });
            return done;
        },

        /** Take rows out everywhere. Throws when that can't be recorded, because they would come back. */
        async remove(key, name, ids, pool) {
            const local = await readLocal(pool, key);
            const record = await change(key, local, merged => {
                const present = ids.filter(id => merged[name][id] && !merged[name][id].removedAt);
                const removed = Object.fromEntries(present.map(id => [id, { removedAt: new Date(kinds[name].at(merged[name][id])).toISOString() }]));
                return { ...merged, [name]: { ...merged[name], ...removed } };
            });
            recent.delete(key);
            await writeLocal(pool, key, local, record);
        },

        /** Set an entry in the shared record. For kinds whose rows don't say when they changed. */
        async put(key, name, id, entry, pool) {
            const local = await readLocal(pool, key);
            await change(key, local, merged => ({ ...merged, [name]: { ...merged[name], [id]: entry } }));
            recent.delete(key);
        }
    };
}
