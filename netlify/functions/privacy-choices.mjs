// /api/privacy-choices: what a signed-in person allows.
//   GET                          { ai, marketing }, each 'yes', 'no' or null when not chosen
//   PUT { ai } or { marketing }  'yes' or 'no'. AI help needs a yes. Marketing 'no' blocks every shop's;
//                                anything else leaves it at the shops they said yes to.
import { blockMarketing, choiceKey, privacyRecords } from './utils/privacy-choices.mjs';
import { requestUser } from './utils/wtf-directory.mjs';

const json = (status, body) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

const shown = record => ({ ai: record?.ai || null, marketing: record?.marketing || null });

export function createPrivacyChoicesHandler({ records = privacyRecords, getUser = requestUser } = {}) {
    return async request => {
        const user = getUser(request);
        if (!user) return json(401, { error: 'Sign in to see your privacy choices.' });
        try {
            if (request.method === 'GET') return json(200, shown(await records.read(choiceKey(user.userId))));
            if (request.method !== 'PUT') return json(405, { error: 'Method not allowed.' });
            const sent = await request.json().catch(() => null);
            const chosen = Object.fromEntries(['ai', 'marketing'].filter(kind => sent?.[kind] !== undefined).map(kind => [kind, sent[kind]]));
            if (!Object.keys(chosen).length || Object.values(chosen).some(value => value !== 'yes' && value !== 'no')) return json(400, { error: 'Choose yes or no.' });
            if (chosen.marketing) {
                if (!user.email) return json(409, { error: 'Your account has no email, so there is none to send offers to. Add one under Sign-in & security first.' });
                await blockMarketing(user.email, chosen.marketing === 'no', records);
            }
            return json(200, shown(await records.change(choiceKey(user.userId), record => ({ ...record, ...chosen, at: new Date().toISOString() }))));
        } catch (error) {
            console.error('[privacy-choices]', error?.name);
            return json(503, { error: 'Your choices are unavailable right now. Try again shortly.' });
        }
    };
}

export default createPrivacyChoicesHandler();
export const config = { path: '/api/privacy-choices' };
