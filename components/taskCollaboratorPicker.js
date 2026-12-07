import { loadTaskCollaborators } from '../utils/taskCollaborators.js';

export const readLegacyAssignees = value => (Array.isArray(value) ? value : String(value || '').split(','))
    .map(name => String(name || '').trim()).filter(Boolean);

const labelFor = person => person.status === 'invited' ? `${person.label} · Invited`
    : person.status === 'expired' ? `${person.label} · Invite expired` : person.label;

export function mountTaskCollaboratorPicker(form, { planId, taskId, legacy, readOnly }) {
    const container = form.querySelector('#task-collaborator-chips');
    const input = form.querySelector('#task-collaborator-input');
    const hint = form.querySelector('#task-collaborator-hint');
    let options = [];
    let refs = [];
    let savedRefs = [];
    let legacyNames = legacy;
    let disposed = false;

    function render() {
        const selected = refs.map(ref => {
            const person = options.find(option => option.key === ref || option.alias === ref);
            return { label: person ? labelFor(person) : 'Unavailable collaborator', remove: () => { refs = refs.filter(id => id !== ref); } };
        });
        const labels = legacyNames.map((name, index) => ({ label: name, remove: () => { legacyNames = legacyNames.filter((name, position) => index !== position); } }));
        container.replaceChildren(...[...selected, ...labels].map(({ label, remove }) => {
            const chip = document.createElement('span');
            chip.className = 'task-collaborator-chip';
            chip.textContent = label;
            if (!readOnly) {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'task-collaborator-remove';
                button.setAttribute('aria-label', `Remove ${label}`);
                button.textContent = '×';
                button.addEventListener('click', () => { remove(); render(); input.focus(); });
                chip.append(button);
            }
            return chip;
        }));
        const available = options.filter(option => option.status !== 'expired' && !refs.includes(option.key) && (!option.alias || !refs.includes(option.alias)))
            .sort((first, second) => first.label.localeCompare(second.label));
        input.replaceChildren(new Option('Choose a collaborator…', ''), ...available.map(option => new Option(labelFor(option), option.key)));
        input.disabled = readOnly || !available.length;
    }

    input.addEventListener('change', () => {
        if (readOnly || !input.value) return;
        refs = [...refs, input.value];
        render();
    });
    const load = (force = false) => {
        loadTaskCollaborators(planId, { force }).then(data => {
            if (disposed || !form.isConnected || !data) {
                if (!data) hint.textContent = 'Sign in to assign plan collaborators.';
                return;
            }
            options = data.options;
            const dirty = JSON.stringify(refs) !== JSON.stringify(savedRefs);
            if (!dirty) {
                savedRefs = data.assignments[taskId] || [];
                refs = [...savedRefs];
            }
            hint.textContent = options.some(option => option.status !== 'expired')
                ? 'Choose people who joined or have an active invitation. You can assign more than one.'
                : 'No collaborators to assign yet. Invite someone from the plan’s Share menu.';
            render();
        }).catch(() => {
            if (form.isConnected) hint.textContent = 'The collaborator roster couldn’t be loaded. Reopen the task to retry.';
        });
    };
    render();
    load(true);
    const scrub = () => {
        options = [];
        refs = savedRefs = [];
        hint.textContent = 'Reopen the task to load collaborators for this account.';
        render();
        form.querySelector('.task-move-panel')?.setAttribute('hidden', '');
        form.querySelector('#task-move-assignment-people')?.replaceChildren();
        form.querySelector('#task-move-assignment-prompt')?.replaceChildren();
    };
    document.addEventListener('userLoggedOut', scrub);
    document.addEventListener('userLoggedIn', scrub);
    return {
        dispose: () => {
            disposed = true;
            document.removeEventListener('userLoggedOut', scrub);
            document.removeEventListener('userLoggedIn', scrub);
        },
        legacyValue: () => legacyNames.length === legacy.length ? undefined : legacyNames.join(', ') || null,
        rosterChanges: () => JSON.stringify(refs) !== JSON.stringify(savedRefs) ? refs : undefined
    };
}
