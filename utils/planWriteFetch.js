const planTables = new Set(['Sessions', 'Tasks', 'Messages', 'Collaborator_Permissions']);

export async function planWriteError(response) {
    const { status } = response;
    if (status >= 500) return Object.assign(new Error(`The saving service is temporarily unavailable (HTTP ${status})`), { status });
    const body = await response.json().catch(() => null);
    const detail = typeof body?.error === 'string' ? body.error : body?.error?.message;
    const message = typeof detail === 'string' && detail.trim() ? detail.trim() : `The save was not accepted (HTTP ${status})`;
    return Object.assign(new Error(message), { status });
}

export function planWriteFetch(url, options = {}, operationId) {
    const method = (options.method || 'GET').toUpperCase();
    if (typeof url !== 'string' || !['POST', 'PATCH', 'DELETE'].includes(method) || !url.startsWith('https://api.airtable.com/v0/')) {
        return globalThis.fetch(url, options);
    }
    const target = new URL(url);
    const [, , , table, record] = target.pathname.split('/');
    if (!planTables.has(table)) return globalThis.fetch(url, options);
    const token = localStorage.getItem('jwt');
    const guest = localStorage.getItem('chatUserId');
    return globalThis.fetch('/api/plan-write', {
        method,
        signal: options.signal,
        headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(guest ? { 'X-Plan-Guest': guest } : {})
        },
        body: JSON.stringify({ table, record, operationId: operationId || crypto.randomUUID(),
            ids: record ? undefined : target.searchParams.getAll('records[]'),
            data: options.body ? JSON.parse(options.body) : undefined })
    }).then(response => {
        if (response.ok) globalThis.dispatchEvent?.(new CustomEvent('plan-history-changed'));
        return response;
    });
}
