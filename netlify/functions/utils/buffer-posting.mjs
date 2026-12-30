// Posting through Buffer (https://developers.buffer.com). One of the ways a store's social accounts can
// be linked: see social-connections.mjs for what every way must offer.
const API = 'https://api.buffer.com';
const UPLOADS = 'https://uploads.buffer.com/uploads';
const SERVICES = ['linkedin', 'instagram', 'facebook'];
const KINDS = { linkedin: ['page', 'business'], facebook: ['page', 'business'], instagram: ['business', 'account'] }; // the best match first
const NEEDS = 'In Buffer, make a new key and include the permissions to read your account, read and write posts, and read and write assets (media).';

/** `uncertain` means the post may have gone out anyway, so it must not simply be tried again. */
const problem = (message, { status = 409, uncertain = false } = {}) => Object.assign(new Error(message), { status, uncertain });

async function ask(key, query, variables = {}, fetcher = fetch) {
    let response;
    let result;
    try {
        response = await fetcher(API, {
            method: 'POST',
            headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ query, variables }),
            signal: AbortSignal.timeout(20000),
        });
        result = await response.json();
    } catch {
        throw problem('Buffer didn’t answer. Try again shortly.', { status: 503, uncertain: true });
    }
    const code = result?.errors?.[0]?.extensions?.code;
    if (response.status === 429 || code === 'RATE_LIMIT_EXCEEDED') throw problem('Buffer is limiting how often this site can ask it for things. Try again in 15 minutes.', { status: 429 });
    if (response.status === 401 || code === 'UNAUTHENTICATED' || code === 'UNAUTHORIZED') throw problem('Buffer didn’t accept the key. It may have been replaced or deleted in Buffer.');
    if (code === 'FORBIDDEN') throw problem(`Buffer’s key doesn’t allow this. ${NEEDS}`);
    if (code === 'NOT_FOUND') throw Object.assign(problem('That isn’t in Buffer any more.'), { missing: true });
    if (code === 'GRAPHQL_VALIDATION_FAILED' || code === 'BAD_USER_INPUT') throw problem('Buffer didn’t accept this post.');
    if (!response.ok || result?.errors || !result?.data) {
        console.warn('[buffer]', { status: response.status, code: code || null });
        throw problem('Buffer couldn’t do this. Try again shortly.', { status: 503, uncertain: true });
    }
    return result.data;
}

const trouble = channel => (channel.isDisconnected ? 'Buffer lost its link to this account. Reconnect it in Buffer.'
    : channel.isLocked ? 'This account is locked in Buffer, because the plan covers fewer accounts.'
        : channel.isQueuePaused ? 'Posting is paused for this account in Buffer.'
            : (channel.service === 'instagram' && channel.type === 'profile') ? 'Buffer sees this as a personal Instagram account. Reconnect it in Buffer as a professional account.'
                : channel.type === 'group' ? 'Buffer can’t post to groups by itself.' : null);

/** The LinkedIn, Instagram and Facebook accounts a key can post to, best match first. */
export async function bufferAccounts(key, fetcher = fetch) {
    const { account } = await ask(key, 'query { account { organizations { id } } }', {}, fetcher);
    const found = [];
    for (const { id } of account.organizations) {
        const { channels } = await ask(key, `query Channels($input: ChannelsInput!) { channels(input: $input) {
            id name displayName service type externalLink isDisconnected isLocked isQueuePaused } }`, { input: { organizationId: id } }, fetcher);
        for (const channel of channels) {
            if (!SERVICES.includes(channel.service)) continue;
            found.push({ id: channel.id, platform: channel.service, group: id, name: channel.displayName || channel.name, type: channel.type, url: /^https:\/\//.test(channel.externalLink || '') ? channel.externalLink : null, problem: trouble(channel) });
        }
    }
    // Asks for an upload without a file: only a key that may not upload media is refused with 403.
    const probe = await fetcher(UPLOADS, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Tus-Resumable': '1.0.0' }, signal: AbortSignal.timeout(10000) }).catch(() => null);
    if (probe?.status === 403) throw problem(`This key can’t upload photos. ${NEEDS}`, { status: 400 });
    const rank = ({ platform, type, problem: wrong }) => (wrong ? 10 : 0) + ((KINDS[platform].indexOf(type) + 1) || 5);
    return found.sort((a, b) => rank(a) - rank(b));
}

async function upload(key, group, { url, name }, fetcher) {
    const photo = await fetcher(url, { signal: AbortSignal.timeout(15000) }).catch(() => null);
    if (!photo?.ok) throw problem('A photo couldn’t be loaded from the media library. Nothing was posted. Try again.', { status: 503 });
    const bytes = await photo.arrayBuffer();
    const encoded = value => Buffer.from(value).toString('base64');
    const response = await fetcher(UPLOADS, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Tus-Resumable': '1.0.0', 'Content-Type': 'application/offset+octet-stream', 'Upload-Length': String(bytes.byteLength), 'Upload-Metadata': `filename ${encoded(`${name}.jpg`)},organizationId ${encoded(group)}` },
        body: bytes,
        signal: AbortSignal.timeout(15000),
    }).catch(() => null);
    if (response?.status === 403) throw problem(`Buffer’s key can’t upload photos. ${NEEDS}`);
    const asset = response?.ok ? await response.json().catch(() => null) : null;
    if (!asset?.id) throw problem('Buffer couldn’t take one of the photos. Nothing was posted. Try again shortly.', { status: 503 });
    return asset.id;
}

const METADATA = { instagram: { instagram: { type: 'post', shouldShareToFeed: true } }, facebook: { facebook: { type: 'post' } } };
const STATES = { scheduled: 'scheduled', sending: 'sending', sent: 'sent', error: 'failed', draft: 'draft', needs_approval: 'draft' };
const FIELDS = 'id status dueAt sentAt externalLink error { message }';
const shown = post => ({ externalId: post.id, state: STATES[post.status] || 'sending', dueAt: post.dueAt || null, sentAt: post.sentAt || null, link: /^https:\/\//.test(post.externalLink || '') ? post.externalLink : null, error: post.error?.message?.slice(0, 300) || null });

/** Sends one post now, or at `dueAt`. A `draft` waits in Buffer and never goes out by itself. */
export async function bufferSend(key, { account, text, photos, dueAt, draft }, fetcher = fetch) {
    const ids = await Promise.all(photos.map(photo => upload(key, account.group, photo, fetcher)));
    const { createPost } = await ask(key, `mutation Create($input: CreatePostInput!) { createPost(input: $input) {
        __typename ... on PostActionSuccess { post { ${FIELDS} } } ... on MutationError { message } } }`, { input: {
        channelId: account.id, text, schedulingType: 'automatic',
        mode: dueAt ? 'customScheduled' : draft ? 'addToQueue' : 'shareNow',
        ...(dueAt ? { dueAt } : {}),
        ...(draft ? { saveToDraft: true } : {}),
        assets: ids.map(id => ({ image: { id } })),
        ...(METADATA[account.platform] ? { metadata: METADATA[account.platform] } : {}),
    } }, fetcher);
    if (createPost.post) return shown(createPost.post);
    if (createPost.__typename === 'UnexpectedError') throw problem('Buffer had a problem and didn’t say whether this was posted.', { uncertain: true });
    throw problem(`Buffer said: ${String(createPost.message || 'this post can’t be sent.').slice(0, 300)}`);
}

/** Where a post is now, or null when it was deleted in Buffer. */
export async function bufferStatus(key, id, fetcher = fetch) {
    try {
        return shown((await ask(key, `query Post($input: PostInput!) { post(input: $input) { ${FIELDS} } }`, { input: { id } }, fetcher)).post);
    } catch (error) {
        if (error.missing) return null;
        throw error;
    }
}

export async function bufferCancel(key, id, fetcher = fetch) {
    const { deletePost } = await ask(key, 'mutation Delete($input: DeletePostInput!) { deletePost(input: $input) { __typename ... on MutationError { message } } }', { input: { id } }, fetcher);
    if (deletePost.__typename !== 'DeletePostSuccess') throw problem('Buffer couldn’t cancel this post. Check it in Buffer.');
}
