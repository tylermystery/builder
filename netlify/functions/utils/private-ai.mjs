// Structured answers from AI about private text, such as client emails. Google's Gemini comes
// first and OpenAI is the backup. On Google's free tier it may use what it is sent to improve its
// products, so nothing private goes to Gemini until its key is known to be on a paid plan.
import OpenAI from 'openai';

const MODEL = 'gemini-3.1-flash-lite';
const PAID_ONLY_MODEL = 'gemini-3.1-pro-preview'; // has no free allowance, so a free key is always refused
const BACKUP_MODEL = 'gpt-5.4-mini';
const RETRY_AFTER = [2000, 8000, 20000];
const CHECK_AGAIN = { paid: 10 * 60 * 1000, free: 60 * 1000 };

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function gemini(model, body) {
    const base = (process.env.GOOGLE_GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com').replace(/\/$/, '');
    const response = await fetch(`${base}/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY || '' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(90000),
    });
    if (response.ok) return response.json();
    const text = await response.text();
    let { status } = response;
    let code = null;
    if (status === 429 && /free.?tier/i.test(text)) code = 'free_tier';
    else if (status === 429 && /credit|prepay/i.test(text)) code = 'out_of_credit';
    else if (status === 400 && /api.?key/i.test(text)) status = 401; // Google reports a wrong key as a bad request
    // Never Google's own message, which could repeat part of an email.
    throw Object.assign(new Error(`Gemini request failed with status ${status}`), { status, code });
}

let plan = null;

/** Rejects when the key is on Google's free tier. Sends nothing private to find out. */
export function requirePaidPlan() {
    if (plan && Date.now() < plan.until) return plan.check;
    const current = { until: Date.now() + CHECK_AGAIN.paid };
    current.check = gemini(PAID_ONLY_MODEL, { contents: [{ role: 'user', parts: [{ text: 'Hi' }] }], generationConfig: { maxOutputTokens: 1 } }).then(() => {}, error => {
        if (error.code === 'free_tier') current.until = Date.now() + CHECK_AGAIN.free;
        else current.until = 0;
        // Being busy or a retired model says nothing about the plan; only a clear yes lets private text through.
        throw error.code ? error : Object.assign(new Error('Could not confirm the Gemini plan'), { status: error.status === 404 ? 503 : error.status, code: 'plan_unknown' });
    });
    plan = current;
    return current.check;
}

async function askGemini({ instructions, input, schema }) {
    for (let attempt = 0; ; attempt++) {
        try {
            await requirePaidPlan();
            const result = await gemini(MODEL, {
                systemInstruction: { parts: [{ text: instructions }] },
                contents: [{ role: 'user', parts: [{ text: JSON.stringify(input) }] }],
                generationConfig: { responseMimeType: 'application/json', responseJsonSchema: schema },
            });
            // Refused or cut-off answers don't parse, which callers treat as "could not read this one".
            return JSON.parse((result.candidates?.[0]?.content?.parts || []).filter(part => !part.thought).map(part => part.text || '').join(''));
        } catch (error) {
            const passing = !(error instanceof SyntaxError) && !['free_tier', 'out_of_credit'].includes(error.code) && (!error.status || error.status === 429 || error.status >= 500);
            if (!passing || attempt >= RETRY_AFTER.length) throw error;
            await pause(RETRY_AFTER[attempt]);
        }
    }
}

async function askOpenAI({ name, instructions, input, schema }) {
    const response = await new OpenAI({ timeout: 90000, maxRetries: 2 }).responses.create({
        model: BACKUP_MODEL, store: false, instructions, input: JSON.stringify(input),
        text: { format: { type: 'json_schema', name, strict: true, schema } },
    });
    return JSON.parse(response.output_text);
}

/** @param {{ name: string, instructions: string, input: unknown, schema: object }} request */
export async function askPrivately(request) {
    try {
        return await askGemini(request);
    } catch (error) {
        // The request itself is the problem, so another service would not help.
        if (error instanceof SyntaxError || error.status === 400 || !process.env.OPENAI_API_KEY) throw error;
        try {
            return await askOpenAI(request);
        } catch (backup) {
            console.warn('[private-ai] The backup could not answer either.', { status: backup.status || null, code: backup.code || null });
            throw error;
        }
    }
}
