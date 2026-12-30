// Answers the page asked for before the app's code had arrived (the script in index.html's head,
// for an event's own page). Each is used once, and only while it is fresh.
const FRESH_MS = 20000;

/** The answer to a request already under way, or null to make it now. */
export function takeEarly(address) {
    const early = globalThis.__earlyData;
    if (!early) return null;
    const answer = early.answers[address];
    early.answers[address] = null; // used, or being asked for by the app: the page needn't any more
    return answer && Date.now() - early.at < FRESH_MS ? answer : null;
}

/** `ask` makes the request itself, when there was no early answer or it failed. */
export async function earlyOr(address, ask) {
    const response = await takeEarly(address)?.catch(() => null);
    return response?.ok ? response : ask();
}
