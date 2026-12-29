// netlify/functions/utils/shared-catalog.ts
//
// Keeps every published store item available in every release.
//
// Each release of the site runs against its own copy of the database, so
// published items, and their versions, reactions and comments, used to stay
// behind in the release they were made in. This module keeps a site-wide copy of
// each published item in Netlify Blobs (one record per item, shared by every
// release) and keeps the live release's database in step with it. The versions
// publishers save of Airtable items are kept the same way, one record per store and
// item, in a Blobs store of their own that releases from before this ignore:
//
//   1. Seeds: items recovered from past releases are written as records once.
//   2. Import: records this database has not seen, or newer revisions of ones it
//      has, are applied to the database. A record replaces an older copy it is
//      linked to. An unlinked copy of the same item, recognised by its origin or
//      its name, is merged: nothing is lost and duplicate comments, reactions
//      and versions are skipped.
//   3. Export: published items, and any item already linked to a record, that
//      changed here are written back as a new revision.
//
// Only the live site (and `netlify dev`) syncs. Other releases and previews read
// the live site's published feed and never write records.
// Format and pure logic: ./shared-catalog-core.mjs.

import { getStore } from "@netlify/blobs";
import { randomUUID } from "node:crypto";
import { and, eq, isNotNull, or, sql } from "drizzle-orm";
import { db } from "../../../db/index.js";
import { publicItems, itemVariations, reactions, comments } from "../../../db/schema.js";
import {
  ITEM_FIELDS,
  VARIATION_FIELDS,
  COMMENT_FIELDS,
  DATE_FIELDS,
  buildRecordBody,
  recordHash,
  recordIsLive,
  publisherStamp,
  isItemEdits,
  isShared,
  isVisiblePublished,
  itemEditsUid,
  normName,
  planAdditiveMerge,
  shownItemEdits,
} from "./shared-catalog-core.mjs";
import LISTING_SEEDS from "./shared-catalog-seed.mjs";
import ITEM_EDIT_SEEDS from "./shared-item-edits-seed.mjs";

const SEED_RECORDS: any[] = [...LISTING_SEEDS, ...ITEM_EDIT_SEEDS];
const STORE_NAME = "shared-store-catalog";
const EDITS_STORE_NAME = "shared-store-item-edits";
const THROTTLE_MS = 15_000;

type Rec = any;
type Tx = any;

const blobStore = (uid = "") => getStore({ name: uid.startsWith("item-") ? EDITS_STORE_NAME : STORE_NAME, consistency: "strong" });
const bothStores = () => [blobStore(), blobStore("item-")];
const keyFor = (storeId: string, uid: string) => `${storeId}/${uid}`;

const toDate = (value: unknown) => (value == null ? null : new Date(String(value)));
const fieldsFrom = (row: Rec, fields: string[], skip: string[] = []) =>
  Object.fromEntries(
    fields.filter((f) => !skip.includes(f)).map((f) => [f, DATE_FIELDS.has(f) ? toDate(row[f]) : row[f] ?? null]),
  );
const num = (ref: unknown) => {
  const n = Number(ref);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

async function listRecords(storeId: string): Promise<Rec[]> {
  const records = await Promise.all(bothStores().map(async (store) => {
    const { blobs } = await store.list({ prefix: `${storeId}/` });
    return Promise.all(blobs.map((b) => store.get(b.key, { type: "json" }).catch(() => null)));
  }));
  return records.flat().filter((r) => r && r.uid && r.storeId === storeId && r.item);
}

async function writeRecord(record: Rec) {
  await blobStore(record.uid).setJSON(keyFor(record.storeId, record.uid), record);
}

async function children(q: Tx, itemId: number) {
  const [vars, cmts, reacts] = await Promise.all([
    q.select().from(itemVariations).where(eq(itemVariations.publicItemId, itemId)),
    q.select().from(comments).where(eq(comments.publicItemId, itemId)),
    q.select().from(reactions).where(eq(reactions.publicItemId, itemId)),
  ]);
  return { vars, cmts, reacts };
}

async function snapshot(q: Tx, row: Rec) {
  const { vars, cmts, reacts } = await children(q, row.id);
  return buildRecordBody(row.storeId, row, vars, cmts, reacts);
}

async function idIsFree(tx: Tx, table: any, id: number | null) {
  if (id == null) return false;
  const rows = await tx.select({ id: table.id }).from(table).where(eq(table.id, id));
  return rows.length === 0;
}

async function bumpSequences(tx: Tx) {
  for (const table of ["public_items", "item_variations"]) {
    await tx.execute(
      sql.raw(`SELECT setval(pg_get_serial_sequence('${table}', 'id'), GREATEST((SELECT COALESCE(MAX(id), 0) FROM ${table}), 1))`),
    );
  }
}

/**
 * Adds the record's versions, comments and reactions that the local item does
 * not already have. `existing` is the local item in record shape.
 */
async function addActivity(tx: Tx, localItemId: number, existing: Rec, record: Rec, opts: { keepVariations: boolean; preserveIds: boolean }) {
  const plan = planAdditiveMerge(existing, record, { keepIncomingVariations: opts.keepVariations });
  const varLocal = new Map<string, number | null>();
  for (const [ref, target] of plan.variationMap) {
    varLocal.set(ref, target && "existing" in target ? num(target.existing) : null);
  }
  let explicit = false;
  for (const v of plan.addVariations) {
    const wanted = opts.preserveIds ? num(v.ref) : null;
    const useId = wanted != null && (await idIsFree(tx, itemVariations, wanted));
    if (useId) explicit = true;
    const [row] = await tx
      .insert(itemVariations)
      .values({
        ...(useId ? { id: wanted } : {}),
        publicItemId: localItemId,
        ...fieldsFrom(v, VARIATION_FIELDS),
        authorId: v.authorId || "unknown",
        hidden: !!v.hidden,
        status: v.status || "approved",
        source: v.source || "edit",
        position: Number.isFinite(v.position) ? v.position : 0,
        createdAt: toDate(v.createdAt) ?? new Date(),
        basedOnVariationId: v.basedOnRef != null ? varLocal.get(v.basedOnRef) ?? null : null,
      })
      .returning({ id: itemVariations.id });
    varLocal.set(v.ref, row.id);
  }
  const commentLocal = new Map<string, number | null>();
  for (const [ref, target] of plan.commentMap) {
    if (target && "existing" in target) commentLocal.set(ref, num(target.existing));
  }
  for (const c of plan.addComments) {
    const [row] = await tx
      .insert(comments)
      .values({
        publicItemId: localItemId,
        ...fieldsFrom(c, COMMENT_FIELDS),
        userId: c.userId || "unknown",
        body: String(c.body ?? ""),
        hidden: !!c.hidden,
        createdAt: toDate(c.createdAt) ?? new Date(),
        variationId: c.variationRef != null ? varLocal.get(c.variationRef) ?? null : null,
        parentCommentId: c.parentRef != null ? commentLocal.get(c.parentRef) ?? null : null,
      })
      .returning({ id: comments.id });
    commentLocal.set(c.ref, row.id);
  }
  for (const r of plan.addReactions) {
    const commentId = r.commentRef != null ? commentLocal.get(r.commentRef) ?? null : null;
    if (r.commentRef != null && commentId == null) continue;
    await tx.insert(reactions).values({
      publicItemId: localItemId,
      variationId: r.variationRef != null ? varLocal.get(r.variationRef) ?? null : null,
      commentId,
      userId: r.userId || "unknown",
      emoji: String(r.emoji),
      createdAt: toDate(r.createdAt) ?? new Date(),
    });
  }
  return { varLocal, explicit };
}

const EMPTY = { variations: [], comments: [], reactions: [] };

/** Inserts a record this database has never seen as a new local item. */
async function insertRecord(tx: Tx, record: Rec, preserveIds: boolean) {
  const item = record.item;
  const wanted = preserveIds ? num(item.id) : null;
  const useId = wanted != null && (await idIsFree(tx, publicItems, wanted));
  // Never collide with a local row that already claims the same origin.
  let originSessionId = item.originSessionId ?? null;
  let originItemId = item.originItemId ?? null;
  if (originSessionId && originItemId) {
    const taken = await tx
      .select({ id: publicItems.id })
      .from(publicItems)
      .where(and(eq(publicItems.storeId, record.storeId), eq(publicItems.originSessionId, originSessionId), eq(publicItems.originItemId, originItemId)));
    if (taken.length) originSessionId = originItemId = null;
  }
  const [row] = await tx
    .insert(publicItems)
    .values({
      ...(useId ? { id: wanted } : {}),
      storeId: record.storeId,
      ...fieldsFrom(item, ITEM_FIELDS),
      originSessionId,
      originItemId,
      catalogItemId: item.catalogItemId ?? null,
      source: item.source || "custom",
      name: item.name || "Untitled",
      description: item.description ?? "",
      hidden: !!item.hidden,
      catalogStatus: item.catalogStatus || "published",
      createdAt: toDate(item.createdAt) ?? new Date(),
      sharedUid: record.uid,
      sharedRevision: record.revision,
      sharedHash: recordHash(record),
    })
    .returning({ id: publicItems.id });
  const { varLocal, explicit } = await addActivity(tx, row.id, EMPTY, record, { keepVariations: true, preserveIds });
  const current = item.currentVariationRef != null ? varLocal.get(item.currentVariationRef) ?? null : null;
  if (current) await tx.update(publicItems).set({ currentVariationId: current }).where(eq(publicItems.id, row.id));
  if (useId || explicit) await bumpSequences(tx);
}

/**
 * Brings a linked local copy up to the record's newer revision. The local row is
 * read again under a lock first, because a publisher can save an edit, or another
 * sync can finish, between listing the items and getting here:
 *   - a copy that already matches only has its revision updated;
 *   - a copy a publisher changed later than the record keeps its content, takes
 *     the record's missing activity and is written back as the next revision;
 *   - anything else is replaced with the record.
 */
async function updateLinked(tx: Tx, localId: number, record: Rec, preserveIds: boolean) {
  const [local] = await tx.select().from(publicItems).where(eq(publicItems.id, localId)).for("update");
  if (!local || (record.revision || 0) <= (local.sharedRevision || 0)) return;
  const existing = await snapshot(tx, local);
  if (recordHash(existing) === recordHash(record)) {
    await tx.update(publicItems).set({ sharedRevision: record.revision, sharedHash: recordHash(record) }).where(eq(publicItems.id, local.id));
  } else if (isItemEdits(local) && recordHash(existing) === local.sharedHash) {
    // Nothing changed here since the last sync, so going back to the original details counts too.
    await replaceFromRecord(tx, local, record, preserveIds);
  } else if (recordIsLive(record) && isShared(local) && publisherStamp(existing) > publisherStamp(record)) {
    await adoptLocal(tx, local, record);
  } else {
    await replaceFromRecord(tx, local, record, preserveIds);
  }
}

/** What a local copy keeps of its own. An item's edits have no origin, so their copies match in full. */
const keptFields = (local: Rec) => (isItemEdits(local) ? ["catalogItemId"] : ["catalogItemId", "originSessionId", "originItemId", "createdAt"]);

/** An Airtable item whose edits were removed shows as Airtable has it, and can be edited again. */
async function forgetEdits(tx: Tx, local: Rec, record: Rec) {
  await tx
    .update(publicItems)
    .set({ currentVariationId: null, sharedUid: record.uid, sharedRevision: record.revision, sharedHash: null })
    .where(eq(publicItems.id, local.id));
}

/** Replaces an older linked local copy with the record's newer revision. */
async function replaceFromRecord(tx: Tx, local: Rec, record: Rec, preserveIds: boolean) {
  if (record.removed && isItemEdits(local)) return forgetEdits(tx, local, record);
  if (record.removed) {
    await tx
      .update(publicItems)
      .set({ hidden: true, sharedRevision: record.revision, sharedHash: recordHash(record) })
      .where(eq(publicItems.id, local.id));
    return;
  }
  await tx.delete(reactions).where(eq(reactions.publicItemId, local.id));
  await tx.update(publicItems).set({ currentVariationId: null }).where(eq(publicItems.id, local.id));
  await tx.delete(comments).where(eq(comments.publicItemId, local.id));
  await tx.delete(itemVariations).where(eq(itemVariations.publicItemId, local.id));
  const item = record.item;
  await tx
    .update(publicItems)
    .set({
      ...fieldsFrom(item, ITEM_FIELDS, keptFields(local)),
      source: item.source || local.source,
      name: item.name || local.name,
      description: item.description ?? "",
      hidden: !!item.hidden,
      catalogStatus: item.catalogStatus || local.catalogStatus,
    })
    .where(eq(publicItems.id, local.id));
  // Keep version ids where they are free, so plans holding a version still find it.
  const { varLocal, explicit } = await addActivity(tx, local.id, EMPTY, record, { keepVariations: true, preserveIds });
  const current = item.currentVariationRef != null ? varLocal.get(item.currentVariationRef) ?? null : null;
  await tx
    .update(publicItems)
    .set({ currentVariationId: current, sharedRevision: record.revision, sharedHash: recordHash(record) })
    .where(eq(publicItems.id, local.id));
  if (explicit) await bumpSequences(tx);
}

/**
 * Links an unlinked local copy of the same item to the record. Live records are
 * merged in additively; the content a publisher chose last wins. A record that is
 * no longer live hides an older local copy so it does not come back.
 */
async function adoptLocal(tx: Tx, local: Rec, record: Rec) {
  if (record.removed && isItemEdits(local)) {
    // Edited again since: this copy becomes the record.
    await tx.update(publicItems).set({ sharedUid: record.uid, sharedRevision: record.revision, sharedHash: null }).where(eq(publicItems.id, local.id));
    return;
  }
  if (!recordIsLive(record)) {
    await tx
      .update(publicItems)
      .set({
        ...(record.removed ? { hidden: true } : { hidden: !!record.item.hidden, catalogStatus: record.item.catalogStatus }),
        sharedUid: record.uid,
        sharedRevision: record.revision,
        sharedHash: null,
      })
      .where(eq(publicItems.id, local.id));
    return;
  }
  const existing = await snapshot(tx, local);
  // Compared by the publisher's last decision, not by publish date alone: copies of
  // one item share their publish date, so an edit made after publishing would lose.
  const recordNewer = publisherStamp(record) > publisherStamp(existing);
  const { varLocal } = await addActivity(tx, local.id, existing, record, { keepVariations: true, preserveIds: false });
  const item = record.item;
  const update: Rec = { sharedUid: record.uid, sharedRevision: record.revision, sharedHash: null };
  if (recordNewer) {
    Object.assign(update, fieldsFrom(item, ITEM_FIELDS, keptFields(local)), {
      name: item.name || local.name,
      description: item.description ?? "",
      hidden: false,
      catalogStatus: isItemEdits(local) ? local.catalogStatus : "published",
      source: item.source || local.source,
    });
    const ref = item.currentVariationRef;
    if (ref != null) {
      const target = varLocal.get(ref);
      if (target) update.currentVariationId = target;
    } else update.currentVariationId = null;
  }
  await tx.update(publicItems).set(update).where(eq(publicItems.id, local.id));
}

function findCandidate(locals: Rec[], record: Rec, claimed: Set<number>) {
  // Edits belong to one Airtable item, never to another item that happens to share its name.
  if (isItemEdits(record.item)) {
    return locals.find((l) => !l.sharedUid && !claimed.has(l.id) && l.catalogItemId === record.item.catalogItemId) || null;
  }
  const open = locals.filter((l) => !l.sharedUid && !claimed.has(l.id) && l.catalogItemId == null);
  const { originSessionId, originItemId } = record.item;
  if (originSessionId && originItemId) {
    const byOrigin = open.find((l) => l.originSessionId === originSessionId && l.originItemId === originItemId);
    if (byOrigin) return byOrigin;
  }
  const name = normName(record.item.name);
  const live = recordIsLive(record);
  const sameName = open
    .filter((l) => normName(l.name) === name && l.catalogStatus === "published")
    // A record that is no longer live only claims copies published before it changed.
    .filter((l) => live || !l.publishedAt || new Date(l.publishedAt).toISOString() <= String(record.updatedAt || ""))
    .sort((a, b) => String(b.publishedAt?.toISOString?.() ?? "").localeCompare(String(a.publishedAt?.toISOString?.() ?? "")));
  return sameName[0] || null;
}

/** Runs `fn` in a transaction, first keeping record ids, then without if that fails. */
async function withIdFallback(fn: (tx: Tx, preserveIds: boolean) => Promise<void>) {
  try {
    await db.transaction((tx: Tx) => fn(tx, true));
  } catch (err) {
    console.warn("[shared-catalog] retrying without preserved ids:", (err as Error).message);
    await db.transaction((tx: Tx) => fn(tx, false));
  }
}

const seededStores = new Set<string>();

async function ensureSeeds(storeId: string) {
  if (seededStores.has(storeId)) return;
  for (const seed of SEED_RECORDS.filter((s: Rec) => s.storeId === storeId)) {
    const existing = await blobStore(seed.uid).get(keyFor(storeId, seed.uid), { type: "json" }).catch(() => undefined);
    if (existing === undefined) throw new Error("Shared catalog unavailable");
    if (existing === null) await writeRecord(seed);
  }
  seededStores.add(storeId);
}

async function loadLocals(storeId: string) {
  return db
    .select()
    .from(publicItems)
    .where(eq(publicItems.storeId, storeId));
}

/** Imports newer records into this database, then exports local changes. */
async function syncStoreNow(storeId: string) {
  await ensureSeeds(storeId);
  const records = await listRecords(storeId);

  // 1. Import.
  let locals = await loadLocals(storeId);
  const claimed = new Set<number>();
  for (const record of records.sort((a, b) => String(a.uid).localeCompare(String(b.uid)))) {
    try {
      const linked = locals.find((l) => l.sharedUid === record.uid);
      if (linked) {
        claimed.add(linked.id);
        if ((record.revision || 0) > (linked.sharedRevision || 0)) {
          await withIdFallback((tx, preserveIds) => updateLinked(tx, linked.id, record, preserveIds));
        }
        continue;
      }
      const candidate = findCandidate(locals, record, claimed);
      if (candidate) {
        claimed.add(candidate.id);
        await db.transaction((tx: Tx) => adoptLocal(tx, candidate, record));
      } else if (recordIsLive(record)) {
        await withIdFallback((tx, preserveIds) => insertRecord(tx, record, preserveIds));
      }
    } catch (err) {
      console.error(`[shared-catalog] could not apply record ${record.uid}:`, (err as Error).message);
    }
  }

  // 2. Export.
  locals = await loadLocals(storeId);
  const byUid = new Map(records.map((r) => [r.uid, r]));
  for (const local of locals) {
    if (!local.sharedUid && !isShared(local)) continue;
    try {
      const body = await snapshot(db, local);
      const hash = recordHash(body);
      if (local.sharedUid && hash === local.sharedHash) continue;
      const uid = local.sharedUid || (isItemEdits(local) ? itemEditsUid(local.catalogItemId) : randomUUID());
      // An item's edits always use the same record, so one may exist that this copy isn't linked to yet.
      const current = local.sharedUid || isItemEdits(local)
        ? await blobStore(uid).get(keyFor(storeId, uid), { type: "json" })
        : null;
      const currentRevision = (current as Rec)?.revision || byUid.get(uid)?.revision || 0;
      if (currentRevision > (local.sharedRevision || 0)) continue; // a newer revision is imported on the next sync
      const record = { ...body, uid, revision: currentRevision + 1, updatedAt: new Date().toISOString() };
      await writeRecord(record);
      await db
        .update(publicItems)
        .set({ sharedUid: uid, sharedRevision: record.revision, sharedHash: hash })
        .where(eq(publicItems.id, local.id));
    } catch (err) {
      console.error(`[shared-catalog] could not export item ${local.id}:`, (err as Error).message);
    }
  }
}

const inFlight = new Map<string, Promise<void>>();
const lastSync = new Map<string, number>();

/** Syncs one store. Throttled per instance unless `force` is set. Never throws. */
export async function syncSharedStore(storeId: string, { force = false } = {}) {
  if (!storeId) return;
  if (!force && Date.now() - (lastSync.get(storeId) || 0) < THROTTLE_MS) return;
  const running = inFlight.get(storeId);
  if (running) return running;
  const run = (async () => {
    try {
      await syncStoreNow(storeId);
      lastSync.set(storeId, Date.now());
    } catch (err) {
      console.error(`[shared-catalog] sync failed for ${storeId}:`, (err as Error).message);
    } finally {
      inFlight.delete(storeId);
    }
  })();
  inFlight.set(storeId, run);
  return run;
}

/** Syncs every store that has shared records, seeds or published items. */
export async function syncAllSharedStores({ force = false } = {}) {
  const stores = new Set<string>(SEED_RECORDS.map((s: Rec) => s.storeId));
  try {
    for (const { blobs } of await Promise.all(bothStores().map((store) => store.list()))) {
      for (const b of blobs) stores.add(b.key.split("/")[0]);
    }
  } catch (err) {
    console.error("[shared-catalog] could not list records:", (err as Error).message);
  }
  const rows = await db
    .selectDistinct({ storeId: publicItems.storeId })
    .from(publicItems)
    .where(or(isNotNull(publicItems.sharedUid), isNotNull(publicItems.catalogItemId), eq(publicItems.catalogStatus, "published")));
  for (const r of rows) stores.add(r.storeId);
  for (const storeId of stores) await syncSharedStore(storeId, { force });
}

/** Marks a deleted item's record as removed, so later releases drop it too. */
export async function markSharedRecordRemoved(row: Rec) {
  if (!row?.sharedUid) return;
  try {
    const key = keyFor(row.storeId, row.sharedUid);
    const current = (await blobStore(row.sharedUid).get(key, { type: "json" })) as Rec;
    const base = current || { ...buildRecordBody(row.storeId, row), uid: row.sharedUid };
    await writeRecord({
      ...base,
      removed: true,
      revision: Math.max(base.revision || 0, row.sharedRevision || 0) + 1,
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    console.error("[shared-catalog] could not mark record removed:", (err as Error).message);
  }
}

/**
 * A store's edits to Airtable items, for releases and previews that only read. Recovered
 * edits the live site hasn't saved yet are included. Never throws: without them, items
 * show as Airtable has them.
 */
export async function readSharedItemEdits(storeId: string) {
  try {
    const store = blobStore("item-");
    const { blobs } = await store.list({ prefix: `${storeId}/` });
    const saved = (await Promise.all(blobs.map((b) => store.get(b.key, { type: "json" })))).filter((r: Rec) => r?.item);
    const recovered = ITEM_EDIT_SEEDS.filter((s: Rec) => s.storeId === storeId && !saved.some((r: Rec) => r.uid === s.uid));
    return [...saved, ...recovered].map(shownItemEdits).filter(Boolean);
  } catch (err) {
    console.error("[shared-catalog] could not read item edits:", (err as Error).message);
    return [];
  }
}

// Exposed for tests.
export const _internals = { findCandidate };
