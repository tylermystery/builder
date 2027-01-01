// GET /api/get-items-for-profiling: the items a publisher can run the AI profiler on.
import legacy from './utils/legacy-handler.js';
import items from './utils/profiling-items-handler.js';
import { requirePublisher } from './utils/publisher-scope.mjs';

export const createProfilingItemsHandler = ({ authorize = requirePublisher, handler = items.handler } = {}) => async request => {
    const { refused, canChange } = await authorize(request);
    return refused || legacy.runLegacyHandler(event => handler(event, { canChange }), request);
};

export default createProfilingItemsHandler();
