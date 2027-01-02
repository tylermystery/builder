import { mountManualPayments } from './components/manualPayments.js';
import { mountEmailPayments } from './components/emailPayments.js';
import { mountEmailInsights } from './components/emailInsights.js';
import { mountMarketingPosts } from './components/marketingPosts.js';
import { mountChallengeIdeas } from './components/challengeIdeas.js';
import { mountStoreDelivery } from './components/storeDelivery.js';
import { mountStoreStripe } from './components/storeStripe.js';
import { mountDefaultControl } from './components/notifications/defaultControl.js';
import { mountStoreSettings } from './components/storeSettingsEditor.js';
import { mountBlankPlans } from './components/blankPlans.js';
import { mountCatalogAttention } from './components/catalogAttention.js';
import { mountCatalogBackup } from './components/catalogBackup.js';
import { authHeader } from './utils/signedIn.js';
import { mountStorePublishers } from './components/storePublishers.js';
import { mountStoreOrganizer } from './components/storeOrganizer.js';

const PROFILE_ENDPOINT = '/api/profile-item';
const GET_ITEMS_ENDPOINT = '/api/get-items-for-profiling';

async function fetchItemsForProfiling() {
    console.log(`Fetching all items for profiling via ${GET_ITEMS_ENDPOINT}...`);
    try {
        const response = await fetch(GET_ITEMS_ENDPOINT, { headers: authHeader() });
        if (!response.ok) {
            const errorText = await response.text();
            console.error(`Error fetching items from proxy:`, errorText);
            if (response.status === 401 || response.status === 403) throw new Error('Sign in on the site as a publisher of this store, then run this again.');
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
        statusMessage.style.color = 'var(--dk-t-333333, #333)';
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
                statusMessage.style.color = 'var(--dk-t-28a745, #28a745)';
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
                        headers: { 'Content-Type': 'application/json', ...authHeader() },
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

            statusMessage.style.color = 'var(--dk-t-28a745, #28a745)';
            statusMessage.textContent = `Complete! Success: ${successCount}, Failed: ${failCount}.`;
            bulkProfileBtn.disabled = false;

        } catch (err) {
            statusMessage.style.color = 'var(--dk-t-dc3545, #dc3545)';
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

    let resolvedOwnerId = ownerId;
    let resolvedStoreId = storeIdParam;

    // If neither ?id= nor ?storeId= was provided in the URL, check if the signed-in user has an owned store in JWT
    const token = localStorage.getItem('jwt');
    if (!resolvedOwnerId && !resolvedStoreId && token) {
        try {
            const encodedPayload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
            const payload = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(encodedPayload), char => char.charCodeAt(0))));
            if (payload && payload.exp * 1000 > Date.now()) {
                if (payload.ownerDashboardId) resolvedOwnerId = payload.ownerDashboardId;
                else if (payload.ownedStoreId) resolvedStoreId = payload.ownedStoreId;
            }
        } catch (jwtErr) {
            console.warn('[Dashboard] Could not parse stored JWT:', jwtErr);
        }
    }

    if (!resolvedOwnerId && !resolvedStoreId) {
        const storeHeader = document.getElementById('store-name-header');
        if (storeHeader) storeHeader.textContent = 'Store Dashboard Access';
        const main = document.querySelector('main') || document.getElementById('dashboard-wrapper') || document.body;
        main.innerHTML = `
            <div class="dashboard-section" style="text-align: center; padding: 48px 24px; max-width: 620px; margin: 40px auto; border-radius: 12px; box-shadow: 0 4px 20px rgba(0,0,0,0.06);">
                <div style="font-size: 2.8rem; margin-bottom: 16px;">🏪</div>
                <h2 style="font-size: 1.6rem; margin-bottom: 12px; color: var(--dk-t-1a1a2e, #1a1a2e);">Store Dashboard Access</h2>
                <p style="color: var(--dk-t-666666, #666); margin-bottom: 24px; font-size: 0.95rem; line-height: 1.55;">
                    Store settings and publishing controls require an authorized publisher account or your store's private link.
                </p>
                <div style="display: flex; gap: 12px; justify-content: center; flex-wrap: wrap; margin-bottom: 24px;">
                    <a href="/?view=account" class="btn-primary" style="text-decoration: none; display: inline-flex; align-items: center; gap: 6px;">
                        <span>Sign In to Your Account</span> →
                    </a>
                    <a href="/partner" class="btn-secondary" style="text-decoration: none;">
                        New Partner? Learn More
                    </a>
                </div>
                <hr style="border: 0; border-top: 1px solid var(--dk-l-e6e6ee, #e6e6ee); margin: 24px 0;">
                <p style="font-size: 0.85rem; color: var(--dk-t-777777, #777); margin-bottom: 12px;">Have a direct Store ID or Dashboard Key?</p>
                <form id="manual-store-form" style="display: flex; gap: 8px; justify-content: center; max-width: 400px; margin: 0 auto;">
                    <input type="text" id="manual-store-id-input" placeholder="e.g. rec... or dashboard ID" style="flex: 1; padding: 10px 14px; border: 1px solid var(--dk-l-cfd2dc, #cfd2dc); border-radius: 6px; font-size: 14px;">
                    <button type="submit" class="btn-secondary" style="white-space: nowrap;">Open Dashboard</button>
                </form>
            </div>
        `;
        document.getElementById('manual-store-form')?.addEventListener('submit', (e) => {
            e.preventDefault();
            const val = document.getElementById('manual-store-id-input')?.value?.trim();
            if (!val) return;
            window.location.href = val.startsWith('rec')
                ? `/store-dashboard.html?storeId=${encodeURIComponent(val)}`
                : `/store-dashboard.html?id=${encodeURIComponent(val)}`;
        });
        return;
    }

    try {
        // Encode the owner id: dashboard IDs can contain URL-unsafe characters
        // (e.g. '$', '^', '%'). Without encoding, a raw '%' produces an invalid
        // percent sequence that the function runtime fails to parse, yielding a
        // "Missing dashboard ID" 400.
        const response = resolvedOwnerId
            ? await fetch(`/api/get-store-data-by-owner-id?id=${encodeURIComponent(resolvedOwnerId)}`)
            : await fetch(`/api/get-store-data-by-owner-id?storeId=${encodeURIComponent(resolvedStoreId)}`, {
                headers: token ? { Authorization: `Bearer ${token}` } : {},
            });
        if (!resolvedOwnerId && (response.status === 401 || response.status === 403)) {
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

        // Configure return to store and live preview links
        const storeUrl = `/?shopId=${encodeURIComponent(store.id)}`;
        const returnBtn = document.getElementById('dashboard-return-btn');
        if (returnBtn) returnBtn.href = storeUrl;
        const previewBtn = document.getElementById('dashboard-preview-store-btn');
        if (previewBtn) previewBtn.href = storeUrl;
        const closeBtn = document.getElementById('dashboard-close-btn');
        if (closeBtn) closeBtn.href = storeUrl;

        // Point the promotions tool at this store, with its record id pre-filled
        // so the publisher never has to copy/paste it by hand.
        const promoLink = document.getElementById('promotions-admin-link');
        if (promoLink) {
            promoLink.href = `promotions-admin.html?storeId=${encodeURIComponent(store.id)}`;
        }

        let itemsHtml = items.map(item => `<div>${item.fields.Name}</div>`).join('');
        document.getElementById('item-list-container').innerHTML = `<ul>${itemsHtml}</ul>`;

        mountDefaultControl(document.querySelector('[data-store-notifications]'), { scope: 'store-default', storeId: store.id });
        mountStoreSettings(document.querySelector('[data-store-settings]'), {
            storeId: store.id,
            onNameChange: name => {
                document.getElementById('store-name-header').textContent = `${name} Dashboard`;
            },
        });

        void mountStorePublishers(document.querySelector('[data-store-publishers]'), { storeId: store.id });
        void mountCatalogAttention(document.querySelector('[data-catalog-attention]'), { storeId: store.id });
        mountStoreOrganizer(document.querySelector('[data-store-organizer]'), { storeId: store.id });

        void mountCatalogBackup(document.querySelector('[data-catalog-backup]'), { storeId: store.id });
        void mountBlankPlans(document.getElementById('blank-plans-section'));

        setupAdminTools();
        const paymentSection = document.getElementById('direct-payment-section');
        mountManualPayments(paymentSection.querySelector('[data-manual-payments]'), { storeId: store.id });
        paymentSection.hidden = false;
        const deliverySection = document.getElementById('delivery');
        deliverySection.hidden = false;
        mountStoreDelivery(deliverySection.querySelector('[data-store-delivery]'), { storeId: store.id, storeAddress: store.fields?.['Location or service area'], items });
        if (location.hash === '#delivery') deliverySection.scrollIntoView();
        const stripeSection = document.getElementById('store-stripe-section');
        stripeSection.hidden = false;
        mountStoreStripe(stripeSection.querySelector('[data-store-stripe]'), { storeId: store.id });
        const emailSection = document.getElementById('email-payments-section');
        emailSection.hidden = false;
        mountEmailPayments(emailSection.querySelector('[data-email-payments]'), { storeId: store.id });
        const insightsSection = document.getElementById('email-insights-section');
        insightsSection.hidden = false;
        mountEmailInsights(insightsSection.querySelector('[data-email-insights]'), { storeId: store.id, storeName: store.fields?.Name });
        const postsSection = document.getElementById('marketing-posts-section');
        postsSection.hidden = false;
        mountMarketingPosts(postsSection.querySelector('[data-marketing-posts]'), { storeId: store.id });
        const challengesSection = document.getElementById('challenge-ideas-section');
        challengesSection.hidden = false;
        mountChallengeIdeas(challengesSection.querySelector('[data-challenge-ideas]'), { storeId: store.id });

    } catch (error) {
        document.body.innerHTML = `<h1>Error: ${error.message}</h1>`;
    }
}

initializeDashboard();
