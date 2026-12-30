// Lets the CommonJS functions use plan-guests.mjs, which is an ES module.
// They pass their event along, which is what gives them access to what every release shares.
module.exports = {
    loadPlanGuests: async event => {
        const planGuests = await import('./plan-guests.mjs');
        planGuests.connectSharedPeople(event);
        return planGuests;
    }
};
