// /api/account-deletion: asking for your account to be deleted. Signed in only; the rules are in
// utils/account-deletion.mjs.
//
//   GET                                     { request }: yours, or null
//   POST { action: 'ask', reason? } | { action: 'cancel' }
//   GET ?view=waiting                       platform publishers: { waiting, practice }
//   POST { action: 'approve' | 'decline', id, note? }     platform publishers
import { getDatabase } from '@netlify/database';
import { createDeletions } from './utils/account-deletion.mjs';
import { sendAccountEmail } from './utils/account-email.mjs';
import { reviewerEmails } from './utils/services-store.mjs';
import { sharedRecords } from './utils/shared-record.mjs';
import { directoryAccess, isRecordId, isWtfPublisher, requestUser } from './utils/wtf-directory.mjs';

const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
const tell = async (kind, details) => sendAccountEmail(kind, kind === 'asked' ? { ...details, reviewers: await reviewerEmails(getDatabase().pool) } : details);

export function createAccountDeletionHandler({ desk = (live, isPublisher) => createDeletions({ records: sharedRecords(live ? 'account-deletion' : 'account-deletion-practice'), live, isPublisher, tell }), authenticate = requestUser, isPublisher = isWtfPublisher } = {}) {
    return async function accountDeletion(request) {
        if (!['GET', 'POST'].includes(request.method)) return json(405, { error: 'Method not allowed.' });
        const user = authenticate(request);
        if (!user) return json(401, { error: 'Please sign out and sign in again.' });
        const url = new URL(request.url), live = directoryAccess(url) === 'live';
        const input = (request.method === 'POST' ? await request.json().catch(() => null) : { action: url.searchParams.get('view') || 'mine' }) || {};
        try {
            const deletions = desk(live, isPublisher);
            if (request.method === 'POST' && input.action === 'ask') return json(200, { request: await deletions.ask(user, input.reason) });
            if (request.method === 'POST' && input.action === 'cancel') return json(200, { request: await deletions.cancel(user.userId) });
            if (request.method === 'GET' && input.action === 'mine') return json(200, { request: await deletions.mine(user.userId) });
            const deciding = request.method === 'POST' && ['approve', 'decline'].includes(input.action);
            if (!deciding && !(request.method === 'GET' && input.action === 'waiting')) return json(400, { error: 'Unknown request.' });
            if (!await isPublisher(user)) return json(403, { error: 'Only platform publishers can do this.' });
            if (deciding) {
                if (!isRecordId(input.id)) return json(400, { error: 'Choose a request.' });
                await deletions.decide(input.id, { approve: input.action === 'approve', note: input.note });
            }
            return json(200, { waiting: await deletions.waiting(), practice: !live });
        } catch (error) {
            if (error?.told) return json(error.status, { error: error.message });
            console.error('[account-deletion]', { name: error?.name, status: error?.status });
            return json(503, { error: 'That didn’t work. Please try again shortly.' });
        }
    };
}

export default createAccountDeletionHandler();
export const config = { path: '/api/account-deletion' };
