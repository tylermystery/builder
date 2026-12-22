import test from 'node:test';
import assert from 'node:assert/strict';

// Setup minimal global document and window for imports that expect a browser environment
if (!globalThis.window) {
    globalThis.window = globalThis;
}
if (!globalThis.window.location) {
    globalThis.window.location = { search: '', origin: 'http://localhost', hostname: 'localhost' };
}
if (!globalThis.document) {
    globalThis.document = {
        readyState: 'complete',
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent() { return true; },
        getElementById() { return null; },
        querySelector() { return null; },
        querySelectorAll() { return []; }
    };
}
if (!globalThis.localStorage) {
    globalThis.localStorage = {
        getItem() { return null; },
        setItem() {},
        removeItem() {}
    };
}

const { state } = await import('../state.js');
const {
    isCurrentPlanOwner,
    removeCollaboratorFromSession,
    addPlanOwner,
    removePlanOwner
} = await import('../api.js');
const { deletePlanInvite } = await import('../utils/planInviteRoster.js');

test('isCurrentPlanOwner identifies creator, co-owners, and store owners', () => {
    const ownerId = 'recTestOwner123';
    const coOwnerId = 'recTestCoOwner456';
    const regularId = 'recTestRegular789';
    const storeOwnerId = 'recStoreOwner111';

    state.session.user = { id: ownerId, isAuthenticated: true };
    state.session.planActivity = {
        createdBy: ownerId,
        owners: [coOwnerId]
    };
    state.session.loadedCollaborators = [ownerId, coOwnerId, regularId];
    state.session.storeId = 'recStore123';

    // Creator is owner
    assert.equal(isCurrentPlanOwner(ownerId), true);

    // Co-owner in planActivity.owners is owner
    assert.equal(isCurrentPlanOwner(coOwnerId), true);

    // Regular collaborator is not owner
    assert.equal(isCurrentPlanOwner(regularId), false);

    // Store owner
    state.session.user = { id: storeOwnerId, isAuthenticated: true, isOwner: true, ownedStoreId: 'recStore123' };
    assert.equal(isCurrentPlanOwner(storeOwnerId), true);

    // Unauthenticated user is not owner
    state.session.user = { id: null, isAuthenticated: false };
    assert.equal(isCurrentPlanOwner(null), false);
});

test('addPlanOwner adds co-owner and removePlanOwner removes co-owner', async () => {
    const ownerId = 'recTestOwner123';
    const collaboratorId = 'recTestCollab999';

    state.session.id = 'recPlanSession1';
    state.session.user = { id: ownerId, isAuthenticated: true };
    state.session.planActivity = { createdBy: ownerId, owners: [] };
    state.session.loadedCollaborators = [ownerId, collaboratorId];

    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => Response.json({ records: [], id: 'recPlanSession1', fields: {} });

    try {
        const added = await addPlanOwner('recPlanSession1', collaboratorId);
        assert.equal(added, true);
        assert.ok(state.session.planActivity.owners.includes(collaboratorId));
        assert.equal(isCurrentPlanOwner(collaboratorId), true);

        const removed = await removePlanOwner('recPlanSession1', collaboratorId);
        assert.equal(removed, true);
        assert.ok(!state.session.planActivity.owners.includes(collaboratorId));
        assert.equal(isCurrentPlanOwner(collaboratorId), false);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test('removeCollaboratorFromSession handles guest profiles and authenticated members', async () => {
    const ownerId = 'recTestOwner123';
    const guestId = 'guest_temp_987';
    const authId = 'recTestMember555';

    state.session.id = 'recPlanSession2';
    state.session.user = { id: ownerId, isAuthenticated: true };
    state.session.userProfiles = new Map([
        [ownerId, 'Owner Name'],
        [guestId, 'Guest Person'],
        [authId, 'Auth Member']
    ]);
    state.session.loadedCollaborators = [ownerId, authId];
    state.session.leftCollaborators = [];
    state.session.planActivity = { createdBy: ownerId, owners: [authId] };

    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
        if (typeof url === 'string' && url.includes('/Sessions/recPlanSession2')) {
            return Response.json({
                id: 'recPlanSession2',
                fields: {
                    Collaborators: [ownerId, authId],
                    'Items with Variations': JSON.stringify({ leftCollaborators: [] })
                }
            });
        }
        return Response.json({ records: [], id: 'recPlanSession2', fields: {} });
    };

    try {
        // Remove guest
        const guestRemoved = await removeCollaboratorFromSession('recPlanSession2', guestId);
        assert.equal(guestRemoved, true);
        assert.equal(state.session.userProfiles.has(guestId), false);

        // Remove authenticated member
        const authRemoved = await removeCollaboratorFromSession('recPlanSession2', authId);
        assert.equal(authRemoved, true);
        assert.equal(state.session.userProfiles.has(authId), false);
        assert.ok(!state.session.loadedCollaborators.includes(authId));
        assert.ok(state.session.leftCollaborators.includes(authId));
        assert.ok(!state.session.planActivity.owners.includes(authId));
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test('deletePlanInvite invokes api with action delete', async () => {
    const originalFetch = globalThis.fetch;
    const originalLocalStorage = globalThis.localStorage;

    globalThis.localStorage = { getItem: () => 'valid-jwt-token' };
    state.session.id = 'recPlanSession3';
    state.session.user = { id: 'recTestOwner123', isAuthenticated: true };

    const requests = [];
    globalThis.fetch = async (url, options) => {
        requests.push({ url, body: JSON.parse(options.body) });
        return Response.json({ success: true, invitees: [] });
    };

    try {
        const result = await deletePlanInvite('invite-uuid-1234', 'recPlanSession3');
        assert.equal(result, true);
        assert.equal(requests.length, 2);
        assert.deepEqual(requests[0].body, {
            sessionId: 'recPlanSession3',
            inviteId: 'invite-uuid-1234',
            action: 'delete'
        });
        assert.deepEqual(requests[1].body, {
            sessionId: 'recPlanSession3'
        });
    } finally {
        globalThis.fetch = originalFetch;
        globalThis.localStorage = originalLocalStorage;
    }
});
