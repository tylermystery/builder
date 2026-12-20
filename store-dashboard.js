import { mountManualPayments } from './components/manualPayments.js';
import { mountStoreSettings } from './components/storeSettingsEditor.js';

const PROFILE_ENDPOINT = '/api/profile-item';
const GET_ITEMS_ENDPOINT = '/api/get-items-for-profiling';

async function fetchItemsForProfiling() {
    console.log(`Fetching all items for profiling via ${GET_ITEMS_ENDPOINT}...`);
    try {
        const response = await fetch(GET_ITEMS_ENDPOINT);
        if (!response.ok) {
            const errorText = await response.text();
            console.error(`Error fetching items from proxy:`, errorText);
            throw new Error(`Failed to fetch items. Status: ${response.status}`);
        }
        const allRecords = await response.json();
        console.log(`Total item records fetched via proxy: ${allRecords.length}`);
        return allRecords;
    } catch (error) {
        console.error("Error in fetchItemsForProfiling:", error);
        throw error;
    }
}

function setupAdminTools() {
    const bulkProfileBtn = document.getElementById('admin-bulk-profile-btn');
    const statusMessage = document.getElementById('admin-status-message');

    if (!bulkProfileBtn || !statusMessage) return;

    bulkProfileBtn.addEventListener('click', async () => {
        if (!confirm('Are you sure you want to run the bulk profiler? This will call the AI API for all un-profiled items.')) {
            return;
        }

        bulkProfileBtn.disabled = true;
        statusMessage.style.color = '#333';
        statusMessage.textContent = 'Fetching item list...';

        try {
            const allItems = await fetchItemsForProfiling();

            const itemsToProfile = allItems.filter(item => {
                if (!item.fields.AI_Profile) return true;
                try {
                    const profile = JSON.parse(item.fields.AI_Profile);
                    return !profile.profileSource;
                } catch (e) { return true; }
            });

            if (itemsToProfile.length === 0) {
                statusMessage.style.color = '#28a745';
                statusMessage.textContent = 'Success! All items are already profiled.';
                bulkProfileBtn.disabled = false;
                return;
            }

            statusMessage.textContent = `Profiling ${itemsToProfile.length} items. Please keep this tab open...`;

            let successCount = 0;
            let failCount = 0;

            for (const item of itemsToProfile) {
                try {
                    const response = await fetch(PROFILE_ENDPOINT, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ recordId: item.id })
                    });

                    if (!response.ok) {
                        const errText = await response.text();
                        console.error(`Failed to profile ${item.fields.Name}:`, errText);
                        throw new Error(`API Error ${response.status}`);
                    }

                    successCount++;
                    statusMessage.textContent = `Profiling... (${successCount}/${itemsToProfile.length})`;
                } catch (err) {
                    failCount++;
                    console.error(`Failed to profile ${item.fields.Name}:`, err.message);
                }
            }

            statusMessage.style.color = '#28a745';
            statusMessage.textContent = `Complete! Success: ${successCount}, Failed: ${failCount}.`;
            bulkProfileBtn.disabled = false;

        } catch (err) {
            statusMessage.style.color = '#dc3545';
            statusMessage.textContent = `Error: ${err.message}`;
            bulkProfileBtn.disabled = false;
        }
    });
}

async function initializeDashboard() {
    const urlParams = new URLSearchParams(window.location.search);
    const ownerId = urlParams.get('id');
    // ?storeId=rec… opens a store's dashboard for its signed-in publishers.
    const storeIdParam = urlParams.get('storeId');

    if (!ownerId && !storeIdParam) {
        document.body.innerHTML = '<h1>Error: No dashboard ID provided.</h1>';
        return;
    }

    try {
        // Encode the owner id: dashboard IDs can contain URL-unsafe characters
        // (e.g. '$', '^', '%'). Without encoding, a raw '%' produces an invalid
        // percent sequence that the function runtime fails to parse, yielding a
        // "Missing dashboard ID" 400.
        const token = localStorage.getItem('jwt');
        const response = ownerId
            ? await fetch(`/api/get-store-data-by-owner-id?id=${encodeURIComponent(ownerId)}`)
            : await fetch(`/api/get-store-data-by-owner-id?storeId=${encodeURIComponent(storeIdParam)}`, {
                headers: token ? { Authorization: `Bearer ${token}` } : {},
            });
        if (!ownerId && (response.status === 401 || response.status === 403)) {
            const data = await response.json().catch(() => null);
            throw new Error(data?.error || 'Only this store’s publishers can open its dashboard.');
        }
        if (!response.ok) {
            const errorData = await response.text();
            console.error("Failed to load store data:", errorData);
            throw new Error('Could not load store data. Check function logs.');
        }
        const { store, items } = await response.json();

        document.getElementById('store-name-header').textContent = `${store.fields.Name} Dashboard`;

        // Point the promotions tool at this store, with its record id pre-filled
        // so the publisher never has to copy/paste it by hand.
        const promoLink = document.getElementById('promotions-admin-link');
        if (promoLink) {
            promoLink.href = `promotions-admin.html?storeId=${encodeURIComponent(store.id)}`;
        }

        let itemsHtml = items.map(item => `<div>${item.fields.Name}</div>`).join('');
        document.getElementById('item-list-container').innerHTML = `<ul>${itemsHtml}</ul>`;

        mountStoreSettings(document.querySelector('[data-store-settings]'), {
            storeId: store.id,
            onNameChange: name => {
                document.getElementById('store-name-header').textContent = `${name} Dashboard`;
            },
        });

        setupAdminTools();
        const paymentSection = document.getElementById('direct-payment-section');
        mountManualPayments(paymentSection.querySelector('[data-manual-payments]'), { storeId: store.id });
        paymentSection.hidden = false;

    } catch (error) {
        document.body.innerHTML = `<h1>Error: ${error.message}</h1>`;
    }
}

initializeDashboard();
