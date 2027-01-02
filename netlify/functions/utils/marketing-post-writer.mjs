// Drafts a post for each network from what an activity's page already says and a quote that is
// already public. Nothing private is sent: the writer never sees who a client is, and the quote's
// place is marked so its words can't be changed.
import Anthropic from '@anthropic-ai/sdk';
import ai from './ai-provider.js';
import { PLATFORMS, checkPost, composePost, trackedLink } from '../../../utils/marketingPosts.mjs';

const MODEL = 'claude-opus-5-6';
const TIME = 45000; // the whole job has to fit inside one request
const post = { type: 'object', additionalProperties: false, required: ['text', 'hashtags'], properties: { text: { type: 'string' }, hashtags: { type: 'array', items: { type: 'string' } } } };
const SCHEMA = { type: 'object', additionalProperties: false, required: PLATFORMS.map(({ id }) => id), properties: Object.fromEntries(PLATFORMS.map(({ id }) => [id, post])) };

/** Claude writes these; the app's usual text helper steps in when it can't. Returns null when neither answers. */
async function generatePosts(prompt, left) {
    if (left > 15000) try {
        const response = await new Anthropic({ maxRetries: 0, timeout: left - 12000 }).messages.create({
            model: MODEL, max_tokens: 8000,
            output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
            messages: [{ role: 'user', content: prompt }],
        });
        if (response.stop_reason === 'end_turn') return JSON.parse(response.content.filter(block => block.type === 'text').map(block => block.text).join(''));
        console.warn('[marketing-posts] Claude stopped early:', response.stop_reason);
    } catch (error) {
        console.warn('[marketing-posts] Claude could not write this one.', { name: error?.name, status: error?.status });
    }
    const result = await ai.generateText(prompt, { temperature: 0.8, maxTokens: 2000, maxRetries: 0, caller: 'marketing-posts', publicContent: true });
    try { return result.ok ? ai.parseJsonResponse(result.text) : null; } catch { return null; }
}

const VOICE = {
    linkedin: '60 to 110 words in short paragraphs. The reader is planning an offsite or team event for work. Open with the most surprising concrete thing about the activity, not with how hard planning is. Say what the group does, then who it suits.',
    instagram: '35 to 70 words. Playful and visual. The first line has to work on its own, because the rest is hidden until someone taps.',
    facebook: '40 to 80 words. Warm and chatty, like a neighbour telling people about something fun to do with a group.',
};

export function draftPrompt({ storeName, audience, itemName, facts, note, quote, earlier = [], problems = [] }) {
    return `You write social media posts for ${storeName}. Readers are ${audience}.
Write one post for each network about the activity below. A person checks every post before it is used.

ACTIVITY: ${itemName}
FACTS (the only things you know about it):
${facts}
${note ? `\nTHE OWNER ALSO WANTS TO SAY: ${note}\n` : ''}${quote ? `\nA CLIENT SAID: "${quote.text}"\nPut {{QUOTE}} on its own line where this should appear in each post, exactly once. Never write the client's words yourself, and don't repeat or explain them.\n` : ''}
NETWORKS
${PLATFORMS.map(({ id, name }) => `- ${id} (${name}): ${VOICE[id]}`).join('\n')}

RULES
- Use only the facts above. Don't add numbers, prices, places, supplies, awards, dates or guarantees.
- Don't describe an event that took place, and don't say what clients or teams think. ${quote ? 'The quote does that.' : ''}
- Don't use quotation marks.
- Say what people actually do, in concrete words from the facts. Write the way a friendly event host talks: vary sentence length, use contractions, let it be a little funny when the facts are.
- Avoid advertising language: unleash, elevate, unforgettable, ultimate, game-changer, look no further, take it to the next level, more than just. No "It's not X, it's Y". No opening questions like "Looking for" or "Planning a team event?". Use commas or full stops where you would use a dash.
- Each post starts differently and stands on its own. At most one emoji in each, and none on linkedin.
- Speak as "we". Don't write links, addresses, phone numbers or hashtags in the text. A link line is added afterwards, so don't mention one.
- Hashtags go in their own list without the # sign: 3 for linkedin, 6 for instagram, 2 for facebook. Use general topics, never the name of a client, charity, hospital or brand.
${earlier.length ? `\nWe have opened posts about this activity with these lines. Find a different angle:\n${earlier.map(line => `- ${line}`).join('\n')}\n` : ''}${problems.length ? `\nYour last attempt had these problems. Fix them:\n${problems.map(line => `- ${line}`).join('\n')}\n` : ''}
Answer with JSON only:
{"linkedin":{"text":"","hashtags":[]},"instagram":{"text":"","hashtags":[]},"facebook":{"text":"","hashtags":[]}}`;
}

const readable = answer => PLATFORMS.every(({ id }) => typeof answer?.[id]?.text === 'string' && answer[id].text.trim());

/** Each network's text. Tries twice when the first attempt says something the facts don't. */
export async function writePosts(details, generate = generatePosts) {
    const until = Date.now() + TIME;
    const { quote, facts, note, link, campaign } = details;
    let best = null;
    let problems = [];
    for (let turn = 0; turn < 2; turn += 1) {
        if (turn && best && until - Date.now() < 25000) break;
        const answer = await generate(draftPrompt({ ...details, problems }), until - Date.now());
        if (!readable(answer)) continue;
        const texts = {};
        const found = [];
        for (const { id } of PLATFORMS) {
            const hashtags = Array.isArray(answer[id].hashtags) ? answer[id].hashtags : [];
            texts[id] = composePost({ text: answer[id].text, hashtags }, { platformId: id, quote, link: trackedLink(link, campaign, id) });
            found.push(...checkPost(texts[id], { platformId: id, quote, facts: `${facts} ${note}` }).map(({ message }) => `${id}: ${message}`));
        }
        if (!best || found.length < best.found.length) best = { texts, found };
        if (!found.length) break;
        problems = found;
    }
    if (!best) throw Object.assign(new Error('The writing assistant is busy. Try again in a minute.'), { status: 503 });
    return best.texts;
}
