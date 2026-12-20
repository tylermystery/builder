// Modern function wrapper so this handler can reach Netlify Database.
// The original handler lives in ./utils/update-user-prefs-handler.js.
export default async function handler(request: Request): Promise<Response> {
  const { runLegacyHandler } = require('./utils/legacy-handler.js');
  const { handler: legacyHandler } = require('./utils/update-user-prefs-handler.js');
  return runLegacyHandler(legacyHandler, request);
}
