/** Asks /api/challenge-ideas, as whoever is signed in. An error's message can be shown as it is. */
export async function challengeRequest(query, body, signal) {
    let token = null;
    try { token = localStorage.getItem('jwt'); } catch { /* storage blocked */ }
    const response = await fetch(`/api/challenge-ideas${query}`, {
        method: body ? 'POST' : 'GET',
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body && JSON.stringify(body),
        signal
    }).catch(() => null);
    const data = await response?.json().catch(() => null);
    if (!response?.ok || !data) throw Object.assign(new Error(data?.error || 'Could not connect. Check your connection and try again.'), { status: response?.status });
    return data;
}
