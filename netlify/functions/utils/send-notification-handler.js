// Texts a new chat message to the people on the plan who chose texts (chat-texts.mjs).
const { loadPlanGuests } = require('./plan-guests-loader');

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'Method Not Allowed' };
  try {
    const { recordId, reply } = JSON.parse(event.body);
    if (!/^rec\w+$/.test(recordId)) return { statusCode: 400, body: JSON.stringify({ error: 'Message Record ID is required.' }) };
    const { textChatMessage } = await import('./chat-texts.mjs');
    const sent = await textChatMessage({ recordId, reply, guests: await loadPlanGuests(event) });
    return { statusCode: 200, body: JSON.stringify({ message: `Sent ${sent} notifications.` }) };
  } catch (error) {
    console.error('[ERROR] send-notification function failed:', error);
    return { statusCode: 500, body: JSON.stringify({ error: error.message }) };
  }
};
