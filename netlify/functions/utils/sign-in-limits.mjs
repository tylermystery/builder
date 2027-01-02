// How often sign-in codes may be asked for and guessed. Kept in Blobs, because every release shares
// them while each has its own copy of the database.
//
// Three emojis out of twenty are 6,840 codes, far fewer than the million of six digits. What makes them
// safe is how few wrong guesses are allowed: per address over a month, per connection, and for the
// whole site. When one is used up, codes are six digits again; nobody is locked out.
import { createHash } from 'node:crypto';
import { sharedRecords } from './shared-record.mjs';

export const limitRecords = sharedRecords('sign-in-limits');
const HOUR = 3600000, DAY = 24 * HOUR, MONTH = 30 * DAY;
const id = value => createHash('sha256').update(String(value)).digest('hex').slice(0, 40);

/** [at most, within] of each. */
export const LIMITS = {
    asksEmail: [[10, HOUR], [25, DAY]], asksPhone: [[5, HOUR], [10, DAY]],
    asksIp: [[30, HOUR]], textsIp: [[10, HOUR], [20, DAY]], textsSite: [[300, DAY]],
    emojiAddress: [[6, MONTH]], emojiIp: [[10, DAY]], emojiSite: [[40, DAY], [200, MONTH]]
};
const over = (times, rules, now) => rules.some(([most, within]) => times.filter(at => now - at < within).length >= most);

export function createLimits({ records = limitRecords, now = Date.now } = {}) {
    /** Counts one more, unless that is too many. Returns when it was counted, or null. */
    async function take(key, rules) {
        let at = null;
        await records.change(key, before => {
            at = null;
            const time = now(), longest = Math.max(...rules.map(([, within]) => within));
            const times = (before?.at || []).filter(each => time - each < longest);
            if (over(times, rules, time)) return undefined;
            at = time;
            return { at: [...times, time] };
        });
        return at;
    }
    const giveBack = (key, at) => records.change(key, before => {
        const index = before?.at?.indexOf(at) ?? -1;
        return index < 0 ? undefined : { at: before.at.filter((_, each) => each !== index) };
    });
    const guesses = (address, ip) => [[`emoji/${id(address)}`, LIMITS.emojiAddress], ...(ip ? [[`emoji-ip/${id(ip)}`, LIMITS.emojiIp]] : []), ['emoji-site', LIMITS.emojiSite]];

    return {
        /** Whether another code may be sent to this address, from this connection. */
        async mayAsk({ email, phone, ip }) {
            const checks = [...(ip ? [[`asks-ip/${id(ip)}`, LIMITS.asksIp]] : []), ...(phone && ip ? [[`texts-ip/${id(ip)}`, LIMITS.textsIp]] : []),
                [`asks/${id(email || phone)}`, email ? LIMITS.asksEmail : LIMITS.asksPhone], ...(phone ? [['texts-site', LIMITS.textsSite]] : [])];
            for (const [key, rules] of checks) if (await take(key, rules) === null) return false;
            return true;
        },
        /** Whether emojis are safe to use as this address's next code. */
        async emojisOk({ address, ip }) {
            const found = await Promise.all(guesses(address, ip).map(async ([key, rules]) => over((await records.read(key))?.at || [], rules, now())));
            return !found.includes(true);
        },
        /** Counts a guess before it is checked, so that guessing at the same moment doesn't get around it.
            Returns a function that takes it back, for a right one; or null when there are no guesses left. */
        async guessEmojis({ address, ip }) {
            const taken = [];
            for (const [key, rules] of guesses(address, ip)) {
                const at = await take(key, rules);
                if (at === null) return null;
                taken.push([key, at]);
            }
            return () => Promise.all(taken.map(([key, at]) => giveBack(key, at)));
        }
    };
}
export const signInLimits = createLimits();
