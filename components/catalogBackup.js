// "Catalog backup" on the store dashboard: when the copy shown while Airtable is down was last saved.
import { backupReport } from '../utils/backupReport.mjs';

const endpoint = '/api/catalog-backup';

export function mountCatalogBackup(container, { storeId } = {}) {
    const status = Object.assign(document.createElement('p'), { className: 'status-msg', textContent: 'Checking the last backup…' });
    status.setAttribute('role', 'status');
    const button = Object.assign(document.createElement('button'), { type: 'button', className: 'btn-secondary', textContent: 'Back up now' });
    button.style.marginTop = '12px';
    container.replaceChildren(status, button);
    const say = (text, warning = false) => { status.textContent = text; status.classList.toggle('error', warning); };

    async function request(options) {
        const response = await fetch(options ? endpoint : `${endpoint}?summary=1`, options).catch(() => null);
        const data = await response?.json().catch(() => null);
        if (!response?.ok || !data) throw new Error(data?.error || 'The backup is unavailable right now. Try again shortly.');
        return backupReport(data.backup);
    }

    async function run(options) {
        button.disabled = true;
        try {
            const { text, warning } = await request(options);
            say(text, warning);
        } catch (error) { say(error.message, true); }
        button.disabled = false;
    }

    button.addEventListener('click', () => {
        say('Backing up…');
        void run({
            method: 'POST', body: JSON.stringify({ storeId }),
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('jwt') || ''}` }
        });
    });
    return run();
}
