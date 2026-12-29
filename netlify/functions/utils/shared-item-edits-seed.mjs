// Publishers' edits to Airtable items that a past release kept in its own copy of the database
// (generated 2026-12-29). Ponchos for Charity's price unit was recovered from that release; the
// group sizes were confirmed by the store's owner. Each is written once to the shared record by
// ./shared-catalog.ts, after which that record, and any later edit, is what counts.
import { itemEditsUid } from './shared-catalog-core.mjs';

const TYLERS = 'reclj1bpe0wjlZsFz';
const UNION_MACHINE_WORKS = 'recx8Hr74G465mJCd';
const AT = '2026-12-29T07:43:31.000Z';

const edit = (storeId, catalogItemId, name, data) => ({
    v: 1, uid: itemEditsUid(catalogItemId), revision: 1, updatedAt: AT, storeId, removed: false,
    item: {
        id: null, source: 'catalog', catalogItemId, originSessionId: null, originItemId: null, authorId: 'unknown', name, description: '',
        imageUrl: null, price: null, data: null, hidden: false, catalogStatus: 'none', scheduledFor: null, deliveredAt: null, notifiedStage: null,
        publishedAt: null, publishedBy: null, reviewedAt: null, reviewedBy: null, reviewNote: null, createdAt: AT, currentVariationRef: 'recovered',
    },
    // Only what changed is set, so everything else keeps following the item itself.
    variations: [{
        ref: 'recovered', basedOnRef: null, authorId: 'unknown', name: null, description: null, imageUrl: null, price: null, data, hidden: false,
        status: 'approved', source: 'edit', label: 'Recovered edits', reviewedAt: AT, reviewedBy: null, reviewNote: null, position: 0, createdAt: AT,
    }],
    comments: [], reactions: [],
});

export default [
    edit(TYLERS, 'recrhajsxbtfXqEsz', 'Fort Battle', { details: { Capacity: '8-200' } }),
    edit(UNION_MACHINE_WORKS, 'recrhajsxbtfXqEsz', 'Fort Battle', { details: { Capacity: '8-200' } }),
    edit(TYLERS, 'rec5Fl0iWKOakWgZl', 'Ponchos for Charity', { pricingType: 'per guest', details: { Capacity: '8-40' } }),
    edit(TYLERS, 'recvaX7gE4CtvviEj', 'Life-Sized Board Game', { details: { Capacity: '12-100' } }),
    edit(TYLERS, 'recCJn77KnfVTRyt4', 'Murder Mystery', { details: { Capacity: '8-50' } }),
];
