// What people allow: AI help, and marketing email from shops. AI help waits for a yes (the browser's
// side: utils/aiPermission.js). Requests say so in a header, and a choice saved with an account has the last word.
//
// Kept in Blobs (`privacy-choices`), which every release shares:
//   person/<user>        { ai: 'yes' | 'no', marketing: 'yes' | 'no', at }
//   no-marketing/<hash>  { at }   someone who blocked all marketing email, by their address
import { createHash } from 'node:crypto';
import { sharedRecords } from './shared-record.mjs';
import { requestUser } from './wtf-directory.mjs';

export const privacyRecords = sharedRecords('privacy-choices');
export const choiceKey = userId => `person/${userId}`;

const addressKey = email => `no-marketing/${createHash('sha256').update(String(email).trim().toLowerCase()).digest('hex')}`;
export const blocksMarketing = async (email, records = privacyRecords) => Boolean(await records.read(addressKey(email)));
export const blockMarketing = (email, blocked, records = privacyRecords) =>
    (blocked ? records.change(addressKey(email), () => ({ at: new Date().toISOString() })) : records.remove(addressKey(email)));

/** The refusal to send back, or null when this person said yes. */
export async function refuseWithoutAiPermission(request, records = privacyRecords) {
    const refusal = () => Response.json({ error: 'AI help is off for you. You can turn it on under Privacy.', aiOff: true }, { status: 428, headers: { 'Cache-Control': 'no-store' } });
    if (request.headers.get('x-ai-permission') !== 'yes') return refusal();
    const user = requestUser(request);
    if (!user) return null;
    try {
        return (await records.read(choiceKey(user.userId)))?.ai === 'no' ? refusal() : null;
    } catch (error) {
        // They said yes in this browser; a storage hiccup doesn't undo that.
        console.error('[privacy-choices] could not read a saved choice:', error?.name);
        return null;
    }
}
