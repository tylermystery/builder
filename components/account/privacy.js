// The Privacy page of the account window: the switches on it. What it says is in index.html.
// Loaded when the page opens. See /api/privacy-choices and utils/aiPermission.js.
import { aiChoice, loadAiChoice, setAiChoice } from '../../utils/aiPermission.js';
import { state } from '../../state.js';

const URL_CHOICES = '/api/privacy-choices';
const headers = () => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('jwt')}` });

async function readMarketing() {
    const response = await fetch(URL_CHOICES, { headers: headers() });
    if (!response.ok) throw new Error('unavailable');
    return (await response.json()).marketing !== 'no';
}
async function saveMarketing(allowed) {
    const response = await fetch(URL_CHOICES, { method: 'PUT', headers: headers(), body: JSON.stringify({ marketing: allowed ? 'yes' : 'no' }) });
    if (!response.ok) throw new Error('unavailable');
}

export async function showPrivacyPage() {
    const person = state.session.user.id;
    const ai = document.getElementById('privacy-ai');
    const marketing = document.getElementById('privacy-marketing');
    const said = document.getElementById('privacy-said');
    const still = () => state.session.user.id === person; // not if they switched accounts meanwhile
    said.textContent = '';
    ai.checked = aiChoice() === 'yes';
    ai.disabled = marketing.disabled = true;

    const change = (box, save, on, off) => async () => {
        const wanted = box.checked;
        box.disabled = true;
        said.textContent = 'Saving…';
        try {
            await save(wanted);
            said.textContent = wanted ? on : off;
        } catch {
            box.checked = !wanted;
            said.textContent = 'That wasn’t saved. Try again.';
        }
        box.disabled = false;
        box.focus();
    };
    ai.onchange = change(ai, wanted => setAiChoice(wanted ? 'yes' : 'no'), 'AI help is on.', 'AI help is off. Nothing you write goes to AI.');
    marketing.onchange = change(marketing, wanted => saveMarketing(!wanted), 'You won’t get marketing email from any shop here.', 'Only shops you said yes to can send you marketing email.');

    const [, allowed] = await Promise.allSettled([loadAiChoice({ fresh: true }), readMarketing()]);
    if (!still()) return;
    ai.checked = aiChoice() === 'yes';
    ai.disabled = false;
    if (allowed.status === 'fulfilled') {
        marketing.checked = !allowed.value;
        marketing.disabled = false;
    } else said.textContent = 'Your marketing choice didn’t load. Open this page again to change it.';
}
