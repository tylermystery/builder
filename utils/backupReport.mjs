// What the store dashboard says about the last catalog backup.

/** Backups run every 6 hours, so by now at least two were missed. */
export const LATE_HOURS = 13;

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

export function backupReport(backup, now = Date.now()) {
    if (!backup?.timestamp) return { text: 'The catalog has not been backed up yet.', warning: true };
    const minutes = Math.max(0, Math.round((now - backup.timestamp) / 60000));
    const hours = Math.round(minutes / 60);
    const age = minutes < 1 ? 'just now' : minutes < 60 ? `${plural(minutes, 'minute')} ago` : hours < 48 ? `${plural(hours, 'hour')} ago` : `${plural(Math.round(hours / 24), 'day')} ago`;
    const warning = minutes >= LATE_HOURS * 60;
    return { text: `Last backed up ${age}: ${plural(backup.itemCount, 'item')} and ${plural(backup.storeCount, 'store')}.${warning ? ' Automatic backups are late.' : ''}`, warning };
}
