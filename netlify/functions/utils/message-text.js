// What a chat message says, without what the app keeps inside it: the item or task it is about, and
// its attachments. For emails. No packages here: modern functions import this file too.
function messageText(content) {
  let attachments = 0;
  const text = String(content || '')
    .replace(/^\[PLAN_COMMENT:[^\]]*\]\s*/, '')
    .replace(/^\[(?:CHAT_TASK|TASK):[^\]]+\]\s*/, '')
    .replace(/^\[IDEA\]\s*/, '')
    .replace(/\[ATTACHMENTS:(\[.*\])\]\s*$/s, (all, list) => {
      try { attachments = JSON.parse(list).length || 0; } catch { return all; }
      return '';
    })
    .trim();
  const note = attachments ? `📎 ${attachments} attachment${attachments === 1 ? '' : 's'}` : '';
  return [text, note].filter(Boolean).join('\n');
}

module.exports = { messageText };
