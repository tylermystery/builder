/*
 * Version: 1.1.0
 * Last Modified: 2026-12-22
 *
 * Changelog:
 *
 * v1.1.0 - 2026-12-22
 * - Support both GET (query params) and POST requests for edge CDN caching
 * - Add in-memory cache and Netlify CDN cache headers (durable, 24h) to avoid hitting Cloudinary API rate limits
 * - Serve stale cached data when Cloudinary rate limit is reached
 *
 * v1.0.1 - 2025-08-25
 * - Use native fetch (Node.js 18+) instead of node-fetch dependency
 *
 * v1.0.0 - 2025-08-25
 * - Initial version created to act as a secure proxy for the Cloudinary API.
 */

// In-memory cache for function instance
const memoryCache = new Map();
const CACHE_TTL_MS = 1000 * 60 * 60 * 24; // 24 hours

const cacheHeaders = {
    'Content-Type': 'application/json',
    'Netlify-CDN-Cache-Control': 'public, durable, max-age=86400, stale-while-revalidate=604800',
    'Netlify-Vary': 'query=expression|tag|all',
    'Cache-Control': 'public, max-age=3600, stale-while-revalidate=86400'
};

exports.handler = async function (event, context) {
    // Get Cloudinary credentials from secure environment variables
    const { CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET, CLOUDINARY_CLOUD_NAME } = process.env;

    let expression = event.queryStringParameters?.expression;
    let tag = event.queryStringParameters?.tag;
    // Items whose photos were arranged show every one of them (utils/itemPhotos.mjs).
    const maxResults = event.queryStringParameters?.all === '1' ? 100 : 10;

    // Backward compatibility: parse POST body if query params not provided
    if (!expression && !tag && event.body) {
        try {
            const body = typeof event.body === 'string' ? JSON.parse(event.body) : event.body;
            expression = body.expression;
            tag = body.tag;
        } catch (e) {
            console.warn('[Cloudinary Function] Error parsing request body:', e.message);
        }
    }

    if (!expression && !tag) {
        return {
            statusCode: 400,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ error: 'Missing expression or tag parameter' })
        };
    }

    const cacheKey = expression ? `expr:${maxResults}:${expression}` : `tag:${tag}`;

    // Check in-memory cache
    if (memoryCache.has(cacheKey)) {
        const cached = memoryCache.get(cacheKey);
        if (Date.now() - cached.timestamp < CACHE_TTL_MS) {
            console.log('[Cloudinary Function] In-memory cache hit for:', cacheKey);
            return {
                statusCode: 200,
                headers: cacheHeaders,
                body: JSON.stringify(cached.data)
            };
        }
    }

    let apiURL;
    let options;
    const auth = 'Basic ' + Buffer.from(CLOUDINARY_API_KEY + ':' + CLOUDINARY_API_SECRET).toString('base64');

    if (expression) {
        apiURL = `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/resources/search`;
        options = {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': auth },
            body: JSON.stringify({ expression: expression, max_results: maxResults })
        };
    } else {
        apiURL = `https://api.cloudinary.com/v1_1/${CLOUDINARY_CLOUD_NAME}/resources/image/tags/${encodeURIComponent(tag)}`;
        options = {
            method: 'GET',
            headers: { 'Authorization': auth }
        };
    }

    try {
        const response = await fetch(apiURL, options);
        console.log('[Cloudinary Function] Cloudinary API status:', response.status);

        if (!response.ok) {
            const errorText = await response.text();
            console.warn('[Cloudinary Function] Cloudinary error response:', response.status, errorText);

            // If rate-limited or failed, check if we have any stale cached data to return
            if (memoryCache.has(cacheKey)) {
                console.warn('[Cloudinary Function] Serving stale cached data due to API error for:', cacheKey);
                return {
                    statusCode: 200,
                    headers: cacheHeaders,
                    body: JSON.stringify(memoryCache.get(cacheKey).data)
                };
            }

            return {
                statusCode: response.status,
                headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' },
                body: JSON.stringify({ error: 'Failed to fetch from Cloudinary', details: errorText })
            };
        }

        const data = await response.json();

        // Cache successful response in memory
        memoryCache.set(cacheKey, {
            data,
            timestamp: Date.now()
        });

        // Limit memory cache size
        if (memoryCache.size > 1000) {
            const firstKey = memoryCache.keys().next().value;
            memoryCache.delete(firstKey);
        }

        return {
            statusCode: 200,
            headers: cacheHeaders,
            body: JSON.stringify(data),
        };
    } catch (error) {
        console.error('[Cloudinary Function] Unexpected error:', error.message);

        if (memoryCache.has(cacheKey)) {
            return {
                statusCode: 200,
                headers: cacheHeaders,
                body: JSON.stringify(memoryCache.get(cacheKey).data)
            };
        }

        return {
            statusCode: 500,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ error: error.message }),
        };
    }
};
