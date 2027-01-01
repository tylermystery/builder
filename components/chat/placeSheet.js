// Where a sheet opens: over the conversations panel on a computer, along the bottom on a phone.
/** Keep a sheet in place while it is open, in the part of the screen that can be seen. Call after it is in the page. */
export function placeSheet(dialog) {
    const view = window.visualViewport;
    const place = () => {
        const panel = document.getElementById('unified-chat-panel')?.getBoundingClientRect();
        const beside = panel && panel.width > 300 && panel.width < window.innerWidth - 60 && panel.left < window.innerWidth - 100;
        // A keyboard or the browser's own bars can cover the page. Zooming in is left alone.
        const seen = view && Math.abs(view.scale - 1) < 0.01;
        const top = seen ? Math.max(0, view.offsetTop) : 0;
        const end = seen ? Math.min(window.innerHeight, view.offsetTop + view.height) : window.innerHeight;
        const bottom = Math.min(end, beside ? panel.bottom : end);
        dialog.style.setProperty('--sheet-left', beside ? `${Math.round(panel.left)}px` : '0px');
        dialog.style.setProperty('--sheet-width', beside ? `${Math.round(panel.width)}px` : '100%');
        dialog.style.setProperty('--sheet-bottom', `${Math.max(0, Math.round(window.innerHeight - bottom))}px`);
        dialog.style.setProperty('--sheet-room', `${Math.floor((bottom - top) * 0.92)}px`);
    };
    window.addEventListener('resize', place);
    view?.addEventListener('resize', place);
    view?.addEventListener('scroll', place);
    dialog.addEventListener('close', () => {
        window.removeEventListener('resize', place);
        view?.removeEventListener('resize', place);
        view?.removeEventListener('scroll', place);
    }, { once: true });
    place();
}
