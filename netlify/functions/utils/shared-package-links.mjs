// Keeps linked plans available in every release.
//
// Plans live in Airtable, which every release shares, but their links live in the
// database, and releases and previews can each run on their own copy of it. Links used to
// stay behind in the copy they were made in. This keeps a site-wide record of them in
// Netlify Blobs and brings the database this release is using in step with it, so the
// rest of the code can keep querying plan_package_links.
//
// Everything is in the keys, so one listing reads it all, and keys are only ever added, so
// two people linking or unlinking at once can't overwrite each other:
//   links/<parent>/<child>/<created ms>/<link id>   a link that was made
//   removed/<parent>/<child>/<ms>                   links of this pair made up to then are gone
import { getStore } from '@netlify/blobs';

const linkKey = /^links\/(rec[A-Za-z0-9]+)\/(rec[A-Za-z0-9]+)\/(\d+)\/([0-9a-f-]{36})$/;
const removedKey = /^removed\/(rec[A-Za-z0-9]+)\/(rec[A-Za-z0-9]+)\/(\d+)$/;
const openStore = () => getStore({ name: 'plan-package-links', consistency: 'strong' });

const pairOf = link => `${link.parent}/${link.child}`;
const keyOf = link => `links/${pairOf(link)}/${link.at}/${link.id}`;
const fromRow = row => ({ id: row.id, parent: row.parent_plan_id, child: row.child_plan_id, at: new Date(row.created_at).getTime() });

/** What has to change here, and in the shared record, for the two to agree. */
export function compareLinks(keys, rows) {
    const shared = new Set(keys);
    const local = rows.map(fromRow);
    const links = new Map(local.map(link => [keyOf(link), link]));
    const removed = new Map();
    for (const key of keys) {
        const [, parent, child, at, id] = key.match(linkKey) || [];
        if (id && parent !== child) links.set(key, { id, parent, child, at: Number(at) });
        const gone = key.match(removedKey);
        if (gone) removed.set(`${gone[1]}/${gone[2]}`, Math.max(removed.get(`${gone[1]}/${gone[2]}`) || 0, Number(gone[3])));
    }
    // Two databases may have linked the same pair separately. Everyone keeps the first one.
    const current = new Map();
    for (const link of links.values()) {
        if (link.at <= (removed.get(pairOf(link)) ?? -1)) continue;
        const kept = current.get(pairOf(link));
        if (!kept || link.at < kept.at || (link.at === kept.at && link.id < kept.id)) current.set(pairOf(link), link);
    }
    const here = new Set(local.map(keyOf));
    return {
        share: local.filter(link => current.has(pairOf(link)) && !shared.has(keyOf(link)) && link.at > (removed.get(pairOf(link)) ?? -1)),
        save: [...current.values()].filter(link => !here.has(keyOf(link))),
        drop: local.filter(link => !current.has(pairOf(link)))
    };
}

export function createSharedPackageLinks(getLinkStore = openStore) {
    const shareLink = (store, link) => store.set(keyOf(link), '1');

    return {
        /** Bring this database and the shared record in step. Never throws: without the record, this release's own links still work. */
        async sync(pool) {
            try {
                const store = getLinkStore();
                const { blobs } = await store.list();
                const { rows } = await pool.query('SELECT id, parent_plan_id, child_plan_id, created_at FROM plan_package_links');
                const { share, save, drop } = compareLinks(blobs.map(blob => blob.key), rows);
                if (drop.length) await pool.query('DELETE FROM plan_package_links WHERE id = ANY($1::uuid[])', [drop.map(link => link.id)]);
                if (save.length) {
                    await pool.query(`INSERT INTO plan_package_links (id, parent_plan_id, child_plan_id, created_at)
                        SELECT * FROM unnest($1::uuid[], $2::text[], $3::text[], $4::timestamptz[])
                        ON CONFLICT (parent_plan_id, child_plan_id) DO UPDATE SET id = EXCLUDED.id, created_at = EXCLUDED.created_at`,
                    [save.map(link => link.id), save.map(link => link.parent), save.map(link => link.child), save.map(link => new Date(link.at).toISOString())]);
                }
                await Promise.all(share.map(link => shareLink(store, link)));
            } catch (error) {
                console.error('Linked plans could not be synced between releases:', error?.message || error);
            }
        },

        /** Record that a link is being removed, before it is. Throws, because a removal that isn't recorded would come back. */
        async remove(pool, parentId, linkId) {
            const { rows } = await pool.query('SELECT id, parent_plan_id, child_plan_id, created_at FROM plan_package_links WHERE parent_plan_id = $1 AND id = $2', [parentId, linkId]);
            if (!rows.length) return;
            const store = getLinkStore();
            const pair = pairOf(fromRow(rows[0]));
            const { blobs } = await store.list({ prefix: `links/${pair}/` });
            const latest = Math.max(fromRow(rows[0]).at, ...blobs.map(blob => Number(blob.key.match(linkKey)?.[3]) || 0));
            await store.set(`removed/${pair}/${latest}`, '1');
        }
    };
}

export const sharedPackageLinks = createSharedPackageLinks();
