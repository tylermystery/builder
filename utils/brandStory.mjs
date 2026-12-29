// Storewide words and photos a brand has already published on its own website. The full-screen
// item view uses them where an activity has nothing of its own yet. The website itself
// (tools/brand-sites) takes its FAQ from here, so the two always agree.
const TMT = 'reclj1bpe0wjlZsFz';
const TMT_PHOTOS = '/brands/tylers-mystery-tours/assets';

export const TMT_FAQ = [
    ['What separates you from other companies?', 'We specialize and take pride in our unique, engaging activities that bond a group like no other. Forget typical outdated team building and ice breakers — remember mystery trips and adventure!'],
    ['Will I, or anyone in my group, know the details of the event?', 'Yes, typically a liaison will help us customize an event for your group and know all the necessary details. We will work directly with your liaison to tailor your event to your group’s size, budget, energy level, competitiveness, age-range, etc.!'],
    ['What kind of activities are to be expected?', 'Activities that can take place on a TMT event are only as limited as our imaginations. We can arrange anything — from extreme sports to volunteering opportunities to relaxing getaways. Contact us for examples that would be perfect for your particular group!'],
    ['How much is this going to cost?', 'Trip costs range drastically depending on each aspect of your event, including in particular: activities, destinations, accommodations, and group size.'],
    ['What if we have dietary, physical, or religious restrictions?', 'All individual restrictions will be accommodated with a variety of options or alternatives as desired.'],
    ['Are your trips safe and do you have insurance?', 'Safety is of utmost importance to us at TMT. We pride ourselves on observing every safety precaution. We are a fully-insured limited liability company and will collect and retain limited liability releases for all participants.'],
];

export const BRAND_STORIES = {
    [TMT]: {
        look: 'tmt',
        font: 'https://fonts.googleapis.com/css2?family=Alegreya+Sans:ital,wght@0,400;0,500;0,700;0,800;1,500&display=swap',
        contact: '/contact',
        policy: '/shipping-and-return-policy',
        phone: '(415) 484-5202',
        tel: 'tel:+14154845202',
        // From the website's reviews.
        quotes: [
            { text: 'Tyler’s Mystery Tours is amazing! I wanted to host a custom all-day company picnic, as we do every year. I had heard last year - before I came on - it was a total bust. We had an amazing day with really great BBQ and a really fun game of fort battle to start, as well as my personal favorite, a wipeout inflatable with an all-day operator. Everyone said it was the best one they have had and it made me look good!', credit: 'Nirea S.' },
            { text: 'You won’t know where you’re going, you won’t know what you’re doing, but you’re going to remember it for years to come!', credit: 'Deborah W.' },
        ],
        // The questions about whole trips (what to expect, what a trip costs) don't fit a page about one priced activity.
        faqs: [4, 5, 1, 0].map(index => ({ question: TMT_FAQ[index][0], answer: TMT_FAQ[index][1] })),
        // From the booking policy.
        included: ['All planning and preparation', 'Delivery and setup', 'Hosting on the day'],
        terms: ['Delivery is included for Oakland and San Francisco. Other areas need the travel fee add-on.', '35% is due to book.', 'Fully refundable within 30 days, except within 7 days of the event.'],
        // Used when none of an activity's own catalog photos can be shown.
        photos: {
            recrhajsxbtfXqEsz: [`${TMT_PHOTOS}/fort-battles-still.webp`, `${TMT_PHOTOS}/team-boxes.webp`], // Fort Battle
        },
    },
};

/** The brand's story for an item it carries under its own name, or null. */
export const brandStory = brand => BRAND_STORIES[brand?.storeId] || null;

/** An activity's own approved words first, then the store's general ones, then the website's, up to `most`. */
export function fillWith(own = [], fallback = [], most = 3) {
    const list = [...own].sort((a, b) => Boolean(a.general) - Boolean(b.general));
    return list.length >= most ? list : [...list, ...fallback.slice(0, most - list.length)];
}

/** "(collaborative, competitive) - Build a fort" → its traits and the text without them. */
export function splitTraits(text) {
    const found = /^\s*\(([^()]{3,90})\)\s*[-–—:]?\s*/.exec(text || '');
    const traits = found ? found[1].split(/,|&| and /).map(trait => trait.trim()).filter(Boolean) : [];
    if (!traits.length || traits.some(trait => trait.length > 24)) return { traits: [], length: 0 };
    return { traits: traits.slice(0, 5), length: found[0].length };
}
