export async function requestPlanPackages(params, { method = 'GET', body, signal } = {}) {
    const headers = {};
    const token = localStorage.getItem('jwt');
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body) headers['Content-Type'] = 'application/json';
    const response = await fetch(`/api/plan-packages?${params}`, { method, headers, body: body && JSON.stringify(body), signal });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || typeof data !== 'object' || Array.isArray(data)) {
        throw new Error(typeof data?.error === 'string' ? data.error : 'Could not reach linked packages. Try again.');
    }
    return data;
}
