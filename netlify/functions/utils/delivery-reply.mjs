/** Runs one delivery request and answers in JSON. Errors with a `status` are for the person; others are only logged. */
export async function deliveryReply(name, work) {
    const json = (status, data) => Response.json(data, { status, headers: { 'Cache-Control': 'private, no-store' } });
    try {
        return json(200, await work());
    } catch (error) {
        const { status, unavailable, requote, changed, restart } = error || {};
        if (status) return json(status, { error: error.message, unavailable, requote, changed, restart });
        console.error(`[${name}]`, { name: error?.name, type: error?.type, code: typeof error?.code === 'string' ? error.code : null });
        return json(503, { error: 'Delivery is temporarily unavailable. Try again shortly.' });
    }
}
