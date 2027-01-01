// POST /api/process-image-ai { publicId }: tags a photo with AI and adds it to the gallery. Publishers only.
import legacy from './utils/legacy-handler.js';
import tagger from './utils/process-image-ai-handler.js';
import { requirePublisher } from './utils/publisher-scope.mjs';

export const createProcessImageHandler = ({ authorize = requirePublisher, handler = tagger.handler } = {}) => async request => {
    const { refused } = await authorize(request);
    return refused || legacy.runLegacyHandler(handler, request);
};

export default createProcessImageHandler();
