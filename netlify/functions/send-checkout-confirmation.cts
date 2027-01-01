// Modern function wrapper so this handler can reach Netlify Database.
// The original handler lives in ./utils/send-checkout-confirmation-handler.js.
export default async function handler(request: Request): Promise<Response> {
  const { runLegacyHandler } = require('./utils/legacy-handler.js');
  const { handler: legacyHandler } = require('./utils/send-checkout-confirmation-handler.js');
  return runLegacyHandler(legacyHandler, request);
}

// It emails whoever is checking out, signed in or not, so it has a limit per visitor.
export const config = {
  path: '/api/send-checkout-confirmation',
  rateLimit: { windowLimit: 10, windowSize: 180, aggregateBy: ['ip', 'domain'] },
};
