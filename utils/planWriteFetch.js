// Every Airtable request the app makes passes through here. Callers keep describing
// it as an Airtable URL, but nothing is sent to Airtable from the browser: the site's
// own endpoints hold the key and decide what each person may read or change.
import { earlyOr } from './earlyData.js';

const airtableRoot = 'https://api.airtable.com/v0/';
const planTables = new Set(['Sessions', 'Tasks', 'Messages', 'Collaborator_Permissions']);
const MAX_QUERY = 4000; // longer filters are sent in the request body instead of the URL

function identityHeaders() {
    const token = localStorage.getItem('jwt');
    const guest = localStorage.getItem('chatUserId');
    return {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(guest ? { 'X-Plan-Guest': guest } : {})
    };
}

function airtableDataFetch(target, method, options) {
    const path = `/api/airtable-data/${target.pathname.split('/').slice(3).join('/')}`;
    const query = target.searchParams.toString();
    const send = (url, init) => globalThis.fetch(url, { signal: options.signal, ...init });
    if (method !== 'GET') return send(path, { method, body: options.body, headers: { 'Content-Type': 'application/json', ...identityHeaders() } });
    if (query.length <= MAX_QUERY) {
        const address = query ? `${path}?${query}` : path;
        return earlyOr(address, () => send(address, { headers: identityHeaders() }));
    }
    return send(path, { method: 'POST', body: query, headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...identityHeaders() } });
}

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
    if (typeof url !== 'string' || !url.startsWith(airtableRoot)) return globalThis.fetch(url, options);
    const target = new URL(url);
    const [, , , table, record] = target.pathname.split('/');
    if (method === 'GET' || !planTables.has(table)) return airtableDataFetch(target, method, options);
    return globalThis.fetch('/api/plan-write', {
        method,
        signal: options.signal,
        headers: {
            'Content-Type': 'application/json',
            ...identityHeaders()
        },
        body: JSON.stringify({ table, record, operationId: operationId || crypto.randomUUID(),
            ids: record ? undefined : target.searchParams.getAll('records[]'),
            data: options.body ? JSON.parse(options.body) : undefined })
    }).then(response => {
        if (response.ok) globalThis.dispatchEvent?.(new CustomEvent('plan-history-changed'));
        return response;
    });
}
