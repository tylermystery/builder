const jwt = require('jsonwebtoken');

// The user id from the app's sign-in token, or null when it is missing or invalid.
function signedInUserId(event) {
    const [, token] = /^Bearer (.+)$/.exec(event.headers?.authorization || '') || [];
    try {
        return (token && jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] }).userId) || null;
    } catch {
        return null;
    }
}

module.exports = { signedInUserId };
