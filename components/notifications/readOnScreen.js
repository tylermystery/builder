// Marks chats read when their messages are really seen: on the screen for a moment, in a tab that is looked at.
import { mayBeNew, readChats } from '../../utils/chatNews.js';

const LOOK_MS = 1000;
const watching = new Map(); // container -> stop

/**
 * Watches the messages now in `container`, instead of those it had before.
 * @param {{ el: Element, planId: string, chatId: string, at: string }[]} messages `el` is a small part, such as the name above it
 */
export function markReadOnScreen(container, messages) {
    watching.get(container)?.();
    for (const [other, stop] of watching) if (!other.isConnected) stop();
    const pending = new Map(messages.filter(({ planId, chatId, at }) => mayBeNew(planId, chatId, at)).map(message => [message.el, message]));
    if (!pending.size || typeof IntersectionObserver === 'undefined') return;
    const timers = new Map();
    const observer = new IntersectionObserver(entries => {
        for (const { target, isIntersecting } of entries) {
            clearTimeout(timers.get(target));
            if (isIntersecting) timers.set(target, setTimeout(() => {
                const message = pending.get(target);
                if (!message || !target.isConnected || document.visibilityState !== 'visible') return;
                pending.delete(target);
                observer.unobserve(target);
                readChats(message.planId, [{ id: message.chatId, at: message.at }]);
            }, LOOK_MS));
        }
    }, { threshold: 0.6 });
    const look = () => { for (const el of pending.keys()) { observer.unobserve(el); observer.observe(el); } };
    const back = () => { if (document.visibilityState === 'visible') look(); };
    document.addEventListener('visibilitychange', back);
    watching.set(container, () => { observer.disconnect(); timers.forEach(clearTimeout); document.removeEventListener('visibilitychange', back); watching.delete(container); });
    look();
}
