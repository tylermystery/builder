// A chat message is announced once, right after it is posted. Without this, anyone who knows an old
// message's id could have it emailed and texted to everyone again.
const ANNOUNCE_WITHIN_MS = 10 * 60 * 1000;
const isNewMessage = (message, now = Date.now()) => now - Date.parse(message?.createdTime) < ANNOUNCE_WITHIN_MS;

module.exports = { isNewMessage };
