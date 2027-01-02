// Asking for an account to be deleted, and deleting it once a platform publisher agrees.
//
// Requests are one record in Netlify Blobs, { people: { <userId>: request } }, with a request as
// { status: 'waiting' | 'declined' | 'deleted', reason, at, decidedAt, note, toldAt }. Previews keep a
// practice list, and can't delete: accounts live in Airtable, which every release shares.
//
// The Airtable record stays, emptied, because plans, messages and orders point to it.
import { removePerson } from './phone-texts.mjs';
import { signInNumbers } from './sign-in-numbers.mjs';
import { createProfilePhotosHandler } from '../profile-photos.mjs';
import { airtable, listRecords } from './task-plan-access.mjs';

export const DELETED_NAME = 'Deleted account';
const KEY = 'requests', DAY = 86400000;
/** What a person's record may say about them. Only what is there is emptied: Airtable refuses fields it doesn't have. */
const PERSONAL = ['Email', 'Phone', 'PhoneNumber', 'NotificationFrequency'];
const fail = (status, message) => { throw Object.assign(new Error(message), { status, told: true }); };

/** Everything that identifies someone. Safe to run again after a part of it failed: the name and email go last. */
export async function eraseAccount(userId, { at = airtable, list = listRecords, removeTexts = removePerson, removeNumber = signInNumbers.forget, removePhoto = eraseProfilePhoto } = {}) {
    await removePhoto(userId);
    await removeTexts(userId);
    await removeNumber(userId);
    for (const { id } of await list('Passkeys', `{UserId}='${userId}'`, ['UserId'])) await at(`Passkeys/${id}`, { method: 'DELETE' });
    const person = await at(`Users/${userId}`);
    if (!person) return;
    const fields = Object.fromEntries(PERSONAL.filter(field => person.fields?.[field] != null).map(field => [field, null]));
    await at(`Users/${userId}`, { method: 'PATCH', body: JSON.stringify({ fields: { ...fields, Name: DELETED_NAME } }) });
}

async function eraseProfilePhoto(userId) {
    const response = await createProfilePhotosHandler({ authenticate: () => ({ userId }) })(new Request('https://site.invalid/api/profile-photos', { method: 'DELETE' }));
    if (!response.ok) throw new Error('The picture could not be removed');
}

export function createDeletions({ records, live, readUser = id => airtable(`Users/${id}`), isPublisher, erase = eraseAccount, tell = async () => {}, now = Date.now }) {
    const all = async () => (await records.read(KEY))?.people || {};
    const shown = request => (request ? { status: request.status, at: request.at, note: request.note || '' } : null);
    /** `edit(request)` returns the new request, null to take it away, or undefined to leave it. */
    const change = (userId, edit) => records.change(KEY, found => {
        const people = { ...found?.people };
        const next = edit(people[userId]);
        if (next === undefined) return undefined;
        if (next) people[userId] = next; else delete people[userId];
        return { people };
    });
    /** The request is saved by then, so an email that fails doesn't undo it. */
    const say = async (kind, details) => { if (live) await tell(kind, details).catch(error => console.error('[account-deletion] Email not sent:', error?.code || error?.name)); };

    return {
        mine: async userId => shown((await all())[userId]),

        async ask(user, reason) {
            const text = String(reason ?? '').trim().slice(0, 500);
            let fresh = false;
            const at = now();
            const { people } = await change(user.userId, before => {
                fresh = false;
                if (before?.status === 'waiting' || before?.status === 'deleted') return undefined;
                fresh = !before?.toldAt || at - before.toldAt > DAY; // asking again and again isn't an email each time
                return { status: 'waiting', reason: text, at, toldAt: fresh ? at : before.toldAt };
            });
            if (fresh) await say('asked', { name: user.name, reason: text });
            return shown(people[user.userId]);
        },

        /** Taken back. When the reviewers were told is kept, so they aren't told over and over. */
        async cancel(userId) {
            const saved = await change(userId, before => (before?.status === 'waiting' ? { status: 'cancelled', toldAt: before.toldAt } : undefined));
            return saved?.people?.[userId]?.status === 'deleted' ? shown(saved.people[userId]) : null;
        },

        /** For reviewers: who is waiting, the longest first, and what hangs on their account. */
        async waiting() {
            const asked = Object.entries(await all()).filter(([, { status }]) => status === 'waiting').sort(([, a], [, b]) => a.at - b.at);
            return Promise.all(asked.map(async ([id, { at, reason }]) => {
                const fields = (await readUser(id))?.fields || {};
                return { id, at, reason, name: fields.Name || 'Someone', email: fields.Email || '', plans: fields['Associated Sessions']?.length || 0, shop: Boolean(fields.OwnedStore?.length) };
            }));
        },

        async decide(id, { approve, note }) {
            if ((await all())[id]?.status !== 'waiting') fail(409, 'This request isn’t waiting any more.');
            const fields = (await readUser(id))?.fields || {};
            const about = { name: fields.Name, email: fields.Email, note: String(note ?? '').trim().slice(0, 500) };
            if (approve) {
                if (!live) fail(403, 'Accounts can only be deleted on the live site.');
                if (fields.OwnedStore?.length) fail(409, 'This person owns a shop. Give the shop to someone else first.');
                if (await isPublisher({ userId: id, email: fields.Email || '' })) fail(409, 'This person is a platform publisher. Take them off that list first.');
                await erase(id);
            }
            await change(id, before => (approve ? { status: 'deleted', at: before?.at, decidedAt: now() }
                : before?.status === 'waiting' ? { ...before, status: 'declined', note: about.note, decidedAt: now() } : undefined));
            if (about.email) await say(approve ? 'deleted' : 'declined', about);
        }
    };
}
