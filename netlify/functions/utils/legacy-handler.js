// Runs a classic `exports.handler(event)` function inside a modern
// `(request: Request) => Response` function. Modern functions are the ones the
// platform connects to Netlify Database, so handlers that use the database are
// wrapped this way while keeping their original code untouched.
async function runLegacyHandler(handler, request) {
    const url = new URL(request.url);
    const text = ['GET', 'HEAD'].includes(request.method) ? '' : await request.text();
    const headers = {};
    request.headers.forEach((value, key) => { headers[key] = value; });
    const query = {};
    url.searchParams.forEach((value, key) => { query[key] = value; });
    const event = {
        httpMethod: request.method,
        path: url.pathname,
        rawUrl: request.url,
        rawQuery: url.search.slice(1),
        headers,
        queryStringParameters: query,
        body: text || null,
        isBase64Encoded: false
    };
    const result = (await handler(event, {})) || {};
    const responseHeaders = new Headers();
    for (const [key, value] of Object.entries(result.headers || {})) {
        if (value !== undefined && value !== null) responseHeaders.set(key, String(value));
    }
    for (const [key, values] of Object.entries(result.multiValueHeaders || {})) {
        for (const value of [].concat(values)) responseHeaders.append(key, String(value));
    }
    const status = result.statusCode || 200;
    const body = [204, 304].includes(status) ? null
        : result.isBase64Encoded ? Buffer.from(result.body || '', 'base64') : (result.body ?? '');
    return new Response(body, { status, headers: responseHeaders });
}

module.exports = { runLegacyHandler };
