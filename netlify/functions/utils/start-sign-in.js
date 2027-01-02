// Sends a sign-in code, by email or text. Used by /api/auth-start (signing in) and
// /api/sign-in-details (adding an email or number to an account).
//
// A page that can show emojis says so (`emojis: true`). It gets them unless the person
// chose numbers, or too many emoji codes were guessed wrong (sign-in-limits.mjs).
const sgMail = require('@sendgrid/mail');
const { createSignInRequest } = require('./email-sign-in');
const { AUTH_FROM, fetchStoreName } = require('./email-config');
const { brandSender } = require('./brands');
const { signInLimits } = require('./sign-in-limits.mjs');
const { maskPhone, signInNumbers, signInPhone } = require('./sign-in-numbers.mjs');

const TOO_MANY = 'Too many codes were asked for. Use the newest one we sent, or try again in an hour.';
const refuse = (status, message) => { throw Object.assign(new Error(message), { status, told: true }); };

const escapeHtml = value => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));

function cleanStoreName(value) {
    if (typeof value !== 'string') return null;
    const normalized = value.replace(/[\r\n]+/g, ' ').trim();
    return normalized ? normalized.slice(0, 120) : null;
}

function cleanEmail(value) {
    const email = String(value || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) refuse(400, 'Enter a valid email address.');
    return email;
}

/** Who is asking: their connection's address, and the site's own, never one the browser made up. */
function requestPlace(headers, siteUrl) {
    const ip = String(headers['x-nf-client-connection-ip'] || '').trim() || null;
    const host = String(headers['x-forwarded-host'] || headers.host || '').split(',')[0].trim();
    let origin = null;
    try {
        const claimed = siteUrl ? new URL(siteUrl) : null;
        if (claimed && claimed.host === host) origin = claimed.origin;
        else if (host) origin = `${/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ? 'http' : 'https'}://${host}`;
    } catch { origin = null; }
    return { ip, origin };
}
const linkFor = (origin, token) => `${origin}/.netlify/functions/auth-confirm?token=${token}`;

/** The email with the code. Without `link`, the code only adds the address to an account. */
function buildCodeEmail({ to, code, picked, storeName, link }) {
    const brand = storeName || 'WhatTheFun';
    const names = picked ? picked.map(each => each.name).join(', ') : '';
    const inText = picked ? `${code} (${names})` : code;
    const shown = picked
        ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:12px 0;"><tr>${picked.map(each => `<td style="padding:0 22px 0 0;text-align:center;font-size:40px;line-height:1.3;">${each.emoji}<div style="font-size:13px;color:#555;">${escapeHtml(each.name)}</div></td>`).join('')}</tr></table>`
        : `<p style="font-size:28px;font-weight:700;letter-spacing:6px;font-family:monospace;margin:12px 0;">${code}</p>`;
    const how = picked ? 'Tap these three, in this order, in the sign-in window' : 'Enter it in the sign-in window';
    const end = `The code${link ? ' and link expire' : ' expires'} in 15 minutes. Never give it to anyone. If you did not ask for it, you can ignore this email.`;
    return {
        to,
        from: brandSender(storeName) || { name: storeName ? `${storeName} on WhatTheFun` : AUTH_FROM.name, email: AUTH_FROM.email },
        subject: `${code} is your ${brand} ${link ? 'sign-in code' : 'code'}`,
        text: `Your ${link ? 'sign-in code' : 'code'} for ${brand} on WhatTheFun is ${inText}\n\n${how}${link ? `, or open this link to sign in instead: ${link}` : '.'}\n\n${end}`,
        html: `<p>Hello!</p><p>Your ${link ? 'sign-in code' : 'code'} for <strong>${escapeHtml(brand)}</strong> on WhatTheFun is:</p>${shown}`
            + (link ? `<p>${how}, or sign in with the link instead:</p><p><a href="${link}" style="display:inline-block;background:#667eea;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none;">Sign In</a></p>` : `<p>${how}.</p>`)
            + `<p style="color:#666;font-size:13px;">${end}</p>`,
        categories: link ? ['authentication', 'magic-link'] : ['authentication']
    };
}

/** What the tab that asked needs: never the code. */
const forTab = (request, more) => ({ channelId: request.channelId, pollKey: request.pollKey, expiresAt: request.expiresAt.toISOString(), kind: request.kind, ...(request.emojis && { emojis: request.emojis }), ...more });

// Signing in must go on when the limits can't be reached: six digits are safe without them.
async function kindFor(address, ip, wanted, limits) {
    if (!wanted) return 'digits';
    return await limits.emojisOk({ address, ip }).catch(error => { console.error('[sign-in] Limits unavailable:', error.message); return false; }) ? 'emoji' : 'digits';
}

async function startByEmail({ email, emojis, storeId, origin, ip, link = true }, { pool, limits = signInLimits, send = message => sgMail.send(message) } = {}) {
    const address = cleanEmail(email);
    if (!await limits.mayAsk({ email: address, ip }).catch(error => { console.error('[sign-in] Limits unavailable:', error.message); return true; })) refuse(429, TOO_MANY);
    const request = await createSignInRequest(address, pool, { kind: await kindFor(address, ip, emojis, limits) });
    const storeName = cleanStoreName(await fetchStoreName(storeId));
    await send(buildCodeEmail({ to: address, code: request.code, picked: request.picked, storeName, link: link && linkFor(origin, request.token) }));
    return forTab(request, { sender: AUTH_FROM.email });
}

async function startByText({ phone, emojis, origin, ip, link = true }, { pool, limits = signInLimits, numbers = signInNumbers } = {}) {
    const number = signInPhone(phone);
    if (!number) refuse(400, 'Enter a US or Canadian mobile number with its area code.');
    // Texts cost money, so without the limits none are sent.
    if (!await limits.mayAsk({ phone: number, ip })) refuse(429, TOO_MANY);
    const own = emojis ? await numbers.campaign() : null;
    if (own && await kindFor(number, ip, true, limits) === 'emoji') {
        const request = await createSignInRequest(null, pool, { kind: 'emoji', phone: number });
        if (await numbers.sendEmojis(number, { picked: request.picked, brand: 'WTFun', link: link && linkFor(origin, request.token) }, own)) return forTab(request, { phone: maskPhone(number), linked: Boolean(own.links && link) });
    }
    const problem = await numbers.sendNumbers(number);
    if (problem) refuse(problem.status, problem.message);
    return forTab(await createSignInRequest(null, pool, { kind: 'verify', phone: number }), { phone: maskPhone(number) });
}

module.exports = { buildCodeEmail, requestPlace, startByEmail, startByText };
