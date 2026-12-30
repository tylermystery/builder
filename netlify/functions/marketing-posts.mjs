// /api/marketing-posts: the weekly post maker on the store dashboard. Publishers of the store only.
//
//   GET  ?storeId                         The store's posts, and its activities in the order to post about.
//   GET  ?storeId&itemId                  One activity's photos and public quotes.
//   POST { storeId, action, … }           draft | save | approve | reopen | shared | remove
//                                         send | cancel | resolve | refresh      (posting through linked accounts)
//                                         link | unlink | recheck | account      (linking them: utils/social-connections.mjs)
//
// Only an approved post can go out, and only when a person asks for it. Each network's copy is claimed
// before it's sent, so two clicks or two people can't post it twice; when it's unclear whether one went
// out, a person has to look before it can be tried again. Previews only save drafts in Buffer.
// Posts are kept in Netlify Blobs, one record per store, so they are there in every release. Previews
// keep practice posts of their own.
import { randomUUID } from 'node:crypto';
import { getDatabase } from '@netlify/database';
import { getStore } from 'netlify-blobs-conditional';
import { applyVersionData } from '../../utils/catalogVersionData.mjs';
import { arrangePhotos, originalPhoto, photoKey } from '../../utils/itemPhotos.mjs';
import { MAX_POST_PHOTOS, PLATFORMS, checkPost, isOut, photoFor, platform, rankItems } from '../../utils/marketingPosts.mjs';
import { WTFUN, shareBrand } from '../../utils/shareBrand.mjs';
import cloudinary from './cloudinary.js';
import { readPhotoChoices } from './item-photos.mjs';
import { loadStoreForPublisher } from './store-settings.mjs';
import { clientQuotes } from './utils/client-quotes.mjs';
import { writePosts } from './utils/marketing-post-writer.mjs';
import { availableItems, isPlaceholderName, itemSlug, itemTags, plainText } from './utils/public-index.mjs';
import { catalogAccess } from './utils/published-catalog.mjs';
import { sharedEmailInsights } from './utils/shared-email-insights.mjs';
import { createConnections } from './utils/social-connections.mjs';
import { isRecordId, requestUser } from './utils/wtf-directory.mjs';

const ATTEMPTS = 5;
const KEPT = 200;
const MINUTE = 60000;
const CHECK_AT_ONCE = 8;
const NO_STORE = { 'Cache-Control': 'no-store' };
const CORPORATE = 'people planning team-building events for companies in the San Francisco Bay Area';
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const listOf = value => (Array.isArray(value) ? value : String(value ?? '').split(',')).map(entry => String(entry).trim()).filter(Boolean);
const openStore = practice => getStore({ name: practice ? 'marketing-posts-practice' : 'marketing-posts', consistency: 'strong' });

/** Published edits of the store's catalog items, and how many quotes each activity has of its own. */
async function loadExtras(storeId, pool = getDatabase().pool) {
    await sharedEmailInsights.sync(pool, storeId).catch(error => console.error('[marketing-posts] Quotes could not be brought in step.', { name: error?.name }));
    const [versions, quotes] = await Promise.all([
        pool.query(`SELECT p.catalog_item_id AS id, v.name, v.description, v.data FROM public_items p JOIN item_variations v ON v.id = p.current_variation_id
            WHERE p.store_id = $1 AND p.catalog_item_id IS NOT NULL AND v.status = 'approved' AND NOT v.hidden`, [storeId]),
        pool.query(`SELECT item_id AS id, count(*)::int AS count FROM email_insights
            WHERE store_id = $1 AND kind = 'quote' AND status = 'approved' AND permission <> 'declined' AND text IS NOT NULL AND item_id IS NOT NULL GROUP BY item_id`, [storeId]),
    ]);
    return { versions: new Map(versions.rows.map(row => [row.id, row])), quotes: new Map(quotes.rows.map(row => [row.id, row.count])) };
}

async function loadQuotes(storeId, itemId, pool = getDatabase().pool) {
    const response = await clientQuotes(new Request(`https://local/?${new URLSearchParams({ itemId, stores: storeId })}`), pool);
    if (!response.ok) fail(503, 'Quotes are unavailable. Try again shortly.');
    return (await response.json()).quotes;
}

async function findPhotos(tags) {
    if (!tags.length) return [];
    const expression = tags.map(tag => `tags:"${tag.replace(/["\\]/g, '')}"`).join(' AND ');
    const { statusCode, body } = await cloudinary.handler({ queryStringParameters: { expression, all: '1' } });
    if (statusCode !== 200) fail(503, 'The photo library is unavailable. Try again shortly.');
    return (JSON.parse(body).resources || []).filter(photo => photo.resource_type === 'image').map(photo => photo.secure_url);
}

const groupSize = value => {
    const text = plainText(String(value ?? ''), 80);
    return /^\d+\s*[-–]\s*\d+$/.test(text) ? `${text.split(/[-–]/).map(part => part.trim()).join(' to ')} people` : /^\d+\s*\+$/.test(text) ? `${parseInt(text, 10)} or more people` : text;
};
const length = value => {
    const text = plainText(String(value ?? ''), 160);
    return /^\d+(?:\.\d+)?$/.test(text) ? `${text} ${text === '1' ? 'hour' : 'hours'}` : text;
};

/** What the activity's page says, in the words the writer and the checks both use. */
export function itemFacts({ Name, Description, Capacity, Duration }) {
    return [`Name: ${plainText(Name, 120)}`, `Description: ${plainText(Description, 1800)}`, groupSize(Capacity) && `Group size: ${groupSize(Capacity)}`, length(Duration) && `Length: ${length(Duration)}`]
        .filter(Boolean).join('\n');
}

export function createMarketingPostsHandler({ store = openStore, authenticate = requestUser, loadStore = loadStoreForPublisher, loadItems = () => availableItems(['Item Type', 'Categories', 'Capacity', 'Duration', 'Media Tags']), extras = loadExtras, quotesFor = loadQuotes, photosFor = findPhotos, choices = readPhotoChoices, write = writePosts, connections = createConnections(), access = url => catalogAccess(url, process.env.NETLIFY_DEV), now = () => new Date() } = {}) {
    const isPractice = url => access(url) === 'read-only';
    const read = async (practice, storeId) => (await store(practice).get(storeId, { type: 'json' }))?.posts || [];

    async function change(practice, storeId, edit) {
        for (let turn = 0; turn < ATTEMPTS; turn += 1) {
            const found = await store(practice).getWithMetadata(storeId, { type: 'json' });
            const { posts, result } = edit(found?.data?.posts || []);
            const { modified } = await store(practice).setJSON(storeId, { posts: posts.slice(0, KEPT) }, found ? { onlyIfMatch: found.etag } : { onlyIfNew: true });
            if (modified) return result;
        }
        return fail(503, 'Someone else is saving posts. Try again.');
    }

    /** Changes one post, unless someone changed it since this page loaded. */
    const changePost = (practice, storeId, { postId, version }, edit) => change(practice, storeId, posts => {
        const post = posts.find(entry => entry.id === postId);
        if (!post) fail(404, 'That post is no longer here. Refresh the page.');
        if (post.version !== version) fail(409, 'This post was changed somewhere else. Refresh the page to see it.');
        const next = { ...post, ...edit(post), version: post.version + 1, updatedAt: now().toISOString() };
        return { posts: posts.map(entry => (entry === post ? next : entry)), result: next };
    });

    /** Records what came of one network's copy, whatever else changed meanwhile. */
    const settle = (practice, storeId, postId, platformId, claim, outcome) => change(practice, storeId, posts => {
        const post = posts.find(entry => entry.id === postId);
        if (post?.sends?.[platformId]?.claim !== claim) return { posts, result: post || null };
        const sends = { ...post.sends };
        if (outcome) sends[platformId] = { ...sends[platformId], ...outcome };
        else delete sends[platformId];
        const next = { ...post, sends, posted: outcome?.state === 'sent' ? { ...post.posted, [platformId]: outcome.sentAt || now().toISOString() } : post.posted, version: post.version + 1, updatedAt: now().toISOString() };
        return { posts: posts.map(entry => (entry === post ? next : entry)), result: next };
    });

    async function checkQuote(storeId, post) {
        if (post.quote && !(await quotesFor(storeId, post.itemId)).some(quote => quote.text === post.quote.text && quote.credit === post.quote.credit)) {
            fail(409, 'The client’s quote was changed or taken off the site since this was written. Write the post again.');
        }
    }
    const findPost = async (practice, { storeId, postId }) => (await read(practice, storeId)).find(entry => entry.id === postId) || fail(404, 'That post is no longer here. Refresh the page.');
    const linked = async storeId => (await connections.open(storeId)) || fail(409, 'Link your accounts first.');

    /** When to post: null for now. */
    function dueTime(value) {
        if (value === null || value === undefined || value === '') return null;
        const at = new Date(value);
        const wait = at - now();
        if (typeof value !== 'string' || !(wait > 2 * MINUTE)) fail(400, 'Choose a time at least a few minutes from now.');
        if (wait > 180 * 24 * 60 * MINUTE) fail(400, 'Choose a time within the next six months.');
        return at.toISOString();
    }

    async function itemsOf(storeId) {
        const [records, { versions, quotes }] = await Promise.all([loadItems(), extras(storeId)]);
        return records.filter(({ fields }) => fields?.Name?.trim() && listOf(fields.Stores).includes(storeId) && fields['Item Type'] !== 'Grouping' && !isPlaceholderName(fields.Name)).map(({ id, fields: saved }) => {
            const fields = { ...saved };
            const edits = versions.get(id);
            if (edits?.name) fields.Name = edits.name;
            if (edits?.description) fields.Description = edits.description;
            if (edits?.data) applyVersionData(fields, edits.data);
            return { id, fields, name: fields.Name.trim(), quotes: quotes.get(id) || 0, featured: fields.Status === 'Featured', isActivity: listOf(fields.Categories).includes('Activities') };
        });
    }
    const oneItem = async (storeId, itemId) => (isRecordId(itemId) && (await itemsOf(storeId)).find(item => item.id === itemId)) || fail(404, 'That activity isn’t offered by this store.');

    /** Photos publishers haven't hidden. Files kept in Airtable are left out: their addresses expire within hours. */
    async function photosOf({ id, fields }) {
        const uploads = (Array.isArray(fields._customImages) ? fields._customImages : []).filter(photo => photo && !photo.isAIGenerated).map(photo => photo.url || photo);
        const [found, all] = await Promise.all([photosFor(listOf(fields['Media Tags'])), choices()]);
        const inLibrary = [...uploads, ...found].filter(url => typeof url === 'string' && /^https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\//.test(url));
        return arrangePhotos(inLibrary, all[id], uploads).map(originalPhoto);
    }

    const linkFor = ({ id, name, fields }, storeId) => {
        const brand = shareBrand(fields.Stores, fields.Categories);
        const link = new URL(`/item/${itemSlug(name, id, itemTags(fields))}`, brand.siteUrl);
        if (brand === WTFUN) link.searchParams.set('shopId', storeId);
        return { link: link.toString(), brand };
    };

    async function pickedPhotos(item, chosen) {
        if (!Array.isArray(chosen) || !chosen.length || chosen.length > MAX_POST_PHOTOS) fail(400, `Choose 1 to ${MAX_POST_PHOTOS} photos.`);
        const known = new Map((await photosOf(item)).map(url => [photoKey(url), url]));
        const photos = [...new Set(chosen.map(url => known.get(photoKey(url))))];
        if (photos.includes(undefined)) fail(409, 'One of those photos is no longer shown for this activity. Choose the photos again.');
        return photos;
    }

    async function draft({ storeId, itemId, photos: chosen, quote: said, note: typed, replaces }, practice, storeName, user) {
        const item = await oneItem(storeId, itemId);
        const note = typeof typed === 'string' ? typed.replace(/\s+/g, ' ').trim() : '';
        if (note.length > 300) fail(400, 'Keep the note under 300 characters.');
        const [photos, quotes, posts] = await Promise.all([pickedPhotos(item, chosen), quotesFor(storeId, itemId), read(practice, storeId)]);
        const quote = said ? quotes.find(entry => entry.text === said) || fail(409, 'That quote is no longer on the site. Choose another.') : null;
        const facts = itemFacts({ ...item.fields, Name: item.name });
        const { link, brand } = linkFor(item, storeId);
        const at = now().toISOString();
        const campaign = `${item.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)}-${at.slice(0, 10)}`;
        const earlier = posts.filter(post => post.itemId === itemId).slice(0, 4).flatMap(post => PLATFORMS.map(({ id }) => post.texts[id]?.split('\n')[0].slice(0, 160))).filter(Boolean);
        const texts = await write({ storeName, audience: brand === WTFUN ? 'local people planning something fun for a group' : CORPORATE, itemName: item.name, facts, note, quote, link, campaign, earlier });
        const post = { id: randomUUID(), itemId, itemName: item.name, status: 'draft', photos, quote: quote && { text: quote.text, credit: quote.credit }, note, facts, link, campaign, texts, posted: {}, version: 1, createdAt: at, updatedAt: at, createdBy: user.userId };
        // Writing it again puts the new one in place of the draft it came from.
        return change(practice, storeId, all => ({ posts: [post, ...all.filter(entry => entry.id !== replaces || entry.status !== 'draft')], result: post }));
    }

    function texts(value) {
        return Object.fromEntries(PLATFORMS.map(({ id }) => {
            const text = value?.[id];
            if (typeof text !== 'string' || text.length > 8000) fail(400, 'The post’s words aren’t valid.');
            return [id, text.replace(/\r\n/g, '\n').trim()];
        }));
    }

    const actions = {
        draft: (data, practice, store_, user) => draft(data, practice, store_?.fields?.Name || 'this shop', user),
        async save(data, practice) {
            const next = { texts: texts(data.texts) };
            return changePost(practice, data.storeId, data, post => (post.status === 'draft' ? next : fail(409, 'Choose Edit again before changing an approved post.')));
        },
        async approve(data, practice, _, user) {
            if (data.photosAllowed !== true) fail(400, 'Confirm that the people in the photos agreed to be shown.');
            const next = { texts: texts(data.texts) };
            await checkQuote(data.storeId, await findPost(practice, data));
            return changePost(practice, data.storeId, data, saved => {
                for (const { id, name } of PLATFORMS) {
                    const stop = checkPost(next.texts[id], { platformId: id, quote: saved.quote, facts: `${saved.facts} ${saved.note}` }).find(entry => entry.stop);
                    if (stop) fail(400, `${name}: ${stop.message}`);
                }
                return { ...next, status: 'approved', approvedAt: now().toISOString(), approvedBy: user.userId };
            });
        },
        reopen: (data, practice) => changePost(practice, data.storeId, data, post => {
            if (PLATFORMS.some(({ id }) => isOut(post, id))) fail(409, 'This post already went out or is scheduled. Cancel what’s scheduled first.');
            return { status: 'draft', approvedAt: null, approvedBy: null, sends: {} };
        }),
        async shared(data, practice) {
            if (!platform(data.platform)) fail(400, 'Choose a network.');
            return changePost(practice, data.storeId, data, post => {
                if (post.status !== 'approved') fail(409, 'Approve the post first.');
                if (post.sends?.[data.platform] && post.sends[data.platform].state !== 'failed') fail(409, 'The dashboard is handling this one.');
                const posted = { ...post.posted };
                if (data.done === false) delete posted[data.platform];
                else posted[data.platform] = now().toISOString();
                return { posted };
            });
        },
        async remove(data, practice) {
            await change(practice, data.storeId, posts => {
                const post = posts.find(entry => entry.id === data.postId);
                if (post && PLATFORMS.some(({ id }) => isOut(post, id))) fail(409, 'This post already went out or is scheduled. Cancel what’s scheduled first.');
                return { posts: posts.filter(entry => entry !== post) };
            });
            return null;
        },

        /** Sends one network's copy now or at a chosen time. A failure comes back on the post, to show beside it. */
        async send(data, practice) {
            const place = platform(data.platform) || fail(400, 'Choose a network.');
            const dueAt = dueTime(data.dueAt);
            const link = await linked(data.storeId);
            const account = link.accountFor(place.id) || fail(409, `No ${place.name} account is linked.`);
            if (account.problem) fail(409, `${place.name}: ${account.problem}`);
            await checkQuote(data.storeId, await findPost(practice, data));
            const claim = randomUUID();
            const post = await changePost(practice, data.storeId, data, saved => {
                if (saved.status !== 'approved') fail(409, 'Approve the post first.');
                if (isOut(saved, place.id)) fail(409, `This is already posted or scheduled on ${place.name}.`);
                return { sends: { ...saved.sends, [place.id]: { claim, state: 'starting', provider: link.provider, accountId: account.id, accountName: account.name, at: now().toISOString() } } };
            });
            let outcome;
            try {
                outcome = await link.send({
                    account, dueAt, draft: practice, text: post.texts[place.id],
                    photos: post.photos.slice(0, place.photos).map((url, index) => ({ url: photoFor(url, place.id), name: `${post.campaign}-${index + 1}` })),
                });
            } catch (error) {
                console.warn('[marketing-posts] A post was not sent.', { platform: place.id, uncertain: Boolean(error?.uncertain) });
                outcome = error?.uncertain || !error?.status ? { state: 'unknown' } : { state: 'failed', error: error.message };
            }
            return settle(practice, data.storeId, post.id, place.id, claim, outcome);
        },

        /** Takes back a copy that hasn't gone out yet. */
        async cancel(data, practice) {
            const post = await findPost(practice, data);
            const send = post.sends?.[data.platform];
            if (!['scheduled', 'draft'].includes(send?.state)) fail(409, 'There is nothing to cancel.');
            const link = await linked(data.storeId);
            if (!link.has(send.accountId)) fail(409, 'This was scheduled through an account that is no longer linked. Cancel it in Buffer.');
            const current = await link.status(send.externalId);
            if (current && !['scheduled', 'draft', 'failed'].includes(current.state)) {
                await settle(practice, data.storeId, post.id, data.platform, send.claim, current);
                fail(409, 'Too late to cancel: this post already went out.');
            }
            if (current) await link.cancel(send.externalId);
            return settle(practice, data.storeId, post.id, data.platform, send.claim, null);
        },

        /** A person looked at the network and says whether an unclear one went out. */
        async resolve(data, practice) {
            if (typeof data.wentOut !== 'boolean') fail(400, 'Say whether it went out.');
            return changePost(practice, data.storeId, data, post => {
                const send = post.sends?.[data.platform];
                const stuck = send?.state === 'starting' && now() - new Date(send.at) > 2 * MINUTE;
                if (send?.state !== 'unknown' && !stuck) fail(409, 'There is nothing to settle here.');
                const sends = { ...post.sends };
                delete sends[data.platform];
                return data.wentOut ? { sends, posted: { ...post.posted, [data.platform]: send.at } } : { sends };
            });
        },

        /** Asks what became of posts that were on their way. */
        async refresh(data, practice) {
            const waiting = (await read(practice, data.storeId)).flatMap(post => PLATFORMS
                .filter(({ id }) => ['scheduled', 'sending'].includes(post.sends?.[id]?.state)).map(({ id }) => ({ post, id, send: post.sends[id] })))
                .sort((a, b) => String(a.send.dueAt || '').localeCompare(String(b.send.dueAt || ''))).slice(0, CHECK_AT_ONCE);
            const link = waiting.length ? await connections.open(data.storeId) : null;
            if (!link) return null;
            const found = await Promise.all(waiting.map(entry => (link.has(entry.send.accountId) ? link.status(entry.send.externalId).then(current => ({ ...entry, current }), () => null) : null)));
            for (const entry of found.filter(Boolean)) {
                const current = entry.current ? (entry.current.state === 'draft' && !practice ? { ...entry.current, state: 'failed', error: 'This was moved to drafts in Buffer.' } : entry.current)
                    : { state: 'failed', error: 'This was deleted in Buffer before it went out.' };
                if (current.state !== entry.send.state || (current.dueAt || null) !== (entry.send.dueAt || null)) await settle(practice, data.storeId, entry.post.id, entry.id, entry.send.claim, current);
            }
            return null;
        },

        async link(data, _, __, user) {
            const key = typeof data.key === 'string' ? data.key.trim() : '';
            if (!/^[\x21-\x7e]{16,4000}$/.test(key)) fail(400, 'Paste the whole key from Buffer.');
            await connections.link(data.storeId, 'buffer', key, user.userId);
            return null;
        },
        async unlink(data) { await connections.unlink(data.storeId); return null; },
        async recheck(data) { await connections.recheck(data.storeId); return null; },
        async account(data) { await connections.pick(data.storeId, data.platform, data.accountId); return null; },
    };

    return async function marketingPosts(request) {
        const url = new URL(request.url);
        try {
            const user = authenticate(request);
            if (!user) fail(401, 'Sign in as a store publisher to make posts.');
            const practice = isPractice(url);
            if (request.method === 'POST') {
                const data = await request.json().catch(() => null);
                if (!data || !isRecordId(data.storeId) || !Object.hasOwn(actions, data.action)) fail(400, 'That request isn’t valid.');
                const found = await loadStore(data.storeId, user);
                return Response.json({ post: await actions[data.action](data, practice, found, user) }, { headers: NO_STORE });
            }
            if (request.method !== 'GET') fail(405, 'Method not allowed.');
            const storeId = url.searchParams.get('storeId');
            const itemId = url.searchParams.get('itemId');
            if (!isRecordId(storeId)) fail(400, 'Choose a store.');
            await loadStore(storeId, user);
            if (itemId) {
                const item = await oneItem(storeId, itemId);
                const [photos, quotes] = await Promise.all([photosOf(item), quotesFor(storeId, itemId)]);
                return Response.json({ photos, quotes }, { headers: NO_STORE });
            }
            const [items, posts, social] = await Promise.all([itemsOf(storeId), read(practice, storeId), connections.view(storeId)]);
            return Response.json({
                practice, posts, social,
                items: rankItems(items, posts).map(({ id, name, quotes, lastPosted }) => ({ id, name, quotes, lastPosted })),
            }, { headers: NO_STORE });
        } catch (error) {
            if (error?.status) return Response.json({ error: error.message }, { status: error.status, headers: NO_STORE });
            console.error('[marketing-posts]', { name: error?.name, message: error?.message });
            return Response.json({ error: 'The post maker is temporarily unavailable. Try again shortly.' }, { status: 503, headers: NO_STORE });
        }
    };
}

export default createMarketingPostsHandler();
export const config = { path: '/api/marketing-posts' };
