// Signing in by text message: whose number it is, and sending the code.
//
// In Blobs (`sign-in-numbers`), which every release shares:
//   number/<hash>   { userId, usedAt }   the account a number signs in to
//   person/<user>   { phone, at }        the number of an account
//   campaign        what Twilio said about sending our own wording
//
// This is apart from chats by text (phone-texts.mjs): agreeing to one is not agreeing to the other.
//
// Numbers go through Twilio Verify, which needs no approval. Emojis and links are our own wording, which
// carriers block until a campaign that covers sign-in codes is approved; until then the text has numbers.
import jwt from 'jsonwebtoken';
import { sharedRecords } from './shared-record.mjs';
import { cleanPhone, createVerify, numberKey, personKey, twilio } from './phone-texts.mjs';

export const numberRecords = sharedRecords('sign-in-numbers');
const HOUR = 3600000, DAY = 24 * HOUR;
/** Phone companies give old numbers to new people. One that wasn't used this long needs the account's email again. */
const UNUSED = 90 * DAY;
const PROOF = 'number-proof';
/** +1 numbers that are billed as international calls: the favourites of people who run up texting bills. */
const COSTLY = new Set('242 246 264 268 284 345 441 473 649 658 664 721 758 767 784 809 829 849 868 869 876 900'.split(' '));

/** A US or Canadian mobile number as +1…, or null. */
export const signInPhone = value => { const phone = cleanPhone(value); return phone && !COSTLY.has(phone.slice(2, 5)) ? phone : null; };
export const maskPhone = phone => `(•••)\u00a0•••-${String(phone).slice(-4)}`;

/** Shows that this number's code was right, for the half hour it takes to add an email. */
export const proveNumber = phone => jwt.sign({ phone, for: PROOF }, process.env.JWT_SECRET, { expiresIn: '30m' });
export function readProof(proof) {
    try {
        const claims = jwt.verify(String(proof || ''), process.env.JWT_SECRET, { algorithms: ['HS256'] });
        return claims.for === PROOF ? signInPhone(claims.phone) : null;
    } catch { return null; }
}

const fail = (status, message) => { throw Object.assign(new Error(message), { status, told: true }); };
const codes = campaign => campaign.us_app_to_person_usecase === '2FA' || /sign[- ]?in (?:code|link)|log[- ]?in code|verification code/i.test([campaign.description, ...(campaign.message_samples || [])].join(' '));

export function createSignInNumbers({ records = numberRecords, call = twilio, verify = createVerify({ call }), now = Date.now } = {}) {
    /** The approved campaign to send sign-in codes with: { service, links }, or null. One for people of 21 and over doesn't do: anyone may sign in. */
    async function campaign() {
        const account = process.env.TWILIO_ACCOUNT_SID;
        if (!account || !process.env.TWILIO_AUTH_TOKEN) return null;
        try {
            const known = await records.read('campaign');
            if (known?.account === account && now() - known.at < (known.service ? 6 : 1) * HOUR) return known.service ? known : null;
            const list = await call('https://messaging.twilio.com/v1/Services?PageSize=50');
            if (!list.ok) throw new Error(`Twilio answered ${list.status}`);
            let found = { service: null, links: false };
            for (const { sid } of list.data.services || []) {
                const [about, numbers] = await Promise.all(['Compliance/Usa2p', 'PhoneNumbers?PageSize=1'].map(path => call(`https://messaging.twilio.com/v1/Services/${sid}/${path}`)));
                const approved = about.data.compliance?.find(each => each.campaign_status === 'VERIFIED' && !each.age_gated && codes(each));
                if (approved && numbers.data.phone_numbers?.length) { found = { service: sid, links: approved.has_embedded_links === true }; break; }
            }
            await records.change('campaign', () => ({ ...found, account, at: now() }));
            return found.service ? found : null;
        } catch (error) {
            console.error('sign-in-numbers: could not check the campaign:', error?.message || error);
            return null;
        }
    }

    const ownerOf = async phone => records.read(numberKey(phone));
    const phoneOf = async userId => (await records.read(personKey(userId)))?.phone || null;

    async function forget(userId) {
        const phone = await phoneOf(userId);
        if (phone && (await ownerOf(phone))?.userId === userId) await records.remove(numberKey(phone));
        if (phone) await records.remove(personKey(userId));
    }

    return {
        campaign, phoneOf, forget,
        sendNumbers: phone => verify.send(phone),
        checkNumbers: (phone, code) => verify.check(phone, code),

        /** Texts an emoji code, and the link when those are approved. False when it couldn't be sent. */
        async sendEmojis(phone, { picked, brand, link }, { service, links }) {
            const body = `${picked.map(each => each.emoji).join('')} is your ${brand} sign-in code (${picked.map(each => each.name).join(', ')}).${links && link ? ` Or open ${link}` : ''}`;
            const { ok, data } = await call(`https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_ACCOUNT_SID}/Messages.json`, { To: phone, MessagingServiceSid: service, Body: body });
            if (!ok) console.error('sign-in-numbers: not sent, Twilio code', data.code);
            return ok;
        },

        /** The account a confirmed number signs in to, or null. `load(userId)` gets its record, or null when it is gone. */
        async account(phone, load) {
            const found = await ownerOf(phone);
            if (!found) return null;
            const record = await load(found.userId);
            if (!record || (record.fields?.Email && now() - found.usedAt > UNUSED)) return null;
            await records.change(numberKey(phone), before => (before?.userId === found.userId ? { ...before, usedAt: now() } : undefined));
            return record;
        },

        /** Makes a confirmed number sign in to this account, in place of the one it had. */
        async attach(userId, phone, load) {
            const found = await ownerOf(phone);
            if (found && found.userId !== userId) {
                const other = await load(found.userId);
                // Without an email, that number is the only way into the other account.
                if (other && !other.fields?.Email && other.fields?.Name !== 'Deleted account') fail(409, 'That number has an account of its own. Sign in with it and delete that account first, or use another number.');
                await forget(found.userId);
            }
            if (await phoneOf(userId) !== phone) await forget(userId);
            await records.change(numberKey(phone), () => ({ userId, usedAt: now() }));
            await records.change(personKey(userId), () => ({ phone, at: new Date(now()).toISOString() }));
        }
    };
}
export const signInNumbers = createSignInNumbers();
