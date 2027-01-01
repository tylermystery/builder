// POST /api/profile-item { recordId }: scores a catalog item with AI. Publishers of the item only.
import legacy from './utils/legacy-handler.js';
import profile from './utils/profile-item-handler.js';
import { requirePublisher } from './utils/publisher-scope.mjs';

export const createProfileItemHandler = ({ authorize = requirePublisher, handler = profile.handler } = {}) => async request => {
    const { refused, canChange } = await authorize(request);
    return refused || legacy.runLegacyHandler(event => handler(event, { canChange }), request);
};

export default createProfileItemHandler();
