// POST /api/ai/<tool>: the AI text tools. Anyone planning can use them, signed in or not, so they
// share one usage limit per visitor. Each request needs the person's yes to AI help. Each tool's prompt is in utils/ai-tools/.
import categorize from './utils/ai-tools/categorize-item.js';
import conceptSolutions from './utils/ai-tools/generate-concept-solutions.js';
import digDetails from './utils/ai-tools/dig-solution-details.js';
import estimateMerge from './utils/ai-tools/estimate-merge.js';
import planFocus from './utils/ai-tools/generate-plan-focus.js';
import processWeblink from './utils/ai-tools/process-weblink.js';
import refineItem from './utils/ai-tools/refine-item.js';
import topOptions from './utils/ai-tools/generate-top-options.js';
import { refuseWithoutAiPermission } from './utils/privacy-choices.mjs';
import legacy from './utils/legacy-handler.js';

const MOST_CHARACTERS = 60000;
const TOOLS = new Map(Object.entries({
    'categorize-item': categorize,
    'generate-concept-solutions': conceptSolutions,
    'dig-solution-details': digDetails,
    'estimate-merge': estimateMerge,
    'generate-plan-focus': planFocus,
    'process-weblink': processWeblink,
    'refine-item': refineItem,
    'generate-top-options': topOptions
}));

export function createAiToolsHandler({ tools = TOOLS, run = legacy.runLegacyHandler, refuse = refuseWithoutAiPermission } = {}) {
    return async request => {
        const tool = tools.get(new URL(request.url).pathname.split('/').filter(Boolean).at(-1));
        if (!tool) return Response.json({ error: 'Unknown AI tool.' }, { status: 404 });
        if (request.method !== 'POST') return Response.json({ error: 'Method not allowed.' }, { status: 405 });
        const refusal = await refuse(request);
        if (refusal) return refusal;
        if ((await request.clone().text()).length > MOST_CHARACTERS) return Response.json({ error: 'That is too much text for one request.' }, { status: 413 });
        return run(tool.handler, request);
    };
}

export default createAiToolsHandler();
export const config = { path: '/api/ai/:tool', rateLimit: { windowLimit: 60, windowSize: 180, aggregateBy: ['ip', 'domain'] } };
