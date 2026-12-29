// Lets the CommonJS functions use plan-guests.mjs, which is an ES module.
module.exports = { loadPlanGuests: () => import('./plan-guests.mjs') };
