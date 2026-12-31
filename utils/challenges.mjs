// The in-person challenges offered after a task (components/taskGame.js), and the rules for one that
// somebody suggests. Used by the page and by /api/challenge-ideas.

/** [title, what to do]. Each takes a minute or so and needs nothing special. */
export const CHALLENGES = [
    ['Make the biggest improvement', 'Improve something around you as much as you can: tidy it, fix it or move it.'],
    ['Come up with the craziest new idea', 'Think of the wildest idea you can, then tell it to someone.'],
    ['Balance three things', 'Balance or stack three items, alike or different. They have to stay up for five seconds.'],
    ['Find someone with a similarity', 'Find something you and another person have in common that you didn’t know about.'],
    ['Help someone', 'Ask someone near you what would help right now, and make a start on it.']
];
export const CHALLENGES_SHOWN = 3;
export const IDEA_MIN = 8;
export const IDEA_MAX = 140;

/** `{ text }` as it will be shown, or `{ error }` for the person who wrote it. */
export function checkIdea(value) {
    const text = String(value ?? '').normalize('NFC').replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
    if (text.length < IDEA_MIN) return { error: 'Say a little more about the challenge.' };
    if (text.length > IDEA_MAX) return { error: `Keep it to ${IDEA_MAX} characters.` };
    if (/https?:|www\.|\S@\S+\.\S|\b[\w-]+\.(?:com|net|org|io|co|me|ly|info|biz|xyz)\b/i.test(text)) return { error: 'Leave out links and email addresses.' };
    return { text };
}

/** Two ideas with the same words are the same idea. */
export const sameIdea = (a, b) => [a, b].map(text => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()).reduce((x, y) => x === y);
