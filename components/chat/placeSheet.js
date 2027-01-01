// Where a sheet opens: over the conversations panel on a computer, along the bottom on a phone.
/** Keep a sheet in place while it is open. Call after it is in the page. */
export function placeSheet(dialog) {
    const place = () => {
        const panel = document.getElementById('unified-chat-panel')?.getBoundingClientRect();
        const beside = panel && panel.width > 300 && panel.width < window.innerWidth - 60 && panel.left < window.innerWidth - 100;
        dialog.style.setProperty('--sheet-left', beside ? `${Math.round(panel.left)}px` : '0px');
        dialog.style.setProperty('--sheet-width', beside ? `${Math.round(panel.width)}px` : '100%');
        dialog.style.setProperty('--sheet-bottom', beside ? `${Math.max(0, Math.round(window.innerHeight - panel.bottom))}px` : '0px');
    };
    window.addEventListener('resize', place);
    dialog.addEventListener('close', () => window.removeEventListener('resize', place), { once: true });
    place();
}
