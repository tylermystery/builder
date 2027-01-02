// Where an address is, and how long a delivery takes.
//
// Both use free public services that are sent no more than they need: the US Census address finder gets
// the address, and OpenStreetMap's street routing gets coordinates rounded to about ten metres. Neither
// learns who anyone is. Routing follows real streets for each way of travelling, which matters here: Alameda
// is half a mile from Jack London Square in a straight line, and much further by any street. When routing
// can't be reached, times fall back to the straight line with an allowance.
import { MODES } from '../../../utils/delivery.mjs';

const AGENT = 'local-delivery-estimates/1.0';
const HANDOFF = 3; // minutes at the counter, and again at the door
const QUEUE = 15; // for each delivery someone already has
const LONGEST = 150;
const DETOUR = 1.35;

export function straightMiles(a, b) {
    const rad = Math.PI / 180;
    const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lng - a.lng) * rad / 2) ** 2;
    return 7918 * Math.asin(Math.sqrt(h));
}

async function readJson(fetcher, url, timeout) {
    const response = await fetcher(url, { headers: { 'User-Agent': AGENT, accept: 'application/json' }, signal: AbortSignal.timeout(timeout) });
    if (!response.ok) throw new Error(`Lookup failed (${response.status})`);
    return response.json();
}

/** { lat, lng, label } for a US address, or null when there is no such place. Throws when it can't be looked up. */
export async function findAddress(text, { fetcher = fetch } = {}) {
    const address = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    if (address.length < 5) return null;
    let failed = null;
    try {
        const url = `https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?${new URLSearchParams({ address, benchmark: 'Public_AR_Current', format: 'json' })}`;
        const match = (await readJson(fetcher, url, 6000)).result?.addressMatches?.[0];
        if (match) return { lat: match.coordinates.y, lng: match.coordinates.x, label: match.matchedAddress };
    } catch (error) { failed = error; }
    try {
        // Knows ZIP codes, crossings and newer buildings too.
        const url = `https://nominatim.openstreetmap.org/search?${new URLSearchParams({ q: address, format: 'json', limit: '1', countrycodes: 'us' })}`;
        const [place] = await readJson(fetcher, url, 6000);
        if (place) return { lat: Number(place.lat), lng: Number(place.lon), label: place.display_name.replace(/, United States$/, '') };
    } catch (error) { failed ||= error; }
    if (failed) throw failed;
    return null;
}

/** Minutes and miles between points for one way of travelling: travel(i, j) → { minutes, miles }. */
async function travelTable(mode, points, fetcher) {
    const { route, pace, arrive, mph } = MODES[mode];
    try {
        const where = points.map(({ lat, lng }) => `${lng.toFixed(4)},${lat.toFixed(4)}`).join(';');
        const table = await readJson(fetcher, `https://routing.openstreetmap.de/routed-${route}/table/v1/driving/${where}?annotations=duration,distance`, 3000);
        if (table.code !== 'Ok' || !table.durations || !table.distances) throw new Error('No routes');
        return (from, to) => (table.durations[from][to] == null ? null
            : { minutes: table.durations[from][to] / 60 * pace + arrive, miles: table.distances[from][to] / 1609.34 });
    } catch (error) {
        console.warn('[delivery] Streets could not be looked up; using straight lines.', { mode, name: error?.name });
        return (from, to) => {
            const miles = straightMiles(points[from], points[to]) * DETOUR;
            return { minutes: miles / mph * 60 + arrive, miles };
        };
    }
}

/**
 * The soonest anyone can bring an order from `shop` to `drop`: { userId, minutes, miles }, or null.
 * The time to the shop overlaps with preparing the order.
 * @param {Array<{ userId, mode, lat, lng, active }>} people
 */
export async function soonestDelivery({ shop, drop, people, prepMinutes = 0, pickedUp = false }, { fetcher = fetch } = {}) {
    // The nearest few of each way of travelling are enough, and keep the lookup small.
    const byMode = new Map();
    for (const person of [...people].sort((a, b) => a.active - b.active || straightMiles(a, shop) - straightMiles(b, shop))) {
        const group = byMode.get(person.mode) || byMode.set(person.mode, []).get(person.mode);
        if (group.length < 5) group.push(person);
    }
    const found = await Promise.all([...byMode].map(async ([mode, group]) => {
        const travel = await travelTable(mode, [shop, drop, ...group], fetcher);
        return group.map((person, index) => {
            const [there, onward] = pickedUp ? [{ minutes: 0 }, travel(index + 2, 1)] : [travel(index + 2, 0), travel(0, 1)];
            if (!there || !onward) return null;
            const collected = pickedUp ? 0 : Math.max(prepMinutes, there.minutes + person.active * QUEUE) + HANDOFF;
            return { userId: person.userId, minutes: Math.ceil(collected + onward.minutes + HANDOFF), miles: Math.round(onward.miles * 10) / 10 };
        });
    }));
    return found.flat().filter(option => option && option.minutes <= LONGEST).sort((a, b) => a.minutes - b.minutes)[0] || null;
}
