// netlify/functions/utils/shared-catalog-core.mjs
//
// Pure helpers for the shared store catalog record (no database or Blobs access,
// so they can be unit tested directly).
//
// WHY THIS EXISTS
// Each release of the site runs against its own copy of the database, so an
// item published while one release was live used to vanish when the next release
// went live. A shared catalog record is a site-wide copy of every published
// store item (with its versions, reactions and comments) kept in Netlify Blobs,
// which every release can see. The live release fills its database from these
// records and writes its own changes back to them.
//
// RECORD SHAPE (one per item, key `<storeId>/<uid>`)
//   { v, uid, storeId, revision, updatedAt, removed,
//     item: { id, ...public_items fields },
//     variations: [{ ref, basedOnRef, ...item_variations fields }],
//     comments:   [{ ref, variationRef, parentRef, ...comments fields }],
//     reactions:  [{ variationRef, commentRef, userId, emoji, createdAt }] }
// `ref`s are the ids the rows had in the database that wrote the record. They
// only link rows inside one record; importing assigns fresh local ids.
// `item.currentVariationRef` points at the version the catalog presents.

import { createHash } from 'node:crypto';

export const RECORD_VERSION = 1;

export const ITEM_FIELDS = [
    'source', 'catalogItemId', 'originSessionId', 'originItemId', 'authorId', 'name', 'description',
    'imageUrl', 'price', 'data', 'hidden', 'catalogStatus', 'scheduledFor', 'deliveredAt',
    'notifiedStage', 'publishedAt', 'publishedBy', 'reviewedAt', 'reviewedBy', 'reviewNote', 'createdAt',
];
export const VARIATION_FIELDS = [
    'authorId', 'name', 'description', 'imageUrl', 'price', 'data', 'hidden', 'status', 'source',
    'label', 'reviewedAt', 'reviewedBy', 'reviewNote', 'position', 'createdAt',
];
export const COMMENT_FIELDS = ['userId', 'authorName', 'body', 'linkedMessageId', 'hidden', 'createdAt'];
export const DATE_FIELDS = new Set(['scheduledFor', 'deliveredAt', 'publishedAt', 'reviewedAt', 'createdAt']);

const iso = (value) => {
    if (value == null || value === '') return null;
    const d = value instanceof Date ? value : new Date(value);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const plain = (row, fields) => Object.fromEntries(fields.map(key => [key, DATE_FIELDS.has(key) ? iso(row?.[key]) : (row?.[key] ?? null)]));
const refOf = (value) => (value == null ? null : String(value));

/** Normalised item name used to recognise the same item across database copies. */
export function normName(name) {
    return String(name || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** True for a store item every visitor sees in the catalog. */
export function isVisiblePublished(item) {
    return !!item && item.catalogStatus === 'published' && item.hidden === false && item.catalogItemId == null;
}

/**
 * True for the row that holds a store's edits to an Airtable item: the versions its
 * publishers saved, with their reactions and comments. It isn't a listing of its own.
 */
export function isItemEdits(item) {
    return !!item && item.catalogItemId != null;
}

/** True for a row every release should have. */
export function isShared(item) {
    return isVisiblePublished(item) || (isItemEdits(item) && item.hidden === false);
}

/** The record holding one store's edits to an Airtable item. The same in every release, so copies always meet. */
export const itemEditsUid = catalogItemId => `item-${catalogItemId}`;

/** True when a record should appear in a release's catalog. */
export function recordIsLive(record) {
    return !!record && !record.removed && isShared(record.item);
}

/** What visitors may see of a store's edits to an Airtable item, for releases that only read. Null without any. */
export function shownItemEdits(record) {
    if (!recordIsLive(record) || !isItemEdits(record.item)) return null;
    const current = record.variations.find(version => version.ref === record.item.currentVariationRef && version.status === 'approved' && !version.hidden);
    if (!current) return null;
    const { name, description, price, imageUrl, label, source, status, hidden, position, data } = current;
    const id = Number(current.ref) || -1;
    return {
        id: Number(record.item.id) || -1, storeId: record.storeId, catalogItemId: record.item.catalogItemId, catalogStatus: 'none', hidden: false,
        currentVariationId: id, catalogReadOnly: true, reactions: {}, comments: [],
        variations: [{ id, name, description, price, imageUrl, label, source, status, hidden, position, data, reactions: {}, comments: [] }],
    };
}

/** Builds a record body from database rows (no uid/revision). */
export function buildRecordBody(storeId, item, variations = [], comments = [], reactions = []) {
    return {
        v: RECORD_VERSION,
        storeId,
        removed: false,
        item: { id: item.id, ...plain(item, ITEM_FIELDS), currentVariationRef: refOf(item.currentVariationId) },
        variations: variations.map(v => ({ ref: refOf(v.id), basedOnRef: refOf(v.basedOnVariationId), ...plain(v, VARIATION_FIELDS) })),
        comments: comments.map(c => ({
            ref: refOf(c.id), variationRef: refOf(c.variationId), parentRef: refOf(c.parentCommentId), ...plain(c, COMMENT_FIELDS),
        })),
        reactions: reactions.map(r => ({
            variationRef: refOf(r.variationId), commentRef: refOf(r.commentId), userId: r.userId, emoji: r.emoji, createdAt: iso(r.createdAt),
        })),
    };
}

/**
 * When a publisher last decided what this item shows: when it was published or
 * reviewed, or when its current version was saved or chosen. The copy with the
 * later time is the one every release should show.
 */
export function publisherStamp(record) {
    const current = (record?.variations || []).find(v => v.ref === record.item?.currentVariationRef);
    return [record?.item?.publishedAt, record?.item?.reviewedAt, current?.reviewedAt, current?.createdAt]
        .map(iso).filter(Boolean).sort().at(-1) || '';
}

function stable(value) {
    if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}`;
    }
    return JSON.stringify(value ?? null);
}

const byCreated = (a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')) || String(a.ref).localeCompare(String(b.ref), undefined, { numeric: true });

/**
 * Fingerprint of a record's content, independent of database ids, so the same
 * item in two database copies hashes the same.
 */
export function recordHash(record) {
    const vIndex = new Map([...record.variations].sort(byCreated).map((v, i) => [v.ref, i]));
    const cIndex = new Map([...record.comments].sort(byCreated).map((c, i) => [c.ref, i]));
    const map = (index, ref) => (ref == null ? null : (index.has(ref) ? index.get(ref) : 'missing'));
    const { id: _id, currentVariationRef, ...item } = record.item;
    const normal = {
        removed: !!record.removed,
        item: { ...item, current: map(vIndex, currentVariationRef) },
        variations: [...record.variations].sort(byCreated).map(({ ref: _r, basedOnRef, ...v }) => ({ ...v, basedOn: map(vIndex, basedOnRef) })),
        comments: [...record.comments].sort(byCreated).map(({ ref: _r, variationRef, parentRef, ...c }) => ({
            ...c, variation: map(vIndex, variationRef), parent: map(cIndex, parentRef),
        })),
        reactions: record.reactions.map(r => stable({
            variation: map(vIndex, r.variationRef), comment: map(cIndex, r.commentRef), userId: r.userId, emoji: r.emoji,
        })).sort(),
    };
    return createHash('sha256').update(stable(normal)).digest('hex').slice(0, 40);
}

/** Identity of a version, for recognising the same version in two copies. */
export function variationKey(v) {
    return stable({ name: v.name ?? null, description: v.description ?? null, price: v.price ?? null, data: v.data ?? null, label: v.label ?? null });
}

/** Identity of a comment. Shared plan messages are matched by their message id. */
export function commentKey(c, parentKey = null) {
    if (c.linkedMessageId) return `linked:${c.linkedMessageId}`;
    return stable({ userId: c.userId, body: c.body, parent: parentKey });
}

/** Identity of a reaction, given the keys of what it targets. */
export function reactionKey(r, variationKey_, commentKey_) {
    return stable({ userId: r.userId, emoji: r.emoji, variation: variationKey_ ?? null, comment: commentKey_ ?? null });
}

/**
 * Plans an additive merge of `incoming` activity into `existing` activity (both
 * in record shape). Returns the rows to add, in dependency order, plus maps from
 * incoming refs to existing refs for rows that were already present.
 *
 * `keepIncomingVariations` false drops incoming versions (their comments and
 * reactions move up to the item) — used when the item keeps its own content.
 */
export function planAdditiveMerge(existing, incoming, { keepIncomingVariations = true } = {}) {
    const existingVarByKey = new Map(existing.variations.map(v => [variationKey(v), v.ref]));
    const variationMap = new Map(); // incoming ref -> existing ref | { new: incomingRow }
    const addVariations = [];
    for (const v of [...incoming.variations].sort(byCreated)) {
        const key = variationKey(v);
        if (existingVarByKey.has(key)) variationMap.set(v.ref, { existing: existingVarByKey.get(key) });
        else if (keepIncomingVariations) {
            addVariations.push(v);
            variationMap.set(v.ref, { incoming: v.ref });
            existingVarByKey.set(key, null);
        } else variationMap.set(v.ref, null);
    }
    const varKeyOfExisting = new Map(existing.variations.map(v => [v.ref, variationKey(v)]));
    const varKeyOfIncoming = new Map(incoming.variations.map(v => [v.ref, variationKey(v)]));

    // Comments: parents before replies.
    const existingCommentKey = new Map();
    const existingByRef = new Map(existing.comments.map(c => [c.ref, c]));
    const keyOfExisting = (c) => {
        if (existingCommentKey.has(c.ref)) return existingCommentKey.get(c.ref);
        const parent = c.parentRef != null && existingByRef.has(c.parentRef) ? keyOfExisting(existingByRef.get(c.parentRef)) : null;
        const key = commentKey(c, parent);
        existingCommentKey.set(c.ref, key);
        return key;
    };
    const existingKeys = new Map(existing.comments.map(c => [keyOfExisting(c), c.ref]));
    const incomingByRef = new Map(incoming.comments.map(c => [c.ref, c]));
    const incomingKeyCache = new Map();
    const keyOfIncoming = (c) => {
        if (incomingKeyCache.has(c.ref)) return incomingKeyCache.get(c.ref);
        const parent = c.parentRef != null && incomingByRef.has(c.parentRef) ? keyOfIncoming(incomingByRef.get(c.parentRef)) : null;
        const key = commentKey(c, parent);
        incomingKeyCache.set(c.ref, key);
        return key;
    };
    const commentMap = new Map();
    const addComments = [];
    const depth = (c, seen = new Set()) => (c.parentRef == null || seen.has(c.ref) || !incomingByRef.has(c.parentRef) ? 0 : 1 + depth(incomingByRef.get(c.parentRef), new Set([...seen, c.ref])));
    for (const c of [...incoming.comments].sort((a, b) => depth(a) - depth(b) || byCreated(a, b))) {
        const key = keyOfIncoming(c);
        if (existingKeys.has(key)) { commentMap.set(c.ref, { existing: existingKeys.get(key) }); continue; }
        addComments.push(c);
        commentMap.set(c.ref, { incoming: c.ref });
        existingKeys.set(key, null);
    }

    const targetKeyV = (ref, incomingSide) => {
        if (ref == null) return null;
        return incomingSide ? (variationMap.get(ref) ? varKeyOfIncoming.get(ref) : null) : varKeyOfExisting.get(ref) ?? null;
    };
    const existingReactionKeys = new Set(existing.reactions.map(r => reactionKey(r, targetKeyV(r.variationRef, false), r.commentRef != null && existingByRef.has(r.commentRef) ? keyOfExisting(existingByRef.get(r.commentRef)) : null)));
    const addReactions = [];
    for (const r of incoming.reactions) {
        if (r.commentRef != null && !commentMap.has(r.commentRef)) continue; // target comment not in this record
        const key = reactionKey(r, targetKeyV(r.variationRef, true), r.commentRef != null && incomingByRef.has(r.commentRef) ? keyOfIncoming(incomingByRef.get(r.commentRef)) : null);
        if (existingReactionKeys.has(key)) continue;
        existingReactionKeys.add(key);
        addReactions.push(r);
    }
    return { addVariations, addComments, addReactions, variationMap, commentMap };
}
