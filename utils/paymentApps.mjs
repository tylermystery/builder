// A store's own ways to be paid ("App_Pay_JSON"), as every checkout shows them.

/**
 * Payment app configuration with icons and URL generators.
 *
 * Recognized keys in `App_Pay_JSON`: `zelle`, `venmo`, `cashapp`, `paypal`, `check`.
 * Any other key is rendered as a generic copy-to-clipboard "manual entry" via
 * `getPaymentAppConfig` below, so the JSON is open-ended.
 *
 * Value shape per key:
 *   - string — the handle / username / instructions text (most common)
 *   - object — `{ instructions: string, url?: string }` for entries that need
 *     both copyable text and a clickable link
 */
const PAYMENT_APPS = {
    zelle: {
        name: 'Zelle',
        icon: 'Z',
        cssClass: 'zelle',
        // Zelle doesn't have a universal deep link, show email/phone for manual entry
        getUrl: (handle, amount, itemName) => null,
        getDisplayHandle: (handle) => handle,
        getCopyText: (handle, amount, itemName) => {
            if (amount && amount > 0) {
                return `${handle} - Amount: $${amount.toFixed(2)}${itemName ? ` for ${itemName}` : ''}`;
            }
            return handle;
        }
    },
    check: {
        name: 'Check',
        icon: '✓',
        cssClass: 'check',
        // Checks are paid offline; no deep link, copy the instructions for the customer.
        getUrl: (handle, amount, itemName) => null,
        getDisplayHandle: (handle) => handle,
        getCopyText: (handle, amount, itemName) => {
            if (amount && amount > 0) {
                return `${handle} - Amount: $${amount.toFixed(2)}${itemName ? ` for ${itemName}` : ''}`;
            }
            return handle;
        }
    },
    venmo: {
        name: 'Venmo',
        icon: 'V',
        cssClass: 'venmo',
        // Venmo deep link format with optional amount and note
        getUrl: (handle, amount, itemName) => {
            const cleanHandle = handle.replace('@', '');
            let url = `https://venmo.com/${cleanHandle}`;
            if (amount && amount > 0) {
                url += `?txn=pay&amount=${amount.toFixed(2)}`;
                if (itemName) {
                    url += `&note=${encodeURIComponent(itemName)}`;
                }
            }
            return url;
        },
        getDisplayHandle: (handle) => handle.startsWith('@') ? handle : `@${handle}`
    },
    cashapp: {
        name: 'Cash App',
        icon: '$',
        cssClass: 'cashapp',
        // Cash App deep link format with optional amount
        getUrl: (handle, amount, itemName) => {
            const cleanHandle = handle.replace('$', '');
            let url = `https://cash.app/$${cleanHandle}`;
            if (amount && amount > 0) {
                url += `/${amount.toFixed(2)}`;
            }
            return url;
        },
        getDisplayHandle: (handle) => handle.startsWith('$') ? handle : `$${handle}`
    },
    paypal: {
        name: 'PayPal',
        icon: 'P',
        cssClass: 'paypal',
        // PayPal.Me deep link format with optional amount
        getUrl: (handle, amount, itemName) => {
            // Handle can be PayPal.Me username or full URL
            let url = handle.startsWith('http') ? handle : `https://paypal.me/${handle}`;
            if (amount && amount > 0) {
                // PayPal.Me format: paypal.me/username/amount
                url += `/${amount.toFixed(2)}`;
            }
            return url;
        },
        getDisplayHandle: (handle) => {
            // If it's a PayPal.Me URL, extract username
            if (handle.includes('paypal.me/')) {
                const username = handle.split('paypal.me/')[1]?.split('/')[0];
                return username ? `@${username}` : handle;
            }
            // If it's just a username
            return handle.includes('@') ? handle : `@${handle}`;
        }
    }
};

/**
 * Resolves a payment-method config for a given `App_Pay_JSON` key.
 * Returns the first-class entry from `PAYMENT_APPS` when one exists, otherwise
 * synthesizes a generic copy-to-clipboard config so unknown keys still render
 * as a usable manual-entry button instead of being silently skipped.
 *
 * @param {string} key - Raw key from `App_Pay_JSON` (case-insensitive)
 * @returns {object} Payment app config with name/icon/cssClass and getters
 */
export function getPaymentAppConfig(key) {
    const lowerKey = String(key || '').toLowerCase();
    if (PAYMENT_APPS[lowerKey]) return PAYMENT_APPS[lowerKey];

    const rawKey = String(key || '');
    const displayName = rawKey.charAt(0).toUpperCase() + rawKey.slice(1).toLowerCase();
    const iconChar = (displayName.charAt(0) || '?').toUpperCase();

    // Allow object values shaped like { instructions, url } for the manual-entry fallback.
    const extractText = (handle) => {
        if (handle && typeof handle === 'object') {
            return handle.instructions || handle.url || '';
        }
        return String(handle || '');
    };
    const extractUrl = (handle) => {
        if (handle && typeof handle === 'object' && handle.url) return handle.url;
        return null;
    };

    return {
        name: displayName,
        icon: iconChar,
        cssClass: 'generic',
        getUrl: (handle) => extractUrl(handle),
        getDisplayHandle: (handle) => extractText(handle),
        getCopyText: (handle, amount, itemName) => {
            const base = extractText(handle);
            if (amount && amount > 0) {
                return `${base}${base ? ' - ' : ''}Amount: $${amount.toFixed(2)}${itemName ? ` for ${itemName}` : ''}`;
            }
            return base;
        }
    };
}

/**
 * Serializes a handle value (string or object) for storage in a dataset attribute.
 * Object values come from the generic-fallback `{ instructions, url }` shape.
 */
export function serializeHandle(handle) {
    return handle && typeof handle === 'object' ? JSON.stringify(handle) : String(handle ?? '');
}

/**
 * Inverse of serializeHandle — restores objects when the stored value is JSON.
 */
export function deserializeHandle(serialized) {
    if (typeof serialized !== 'string') return serialized;
    const trimmed = serialized.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try { return JSON.parse(trimmed); } catch { /* fall through */ }
    }
    return serialized;
}
