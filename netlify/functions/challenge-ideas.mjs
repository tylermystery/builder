// /api/challenge-ideas: in-person challenges people suggest for a store (components/taskGame.js).
//
//   GET  ?storeId                             Everyone: the store's ideas, without who wrote them.
//   GET  ?storeId&manage=1                    Publishers: with who suggested each one, and when.
//   POST { storeId, action: 'suggest', text } Anyone signed in. Shown to everyone right away.
//   POST { storeId, action: 'remove', id }    Publishers.
//
// Kept in Netlify Blobs, one record per store, so ideas are there in every release. Previews keep
// practice ideas of their own.
import { randomUUID } from 'node:crypto';
import { checkIdea, sameIdea } from '../../utils/challenges.mjs';
import { airtable, loadStoreForPublisher } from './store-settings.mjs';
import { catalogAccess } from './utils/published-catalog.mjs';
import { sharedRecords } from './utils/shared-record.mjs';
import { isRecordId, requestUser } from './utils/wtf-directory.mjs';

const MOST = 300; // per store
const A_DAY = 5; // per person
const DAY = 86400000;
const PRIVATE = { 'Cache-Control': 'private, no-store' };
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const shown = ({ id, text }) => ({ id, text });

export function createChallengeIdeasHandler({
    recordsFor = practice => sharedRecords(practice ? 'challenge-ideas-practice' : 'challenge-ideas'),
    authenticate = requestUser,
    loadStore = storeId => airtable(`Stores/${storeId}`),
    loadAsPublisher = loadStoreForPublisher,
    access = url => catalogAccess(url, process.env.NETLIFY_DEV),
    now = Date.now
} = {}) {
    async function suggest(records, user, { storeId, text: written }) {
        const { text, error } = checkIdea(written);
        if (error) fail(400, error);
        await loadStore(storeId); // a store that doesn't exist is refused
        const idea = { id: randomUUID(), text, by: user.userId, byName: user.name || null, at: new Date(now()).toISOString() };
        await records.change(storeId, record => {
            const ideas = record?.ideas || [];
            if (ideas.some(other => sameIdea(other.text, text))) fail(409, 'Someone already suggested that one.');
            if (ideas.filter(other => other.by === user.userId && now() - Date.parse(other.at) < DAY).length >= A_DAY) fail(429, 'That’s plenty of ideas for one day. Come back tomorrow!');
            if (ideas.length >= MOST) fail(409, 'This store has all the challenges it can hold.');
            return { ideas: [...ideas, idea] };
        });
        return Response.json({ idea: shown(idea) }, { status: 201, headers: PRIVATE });
    }

    return async function challengeIdeas(request) {
        try {
            const url = new URL(request.url);
            if (!['GET', 'POST'].includes(request.method)) fail(405, 'Method not allowed.');
            const reading = request.method === 'GET';
            const data = reading ? Object.fromEntries(url.searchParams) : await request.json().catch(() => null);
            if (!isRecordId(data?.storeId)) fail(400, 'Choose a store.');
            const records = recordsFor(access(url) === 'read-only');
            if (reading && !data.manage) {
                const ideas = (await records.read(data.storeId))?.ideas || [];
                return Response.json({ ideas: ideas.map(shown) }, {
                    // Short, so one that was just removed is gone for everyone within moments.
                    headers: { 'Cache-Control': 'public, max-age=0, must-revalidate', 'Netlify-CDN-Cache-Control': 'public, max-age=20' }
                });
            }
            const user = authenticate(request);
            if (!user) fail(401, data.action === 'suggest' ? 'Sign in to suggest a challenge.' : 'Sign in as a store publisher to manage challenges.');
            if (data.action === 'suggest') return await suggest(records, user, data);
            if (!reading && data.action !== 'remove') fail(400, 'Unknown action.');
            await loadAsPublisher(data.storeId, user);
            const record = reading ? await records.read(data.storeId)
                : await records.change(data.storeId, found => (found?.ideas?.some(idea => idea.id === data.id) ? { ideas: found.ideas.filter(idea => idea.id !== data.id) } : undefined));
            const ideas = (record?.ideas || []).map(({ id, text, byName, at }) => ({ id, text, byName, at })).reverse();
            return Response.json({ ideas }, { headers: PRIVATE });
        } catch (error) {
            if (error?.status) return Response.json({ error: error.message }, { status: error.status, headers: PRIVATE });
            console.error('[challenge-ideas]', { name: error?.name, message: error?.message });
            return Response.json({ error: 'Challenges could not be saved or loaded. Try again shortly.' }, { status: 503, headers: PRIVATE });
        }
    };
}

export default createChallengeIdeasHandler();
export const config = { path: '/api/challenge-ideas' };
