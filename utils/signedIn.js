// The sign-in the browser holds, for requests that need an account.
export function authHeader() {
    const token = localStorage.getItem('jwt');
    return token ? { Authorization: `Bearer ${token}` } : {};
}
