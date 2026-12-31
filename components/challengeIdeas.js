// The in-person challenges people suggested for a store, on its dashboard. They are live as soon as
// they are suggested (components/taskGame.js); a publisher can remove one here.
import { challengeRequest } from '../utils/challengeApi.js';

function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
}

export async function mountChallengeIdeas(container, { storeId }) {
    const status = el('p', { className: 'quote-arranger-status', tabIndex: -1 });
    status.setAttribute('role', 'status');
    const list = el('ul', { className: 'quote-arranger-list' });
    container.classList.add('quote-arranger');
    container.replaceChildren(status, list);
    const say = (message, error = false) => {
        status.textContent = message;
        status.classList.toggle('is-error', error);
    };
    const summary = count => (count ? `${count} suggested ${count === 1 ? 'challenge is' : 'challenges are'} live.` : 'No suggestions yet. The built-in challenges are always offered.');

    function draw(ideas) {
        list.replaceChildren(...ideas.map(({ id, text, byName, at }) => {
            const remove = el('button', { type: 'button', textContent: 'Remove' });
            remove.setAttribute('aria-label', `Remove “${text}”`);
            remove.addEventListener('click', async () => {
                if (!confirm(`Remove “${text}”? This can’t be undone.`)) return;
                remove.disabled = true;
                say('Removing…');
                try {
                    const left = (await challengeRequest('', { storeId, action: 'remove', id })).ideas;
                    draw(left);
                    say(`Removed. ${summary(left.length)}`);
                    status.focus();
                } catch (error) {
                    remove.disabled = false;
                    say(`Not removed: ${error.message}`, true);
                }
            });
            return el('li', {}, el('div', { textContent: text }),
                el('small', { textContent: `${byName || 'A signed-in visitor'} · ${new Date(at).toLocaleDateString()}` }),
                el('div', { className: 'quote-arranger-controls' }, remove));
        }));
    }

    say('Loading challenges…');
    try {
        const { ideas } = await challengeRequest(`?${new URLSearchParams({ storeId, manage: '1' })}`);
        draw(ideas);
        say(summary(ideas.length));
    } catch (error) {
        say(error.message, true);
    }
}
