// Services people can be certified for and hired for, and the agreement they sign. The pages and the server
// both read this. To add a service, add it to SERVICES; nothing in the database changes.
// The server's rules are in netlify/functions/utils/services-desk.mjs.

/** Papers someone may have. They type what it is and when it ends; a reviewer sees the original. Copies are never kept. */
export const CREDENTIALS = {
    'drivers-license': { name: 'Driver’s license', expires: true },
    'vehicle-insurance': { name: 'Vehicle insurance', expires: true },
    'liability-insurance': { name: 'Liability insurance', expires: true },
    'first-aid': { name: 'First aid or CPR', expires: true },
    'food-handler': { name: 'Food handler card', expires: true },
    'alcohol-server': { name: 'Alcohol server certification (RBS)', expires: true },
    trade: { name: 'Trade or business license', expires: true },
};

/**
 * `hire`: people can be asked for it here (deliveries have their own pages). `credentials`: what applies, with
 * when it is needed; `must` ones are required. `references`: how many people who can speak for them.
 */
export const SERVICES = {
    delivery: {
        name: 'Local delivery', short: 'Brings orders from small shops to people nearby.', hire: false, references: 1,
        ask: 'Any delivery experience, when you’re usually free, and what you can carry',
        credentials: { 'drivers-license': 'Needed to deliver by car', 'vehicle-insurance': 'Needed to deliver by car' },
        confirm: ['I have what the law asks for to travel the way I chose.', 'I’ll handle orders and customers’ addresses with care, and use them only to deliver.'],
    },
    'event-host': {
        name: 'Event host', short: 'Runs an event on the day and looks after its guests.', hire: true, references: 2,
        ask: 'Events you’ve hosted, how many people, and what you enjoy hosting',
        credentials: { 'liability-insurance': 'Some venues ask for it', 'first-aid': 'If you have it' },
        confirm: ['I’ll learn the venue’s rules and exits before guests arrive.', 'I’ll stay until the agreed end, and call for help in an emergency.'],
    },
    workshop: {
        name: 'Workshop or lesson', short: 'Teaches a craft, skill or activity.', hire: true, references: 2,
        ask: 'What you teach, for how long, and the tools or materials involved',
        credentials: { 'liability-insurance': 'Recommended when tools or heat are involved', 'first-aid': 'If you have it' },
        confirm: ['I’ll explain how to do it safely before anyone starts.'],
    },
    performance: {
        name: 'Music, photo and performance', short: 'Plays, performs or takes photos at an event.', hire: true, references: 2,
        ask: 'What you do, where people can see or hear it, and the equipment you bring',
        credentials: { 'liability-insurance': 'Some venues ask for it' },
        confirm: ['I have the rights to what I play or show, and I’ll ask before sharing photos of guests.'],
    },
    food: {
        name: 'Food and drink service', short: 'Prepares or serves food and drinks at an event.', hire: true, references: 2,
        ask: 'What you prepare or serve, for how many people, and where you’ve worked',
        credentials: { 'food-handler': { must: true, when: 'Required' }, 'alcohol-server': 'Needed to serve alcohol', 'liability-insurance': 'Some venues ask for it' },
        confirm: ['I’ll follow food safety rules, and won’t serve alcohol without the certification for it.'],
    },
    crew: {
        name: 'Setup and crew', short: 'Sets up, packs down and helps an event run.', hire: true, references: 2,
        ask: 'Work you’ve done, tools you have, and what you can lift or drive',
        credentials: { 'drivers-license': 'If you’ll drive', 'vehicle-insurance': 'If you’ll drive', trade: 'For work that needs one' },
        confirm: ['I’ll do only work I’m trained and licensed for.'],
    },
};
export const isService = key => typeof key === 'string' && Object.hasOwn(SERVICES, key);
/** [{ key, name, when, must }] */
export const credentialsFor = service => Object.entries(SERVICES[service].credentials).map(([key, rule]) => ({ key, name: CREDENTIALS[key].name, when: rule.when || rule, must: rule.must === true }));

/** What a reviewer does before certifying anyone. All of them are required. */
export const CHECKS = {
    identity: 'I saw their government photo ID, and the name matches',
    talked: 'I talked with them in person or on a video call',
    references: 'I heard from someone who can speak for them',
};
export const CERTIFIED_MONTHS = 12;
export const RENEW_DAYS = 30;
/** Ratings are shown from this many on, so one person's opinion isn't someone's whole reputation. */
export const SHOWN_FROM = 3;

/**
 * The contractor agreement. Raise `version` whenever the points change: everyone signs again before new work.
 * Signatures keep the version, so its words stay findable in this file's history.
 */
export const AGREEMENT = {
    version: 1,
    title: 'Independent provider agreement',
    points: [
        'I work for myself. I’m not an employee, agent or partner of WTFun, UMW Community Collaborative, or the shops and organizers who hire me.',
        'The shop or organizer who books me hires me. WTFun checks providers and introduces people, and isn’t part of our contract.',
        'I choose which work to take, when I work and how I do it. I set my own rates for jobs. For deliveries, I see the fee first and can turn any of them down.',
        'I can work for anyone else, including competitors.',
        'I provide my own tools, transport and insurance, and pay my own taxes and expenses.',
        'What I’ve said about myself is true. I’ll update it when something changes, such as a license that ends.',
        'People I work for can rate me. My certification can be paused or ended for safety, dishonesty or repeated poor service.',
        'I’m 18 or older.',
    ],
};
/** What someone agrees to when they ask for, or are booked for, a job. Raise `version` when it changes. */
export const JOB_TERMS = {
    version: 1,
    points: [
        'The organizer hires the provider directly, as an independent contractor, for the work, time, place and price written here.',
        'The organizer pays the provider directly, no later than 30 days after the work is done.',
        'Either of them can cancel before it starts. Tell each other as early as you can.',
        'WTFun isn’t part of this contract. Being certified means the checks listed were done, not a guarantee of the work.',
    ],
};

/** A rate as people read it: "$45 an hour". */
export const rateText = ({ rateCents, rateUnit }) => (rateCents == null ? 'Price on request' : `$${(rateCents / 100).toFixed(rateCents % 100 ? 2 : 0)} ${rateUnit === 'job' ? 'per job' : 'an hour'}`);
export const estimateFor = ({ rateCents, rateUnit }, hours) => (rateCents == null ? null : rateUnit === 'job' ? rateCents : Math.round(rateCents * hours));

export const JOB_WORDS = {
    requested: 'Waiting for an answer', offered: 'New price to agree', booked: 'Booked', done: 'Done', no_show: 'Didn’t come',
    declined: 'Turned down', cancelled: 'Cancelled', expired: 'Not answered in time',
};
