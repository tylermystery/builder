import { requestPlanPackages } from '../utils/planPackagesApi.js';
import { buildPlanShareUrl } from '../utils/planShareLinks.js';
import { planHtml, planText } from '../utils/planWording.js';

export async function showLinkPlanDialog(sourceIds, trigger = document.activeElement) {
    const planIds = [...new Set(sourceIds.filter(Boolean))];
    if (!planIds.length || document.getElementById('link-plan-dialog')) return;

    const dialog = document.createElement('dialog');
    dialog.id = 'link-plan-dialog';
    dialog.className = 'link-plan-dialog';
    dialog.setAttribute('aria-labelledby', 'link-plan-title');
    dialog.innerHTML = planHtml(`
        <p class="plan-packages-kicker">Linked packages</p>
        <h2 id="link-plan-title">Add to another {plan}</h2>
        <p class="link-plan-description"></p>
        <p>People who can view the destination see the linked {plans}’ names, balances, and reaction and comment counts. Only collaborators on a private {plan} see what’s inside it.</p>
        <form>
            <label for="link-plan-destination">Destination {plan}</label>
            <select id="link-plan-destination" required disabled><option value="">Loading your {plans}…</option></select>
            <p class="link-plan-status" role="status"></p>
            <div class="link-plan-actions">
                <button type="button" data-close autofocus>Cancel</button>
                <button type="button" data-retry hidden>Retry</button>
                <a data-open-parent hidden>Open destination {plan}</a>
                <button type="submit" disabled>Link ${planIds.length === 1 ? '{plan}' : '{plans}'}</button>
            </div>
        </form>`);
    const description = dialog.querySelector('.link-plan-description');
    description.textContent = planText(planIds.length === 1 ? 'Add this {plan} as a live package.' : `Add ${planIds.length} selected {plans} as live packages.`);
    const form = dialog.querySelector('form');
    const select = form.querySelector('select');
    const status = form.querySelector('.link-plan-status');
    const submit = form.querySelector('[type="submit"]');
    const close = form.querySelector('[data-close]');
    const retry = form.querySelector('[data-retry]');
    const openParent = form.querySelector('[data-open-parent]');
    const controller = new AbortController();
    let saving = false;
    let choices = new Map();

    close.addEventListener('click', () => dialog.close());
    dialog.addEventListener('keydown', event => { if (event.key === 'Escape') event.stopPropagation(); });
    dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
    const closed = new Promise(resolve => dialog.addEventListener('close', () => {
        controller.abort();
        dialog.remove();
        trigger?.focus();
        resolve();
    }, { once: true }));
    document.body.append(dialog);
    dialog.showModal();

    async function loadChoices() {
        const params = new URLSearchParams({ destinations: '1' });
        planIds.forEach(id => params.append('sourcePlanId', id));
        retry.hidden = true;
        select.disabled = true;
        select.replaceChildren(new Option(planText('Loading your {plans}…'), ''));
        status.textContent = planText('Finding eligible destination {plans}…');
        try {
            const data = await requestPlanPackages(params, { signal: controller.signal });
            choices = new Map(data.choices.map(choice => [choice.id, choice]));
            if (!choices.size) {
                select.replaceChildren(new Option(planText('No eligible {plans}'), ''));
                status.textContent = planText('None of your other {plans} can take this selection. It may already be linked there, contain that {plan}, or go over the package limit.');
                return;
            }
            select.replaceChildren(new Option('Choose a destination', ''), ...[...choices.values()].map(choice => new Option(choice.name, choice.id)));
            select.disabled = false;
            status.textContent = '';
            select.focus();
        } catch (error) {
            if (controller.signal.aborted) return;
            select.replaceChildren(new Option('No destination loaded', ''));
            status.textContent = error.message;
            retry.hidden = false;
        }
    }

    retry.addEventListener('click', loadChoices);
    select.addEventListener('change', () => {
        const destination = choices.get(select.value);
        submit.disabled = !destination;
        const alreadyLinked = destination ? planIds.length - destination.toAdd : 0;
        status.textContent = alreadyLinked ? planText(`${alreadyLinked} already linked. Only the remaining {plans} are added.`) : '';
    });
    form.addEventListener('submit', async event => {
        event.preventDefault();
        const destination = choices.get(select.value);
        if (!destination || saving) return;
        saving = close.disabled = submit.disabled = select.disabled = true;
        status.textContent = 'Linking packages…';
        try {
            await requestPlanPackages(new URLSearchParams({ planId: destination.id }), { method: 'POST', body: { planIds }, signal: controller.signal });
            status.textContent = `Linked to ${destination.name}.`;
            openParent.href = buildPlanShareUrl(window.location.origin, destination.id, 'present');
            openParent.hidden = false;
            close.textContent = 'Done';
            submit.hidden = true;
            openParent.focus();
            window.dispatchEvent(new CustomEvent('plan-packages-changed', { detail: { parentId: destination.id } }));
        } catch (error) {
            status.textContent = error.message;
            select.disabled = submit.disabled = false;
        } finally {
            saving = close.disabled = false;
        }
    });

    void loadChoices();
    await closed;
}
