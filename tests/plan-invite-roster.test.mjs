import test from 'node:test';
import assert from 'node:assert/strict';
import { state } from '../state.js';
import { getPlanInviteRoster, refreshPlanInviteRoster } from '../utils/planInviteRoster.js';

test('the private roster clears after switching plans or signing out, even with a request still in flight', async () => {
    const { document, localStorage, fetch } = globalThis;
    const { id, user } = state.session;
    globalThis.document = new EventTarget();
    globalThis.localStorage = { getItem: () => 'signed-in-session-placeholder' };
    state.session.user = { id: 'recTestOwner', isAuthenticated: true };
    state.session.id = 'recFirstPlan';
    const pending = { id: 'invite-one', status: 'invited', email: 'invitee@example.test' };
    const sendRoster = () => Response.json({ invitees: [pending] });

    try {
        globalThis.fetch = async () => sendRoster();
        await refreshPlanInviteRoster();
        assert.deepEqual(getPlanInviteRoster(), [pending]);

        let finishFirstPlanRequest;
        globalThis.fetch = () => new Promise(resolve => { finishFirstPlanRequest = resolve; });
        const firstPlanRequest = refreshPlanInviteRoster();
        state.session.id = 'recSecondPlan';
        assert.deepEqual(getPlanInviteRoster(), []);

        globalThis.fetch = async () => Response.json({ invitees: [] });
        await refreshPlanInviteRoster();
        finishFirstPlanRequest(sendRoster());
        await firstPlanRequest;
        assert.deepEqual(getPlanInviteRoster(), []);

        globalThis.fetch = async () => sendRoster();
        await refreshPlanInviteRoster();
        state.session.user.isAuthenticated = false;
        await refreshPlanInviteRoster();
        assert.deepEqual(getPlanInviteRoster(), []);
    } finally {
        Object.assign(globalThis, { document, localStorage, fetch });
        Object.assign(state.session, { id, user });
    }
});
