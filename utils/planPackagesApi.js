async function send(url, { method = 'GET', body, signal } = {}) {
    const headers = {};
    const token = localStorage.getItem('jwt');
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body) headers['Content-Type'] = 'application/json';
    const response = await fetch(url, { method, headers, body: body && JSON.stringify(body), signal });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || typeof data !== 'object' || Array.isArray(data)) {
        throw new Error(typeof data?.error === 'string' ? data.error : 'Could not reach packages. Try again.');
    }
    return data;
}

export const requestPlanPackages = (params, options) => send(`/api/plan-packages?${params}`, options);
export const requestPackagePublication = (planId, options) => send(`/api/package-publications?${new URLSearchParams({ planId })}`, options);
