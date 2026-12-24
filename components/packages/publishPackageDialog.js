// The one place to publish a plan as a package, change how it is published, or unpublish it.
import { requestPackagePublication } from '../../utils/planPackagesApi.js';
import { element } from './packageView.js';
import { planHtml, planText } from '../../utils/planWording.js';

const choice = (name, value, title, hint) => `<label class="publish-choice"><input type="radio" name="${name}" value="${value}"><span><strong>${title}</strong><small>${hint}</small></span></label>`;

/** Resolves to the server's answer when something changed, otherwise null. */
export async function showPublishPackageDialog({ planId, name, description }) {
    if (document.getElementById('publish-package-dialog')) return null;
    const trigger = document.activeElement;
    const dialog = element('dialog', '', 'link-plan-dialog publish-package-dialog');
    dialog.id = 'publish-package-dialog';
    dialog.setAttribute('aria-labelledby', 'publish-package-title');
    dialog.innerHTML = planHtml(`
        <p class="plan-packages-kicker">Package</p>
        <h2 id="publish-package-title">Publish as a package</h2>
        <form>
            <fieldset disabled>
                <label for="publish-package-name">Name</label>
                <input id="publish-package-name" name="name" type="text" maxlength="200" required>
                <label for="publish-package-description">Description</label>
                <textarea id="publish-package-description" name="description" rows="3" maxlength="5000"></textarea>
                <div role="radiogroup" aria-labelledby="publish-audience-label">
                    <p id="publish-audience-label" class="publish-group-label">Who can find it</p>
                    ${choice('audience', 'team', 'My team', 'The shop’s owners and members can link it to their {plans}.')}
                    ${choice('audience', 'public', 'Public catalog', 'Anyone can see it and add their own copy.')}
                </div>
                <div role="radiogroup" aria-labelledby="publish-detail-label">
                    <p id="publish-detail-label" class="publish-group-label">What they can see</p>
                    ${choice('detail', 'totals', 'Items and totals', 'Item names, quantities, the total, and how many reactions and comments there are.')}
                    ${choice('detail', 'full', 'Full {plan}', 'Also read-only notes, schedule, tasks, and comments with their authors’ names.')}
                </div>
                <label for="publish-package-discount">Discount for new copies (%)</label>
                <input id="publish-package-discount" name="discount" type="number" min="0" max="100" step="0.01" inputmode="decimal">
                <p class="publish-note">Payments and contact details always stay private. A private package inside this one shows its name and total only.</p>
            </fieldset>
            <p class="link-plan-status" role="status">Loading…</p>
            <div class="link-plan-actions">
                <button type="button" data-unpublish hidden>Unpublish</button>
                <button type="button" data-close>Cancel</button>
                <button type="submit" disabled>Publish</button>
            </div>
        </form>`);
    const form = dialog.querySelector('form');
    const fields = form.querySelector('fieldset');
    const status = form.querySelector('.link-plan-status');
    const submit = form.querySelector('[type="submit"]');
    const unpublish = form.querySelector('[data-unpublish]');
    const cancel = form.querySelector('[data-close]');
    let result = null;
    let busy = false;
    const setBusy = value => { busy = value; fields.disabled = submit.disabled = unpublish.disabled = cancel.disabled = value; };

    cancel.addEventListener('click', () => dialog.close());
    dialog.addEventListener('keydown', event => { if (event.key === 'Escape') event.stopPropagation(); });
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
    const closed = new Promise(resolve => dialog.addEventListener('close', () => {
        dialog.remove();
        trigger?.focus?.();
        resolve(result);
    }, { once: true }));
    const save = async (method, body, progress) => {
        setBusy(true);
        status.textContent = progress;
        try {
            result = await requestPackagePublication(planId, { method, body });
            setBusy(false);
            dialog.close();
        } catch (error) {
            setBusy(false);
            status.textContent = error.message;
        }
    };
    form.addEventListener('submit', event => {
        event.preventDefault();
        if (!busy) void save('POST', Object.fromEntries(new FormData(form)), 'Publishing…');
    });
    unpublish.addEventListener('click', () => {
        if (unpublish.dataset.confirm !== 'true') {
            unpublish.dataset.confirm = 'true';
            unpublish.textContent = 'Confirm unpublish';
            status.textContent = planText('People will no longer find this package. Copies and links already in {plans} stay as they are.');
            return;
        }
        void save('DELETE', undefined, 'Unpublishing…');
    });
    document.body.append(dialog);
    dialog.showModal();

    requestPackagePublication(planId).then(({ publication, canPublishPublic }) => {
        const saved = publication || { name, description, audience: canPublishPublic ? 'public' : 'team', detail: 'totals', discount: 0 };
        form.elements.name.value = saved.name || '';
        form.elements.description.value = saved.description || '';
        form.elements.discount.value = saved.discount || 0;
        form.elements.audience.value = saved.audience;
        form.elements.detail.value = saved.detail;
        form.querySelector('[value="public"]').disabled = !canPublishPublic;
        if (publication) {
            dialog.querySelector('h2').textContent = 'Update package';
            submit.textContent = 'Update';
            unpublish.hidden = false;
        }
        status.textContent = '';
        setBusy(false);
        form.elements.name.focus();
    }).catch(error => { status.textContent = error.message; });
    return closed;
}
