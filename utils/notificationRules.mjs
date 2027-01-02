// When and how someone hears about chats, used by the server (who to email or text) and the app (what to show).
//
// A person's own choice always wins, the closest one first: this chat, this plan, everything. Only for
// someone who never chose do the defaults count: the plan's, its store's, the platform's, then FALLBACK.
// Defaults say when, never how: texts need the person's own consent.

/** `short` is how others see it in a chat. 'digest' is what "Daily summary" meant before mentions existed; it can be kept, not chosen. */
export const WHEN = {
    all: { label: 'Every message, right away', about: 'Plus replies in chats you wrote in', short: 'right away' },
    daily: { label: 'Mentions right away, the rest daily', about: 'Mentions, urgent and private messages right away. Everything else in one email a day', short: 'daily digest' },
    weekly: { label: 'Mentions right away, the rest weekly', about: 'Mentions, urgent and private messages right away. Everything else on Mondays', short: 'weekly digest' },
    app: { label: 'In the app only', about: 'No emails or texts about chats. Find what is new under Updates', short: 'in the app' },
    digest: { label: 'Daily digest only', about: 'One email a day, also for mentions and urgent messages', short: 'daily digest', old: true }
};
export const CHOICES = Object.keys(WHEN).filter(key => !WHEN[key].old);
export const BY = { email: 'Email', text: 'Text', both: 'Email and text' };
export const FALLBACK = 'daily';

export const isWhen = value => CHOICES.includes(value);
export const isBy = value => Object.hasOwn(BY, value);

/** The one setting kept in Airtable (Users.NotificationFrequency), which older code and releases read. */
export const LEGACY = { 'Real-Time': 'all', Digest: 'digest', None: 'app' };
export const toLegacy = when => (when === 'all' ? 'Real-Time' : when === 'app' ? 'None' : 'Digest');

/**
 * @param {object} choices `thread`, `plan` and `account` are the person's own { when, by }; `frequency` is their
 *   older setting; `texts` is whether they get texts now; `planDefault`, `storeDefault`, `platformDefault` are a `when`
 * @returns {{ when: string, by: string, from: string }} `from`: thread, plan, account, or whose default it is
 */
export function resolveChoice({ thread, plan, account, frequency, texts = false, planDefault, storeDefault, platformDefault } = {}) {
    const by = [thread, plan, account].map(choice => choice?.by).find(isBy) || (texts ? 'text' : 'email');
    const [when, from] = [
        [thread?.when, 'thread'], [plan?.when, 'plan'], [account?.when, 'account'],
        [texts && !account?.when ? 'all' : null, 'account'], // whoever signed up for texts agreed to get each message
        [LEGACY[frequency], 'account'],
        [planDefault, 'plan-default'], [storeDefault, 'store-default'], [platformDefault, 'platform-default'], [FALLBACK, 'fallback']
    ].find(([value]) => Object.hasOwn(WHEN, value || ''));
    return { when, from, by: texts ? by : 'email' };
}

/** `direct`: it mentions them or is urgent. Replies reach those who wrote in the chat, or who chose to hear everything in it. */
export function tellNow({ when, from }, { direct = false, isReply = false, isWriter = false } = {}) {
    if (when === 'all') return direct || !isReply || isWriter || from === 'thread';
    return direct && (when === 'daily' || when === 'weekly');
}

/** Which digest a message waits for, or null. What was told right away isn't repeated. */
export function digestFor({ when }, { direct = false } = {}) {
    if (when === 'digest') return 'daily';
    return !direct && (when === 'daily' || when === 'weekly') ? when : null;
}

const normal = text => String(text ?? '').normalize('NFC').toLowerCase().replace(/\s+/g, ' ');
const isWord = char => Boolean(char) && /[\p{L}\p{N}_]/u.test(char);

/** Where people are mentioned: [{ start, end, ids }], for "@Full Name" or "@First". The longest name counts; people who share it are all meant. */
export function mentionsIn(text, people) {
    const names = new Map();
    for (const { id, name } of people) {
        const full = normal(name).trim();
        for (const each of new Set([full, full.split(' ')[0]])) if (each) names.set(each, [...(names.get(each) || []), id]);
    }
    const ordered = [...names.keys()].sort((a, b) => b.length - a.length);
    const source = String(text ?? '').normalize('NFC').replace(/\s/g, ' ');
    const found = [];
    for (let at = source.indexOf('@'); at >= 0; at = source.indexOf('@', at + 1)) {
        if (isWord(source[at - 1])) continue; // an email address
        const name = ordered.find(each => source.slice(at + 1, at + 1 + each.length).toLowerCase() === each && !isWord(source[at + 1 + each.length]));
        if (name) found.push({ start: at, end: at + 1 + name.length, ids: names.get(name) });
    }
    return found;
}
export const mentionedIds = (text, people) => new Set(mentionsIn(text, people).flatMap(({ ids }) => ids));
