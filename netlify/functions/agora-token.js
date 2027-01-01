// v3.8: Generates temporary Agora RTC tokens for stream authentication
//
// Environment variables required:
//   AGORA_APP_ID - Agora project App ID
//   AGORA_APP_CERTIFICATE - Agora project App Certificate
//
// When AGORA_APP_ID is not set, returns a "no-token" response so the client
// can still initialize in testing mode (Agora allows tokenless joins in
// testing projects).
//
// Anyone with the link can watch. Going live on a plan is for the people who can edit it.

import agora from 'agora-token/src/RtcTokenBuilder2.js';
import invites from './utils/plan-email-invites.mjs';
import { readPlan, readPlanRole } from './utils/plan-guests.mjs';

const { RtcTokenBuilder, Role } = agora;

const AGORA_APP_ID = process.env.AGORA_APP_ID || '';
const AGORA_APP_CERTIFICATE = process.env.AGORA_APP_CERTIFICATE || '';

// Token privilege expiration: 24 hours (in seconds)
const TOKEN_EXPIRY_SECONDS = 86400;

const reply = (status, body) => new Response(body ? JSON.stringify(body) : null, { status, headers: {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Content-Type': 'application/json',
} });

export function createAgoraTokenHandler({ appId = AGORA_APP_ID, certificate = AGORA_APP_CERTIFICATE, load = readPlan, readRole = readPlanRole, build = RtcTokenBuilder.buildTokenWithUid.bind(RtcTokenBuilder) } = {}) {
    return async request => {
        if (request.method === 'OPTIONS') return reply(204);
        if (request.method !== 'POST') return reply(405, { error: 'Method Not Allowed' });
        try {
            const { channelName, uid = 0, role = 'host' } = await request.json();
            if (!channelName) return reply(400, { error: 'channelName is required' });

            if (!appId || !certificate) {
                console.warn('[agora-token] AGORA_APP_ID or AGORA_APP_CERTIFICATE not set. Returning test mode response.');
                return reply(200, {
                    token: null, appId: appId || '', channel: channelName, uid, testMode: true,
                    message: 'Agora credentials not configured. Running in test mode (no token required for Agora testing projects).',
                });
            }

            if (role === 'host') {
                const actor = invites.getActor(request);
                if (!actor) return reply(403, { error: 'Authentication required to start a stream' });
                const plan = invites.isRecordId(channelName) ? await load(channelName) : null;
                if (!plan || await readRole(actor, plan) === 'guest') return reply(403, { error: 'Only the plan\u2019s collaborators can go live.' });
            }

            const token = build(appId, certificate, channelName, uid, role === 'host' ? Role.PUBLISHER : Role.SUBSCRIBER, TOKEN_EXPIRY_SECONDS, TOKEN_EXPIRY_SECONDS);
            console.log(`[agora-token] Token generated for channel="${channelName}" role="${role}" uid=${uid}`);
            return reply(200, { token, appId, channel: channelName, uid, expireAt: Math.floor(Date.now() / 1000) + TOKEN_EXPIRY_SECONDS });
        } catch (error) {
            console.error('[agora-token] Error:', error);
            return reply(500, { error: 'Internal server error generating token' });
        }
    };
}

export default createAgoraTokenHandler();
