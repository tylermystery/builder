// "Add to Google Calendar": the private address of someone's calendar, which Google, Apple, Outlook and
// others read by themselves from then on.
import { changeLink } from './calendarData.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const webcal = url => url.replace(/^https?:/, 'webcal:');
export const googleAddress = url => `https://calendar.google.com/calendar/u/0/r?cid=${encodeURIComponent(webcal(url))}`;

function ago(at) {
    const minutes = Math.max(0, Math.round((Date.now() - Date.parse(at)) / 60000));
    const say = (count, unit) => `${count} ${unit}${count === 1 ? '' : 's'} ago`;
    return minutes < 2 ? 'just now' : minutes < 60 ? say(minutes, 'minute') : minutes < 2880 ? say(Math.round(minutes / 60), 'hour') : say(Math.round(minutes / 1440), 'day');
}

/** @param {{ link: object|null, count: number, onChange: (link: object|null) => void }} options `count`: entries it holds now */
export function openSync({ link, count, onChange }) {
    const dialog = document.createElement('dialog');
    dialog.className = 'mycal-sheet mycal-sync';
    dialog.setAttribute('aria-labelledby', 'mycal-sync-title');
    let busy = false, sure = null, message = '';

    function draw() {
        const phone = matchMedia('(hover: none)').matches;
        dialog.innerHTML = `<header class="mycal-sheet-head"><h3 id="mycal-sync-title">See it in Google Calendar</h3><button type="button" class="mycal-x" data-close aria-label="Close">&times;</button></header>
            ${!link ? `<p>Get a private link that Google, Apple or Outlook follows by itself. It has whatever is switched on in your calendar: ${count === 1 ? '1 entry' : `${count} entries`} right now.</p>
                <button type="button" class="mycal-main-btn" data-do="on">Get my private link</button>`
        : `${link.preview ? '<p class="mycal-note">You’re on a preview. The link belongs to the live site, so it starts working once this version is published.</p>' : ''}
                <a class="mycal-main-btn" href="${esc(googleAddress(link.url))}" target="_blank" rel="noopener">Add to Google Calendar</a>
                ${phone ? '<p class="mycal-note">Google’s phone app can’t add a calendar like this. Do it once on a computer, and it shows on your phone too.</p>' : ''}
                <div class="mycal-row"><a class="mycal-btn" href="${esc(webcal(link.url))}">Add to Apple Calendar</a><button type="button" class="mycal-btn" data-do="copy">Copy link for Outlook or others</button></div>
                <p class="mycal-read">${link.readAt ? `✓ ${esc(link.readBy || 'A calendar app')} last checked ${esc(ago(link.readAt))}.` : 'No calendar app has read it yet.'}</p>
                <ul class="mycal-facts"><li>Google decides when to look for changes: often within hours, sometimes about a day.</li><li>It follows your switches here. What you turn off goes away there too.</li><li>Changes you make in Google don’t come back here.</li></ul>
                <p class="mycal-note">Keep the link to yourself: anyone who has it can read your calendar.</p>
                <div class="mycal-row"><button type="button" class="mycal-link-btn" data-do="new">${sure === 'new' ? 'Yes, replace it. The old one stops.' : 'Replace the link'}</button><button type="button" class="mycal-link-btn" data-do="off">${sure === 'off' ? 'Yes, turn it off' : 'Turn off'}</button></div>`}
            <p class="mycal-status" role="status">${esc(message)}</p>`;
    }
    dialog.addEventListener('click', async event => {
        if (event.target === dialog || event.target.closest('[data-close]')) { dialog.close(); return; }
        const what = event.target.closest('[data-do]')?.dataset.do;
        if (!what || busy) return;
        if (what === 'copy') {
            try { await navigator.clipboard.writeText(link.url); message = 'Copied. In your calendar app, choose “Add calendar from internet” or “from URL”.'; } catch { message = `Copy this: ${link.url}`; }
            draw();
            dialog.querySelector('[data-do="copy"]').focus();
            return;
        }
        if (what !== 'on' && sure !== what) { sure = what; message = ''; draw(); dialog.querySelector(`[data-do="${what}"]`).focus(); return; }
        busy = true;
        dialog.setAttribute('aria-busy', 'true');
        try {
            link = await changeLink(what);
            onChange(link);
            message = { on: 'Your link is ready.', new: 'This is a new link. Add it again in your calendar app.', off: 'Turned off. Calendar apps can’t read it any more.' }[what];
        } catch (error) { message = error.message; }
        busy = false;
        sure = null;
        dialog.removeAttribute('aria-busy');
        draw();
        (dialog.querySelector('.mycal-main-btn') || dialog.querySelector('[data-close]')).focus();
    });
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    draw();
    document.body.append(dialog);
    dialog.showModal();
}
