import { test } from 'node:test';
import assert from 'node:assert/strict';
import { problem } from '../netlify/functions/utils/email-insights-scan.mjs';

const schema = { type: 'object', properties: { answer: { type: 'string' } } };
const FREE = { error: { message: 'Quota exceeded for metric: generate_content_free_tier_requests, limit: 0' } };
const answer = text => [200, { candidates: [{ content: { parts: [{ text: 'thinking', thought: true }, { text }] } }] }];
let copy = 0;

/** Ask with a fresh copy of the module, and stand-ins for Google and OpenAI. */
async function ask(context, { check = answer('H'), reply = answer('{"answer":"gemini"}'), backup = [429, { error: { code: 'insufficient_quota', message: 'no credit' } }] }) {
    context.mock.method(console, 'warn', () => {});
    context.mock.timers.enable({ apis: ['setTimeout'] });
    const before = { GEMINI_API_KEY: process.env.GEMINI_API_KEY, OPENAI_API_KEY: process.env.OPENAI_API_KEY };
    Object.assign(process.env, { GEMINI_API_KEY: 'g', OPENAI_API_KEY: 'o' });
    context.after(() => { for (const [key, value] of Object.entries(before)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
    const sent = [];
    context.mock.method(globalThis, 'fetch', async (url, init) => {
        const to = String(url).includes('openai') ? 'openai' : String(url).includes('pro-preview') ? 'check' : 'gemini';
        sent.push([to, String(init.body)]);
        const [status, body] = { openai: backup, check, gemini: reply }[to];
        return Response.json(body, { status, headers: { 'x-should-retry': 'false' } });
    });
    const { askPrivately } = await import(`../netlify/functions/utils/private-ai.mjs?copy=${++copy}`);
    const request = askPrivately({ name: 'x', schema, instructions: 'Read it.', input: { email: 'SECRET' } });
    let settled = false;
    request.catch(() => {}).finally(() => { settled = true; });
    while (!settled) { context.mock.timers.tick(20000); await new Promise(resolve => setImmediate(resolve)); }
    const result = await request.catch(error => ({ error }));
    return { ...result, sent, asked: sent.map(([to]) => to) };
}

test('uses Gemini on a paid plan', async context => {
    const { answer: value, asked } = await ask(context, {});
    assert.deepEqual([value, asked], ['gemini', ['check', 'gemini']]);
});

test('never sends private text to Gemini on the free plan, and says to turn billing on', async context => {
    const { error, sent, asked } = await ask(context, { check: [429, FREE] });
    assert.deepEqual(asked, ['check', 'openai']);
    assert.doesNotMatch(sent[0][1], /SECRET/);
    assert.equal(error.code, 'free_tier');
    const { wait, message } = problem(Object.assign(error, { source: 'ai' }), 1);
    assert.equal(wait, 30);
    assert.match(message, /Billing is off/);
});

test('keeps private text back when the plan can’t be confirmed', async context => {
    for (const status of [404, 503]) await context.test(String(status), async inner => {
        const { asked, error } = await ask(inner, { check: [status, {}] });
        assert.ok(!asked.includes('gemini'));
        assert.ok(problem(Object.assign(error, { source: 'ai' }), 1).wait > 0);
    });
});

test('uses OpenAI when Gemini is unavailable and OpenAI has credit', async context => {
    const { answer: value } = await ask(context, { check: [429, FREE], backup: [200, { object: 'response', output: [{ type: 'message', content: [{ type: 'output_text', text: '{"answer":"openai"}' }] }] }] });
    assert.equal(value, 'openai');
});

test('a refused or cut-off answer is not sent anywhere else', async context => {
    const { error, asked } = await ask(context, { reply: [200, { candidates: [{ finishReason: 'SAFETY' }] }] });
    assert.ok(error instanceof SyntaxError);
    assert.deepEqual(asked, ['check', 'gemini']);
});

test('a wrong key is reported as such', async context => {
    const { error } = await ask(context, { reply: [400, { error: { message: 'API key not valid' } }] });
    assert.match(problem(Object.assign(error, { source: 'ai' }), 1).message, /didn’t accept/);
});
