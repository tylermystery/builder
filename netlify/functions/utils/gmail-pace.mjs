// Keeps a long search inside Gmail's limit: 6,000 units a minute for each mailbox, where opening
// one full conversation costs 120. Staying below it leaves room for the payment search.
const PER_SECOND = 75;
const BURST = 1200; // what may be spent at once after a quiet spell
const WAITS = [5, 15, 30, 60, 60]; // seconds, long enough for a new minute's allowance to begin

export const gmailCost = { list: 10, thread: 120 };

export const isTemporary = ({ status, reason = '' }) => status === undefined || status === 429 || status >= 500 || (status === 403 && /ratelimit/i.test(reason));

export function createPace({ now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
    let next = 0;
    return async function paced(units, request) {
        for (let attempt = 0; ; attempt++) {
            const start = Math.max(next, now() - BURST / PER_SECOND * 1000);
            next = start + units / PER_SECOND * 1000;
            if (start > now()) await sleep(start - now());
            try {
                return await request();
            } catch (error) {
                if (!isTemporary(error) || attempt >= WAITS.length) throw error;
                await sleep(WAITS[attempt] * 1000 + Math.random() * 1000);
            }
        }
    };
}
