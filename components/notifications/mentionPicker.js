// Suggests people while someone types @ in a message. `people()` gives { id, name }[].
export function attachMentionPicker(input, people) {
    let list = null, found = [], chosen = 0, start = -1;
    const close = () => { list?.remove(); list = null; input.removeAttribute('aria-controls'); input.removeAttribute('aria-activedescendant'); input.setAttribute('aria-expanded', 'false'); };

    function draw() {
        if (!list) {
            list = Object.assign(document.createElement('ul'), { id: 'mention-list', className: 'mention-list' });
            list.setAttribute('role', 'listbox');
            list.setAttribute('aria-label', 'Mention someone');
            // Before the box loses focus, which closes the list.
            list.addEventListener('pointerdown', event => { event.preventDefault(); const at = event.target.closest('li')?.dataset.at; if (at) pick(Number(at)); });
            input.closest('form').append(list);
            input.setAttribute('aria-controls', list.id);
            input.setAttribute('aria-expanded', 'true');
        }
        list.replaceChildren(...found.map(({ name }, index) => {
            const item = Object.assign(document.createElement('li'), { id: `mention-${index}`, textContent: name });
            item.dataset.at = index;
            item.setAttribute('role', 'option');
            item.setAttribute('aria-selected', String(index === chosen));
            return item;
        }));
        input.setAttribute('aria-activedescendant', `mention-${chosen}`);
        list.children[chosen]?.scrollIntoView({ block: 'nearest' });
    }

    function look() {
        const before = input.value.slice(0, input.selectionStart);
        const match = input.selectionStart === input.selectionEnd && before.match(/(?:^|[^\p{L}\p{N}_])@([\p{L}\p{N}_.'’-]*(?: [\p{L}\p{N}_.'’-]*)?)$/u);
        const typed = match?.[1].toLowerCase();
        found = match ? people().filter(({ name }) => { const full = name.toLowerCase(); return full !== typed && (full.startsWith(typed) || full.split(' ').some(word => word.startsWith(typed))); }).slice(0, 8) : [];
        if (!found.length) return close();
        start = before.length - match[1].length;
        chosen = 0;
        draw();
    }

    function pick(index) {
        const { name } = found[index];
        const end = input.selectionStart;
        input.value = `${input.value.slice(0, start)}${name} ${input.value.slice(end)}`;
        input.setSelectionRange(start + name.length + 1, start + name.length + 1);
        close();
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus();
    }

    input.setAttribute('aria-autocomplete', 'list');
    input.addEventListener('input', look);
    input.addEventListener('click', look);
    input.addEventListener('blur', close);
    // First, so Enter picks a name rather than sending the message.
    input.addEventListener('keydown', event => {
        if (!list || event.isComposing) return;
        const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
        if (step) { chosen = (chosen + step + found.length) % found.length; draw(); }
        else if (event.key === 'Enter' || event.key === 'Tab') pick(chosen);
        else if (event.key === 'Escape') close();
        else return;
        event.preventDefault();
        event.stopImmediatePropagation();
    }, true);
}
