// Once a day: closes job requests nobody answered, and reminds providers whose certification is ending.
import { createServicesDesk } from './utils/services-desk.mjs';

export default async () => {
    const { expired, reminded } = await createServicesDesk({ live: true }).daily();
    if (expired || reminded) console.log(`[services] Closed ${expired} requests, reminded ${reminded} people.`);
};
export const config = { schedule: '20 17 * * *' };
