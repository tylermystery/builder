// The emojis a sign-in code is made of. Each has a name, for screen readers and for devices that draw
// them differently, and a score in REACTION_SCORES (config.js). None looks like another one here:
// one heart, one flower, one face per feeling. Keep it that way when adding any.
import { randomInt } from 'node:crypto';

export const SIGN_IN_EMOJIS = {
    '🚀': 'Rocket', '🔥': 'Fire', '❤️': 'Heart', '👍': 'Thumbs up', '🎉': 'Party', '⭐': 'Star', '💯': 'Hundred', '😍': 'Heart eyes',
    '💪': 'Muscle', '🏆': 'Trophy', '🎈': 'Balloon', '🎁': 'Gift', '🎯': 'Target', '🎡': 'Big wheel', '🤔': 'Thinking', '👀': 'Eyes',
    '🎲': 'Dice', '😱': 'Scream', '😢': 'Crying', '🤢': 'Queasy', '👻': 'Ghost', '💀': 'Skull', '🍕': 'Pizza', '🍔': 'Burger',
    '🌮': 'Taco', '🍣': 'Sushi', '🎂': 'Cake', '🍦': 'Ice cream', '🍩': 'Donut', '☕': 'Coffee', '🍷': 'Wine', '🌻': 'Sunflower',
    '🌴': 'Palm tree', '🌊': 'Wave', '🌈': 'Rainbow', '☀️': 'Sun', '🌙': 'Moon', '🦋': 'Butterfly', '🐬': 'Dolphin', '⚽': 'Soccer ball',
    '🏀': 'Basketball', '🏈': 'Football', '🎮': 'Gamepad', '🎨': 'Paint', '🎸': 'Guitar', '📸': 'Camera', '🚴': 'Cyclist', '🦄': 'Unicorn',
    '🧠': 'Brain', '🧊': 'Ice cube', '🔮': 'Crystal ball', '🗑️': 'Trash', '🚨': 'Siren', '🦷': 'Tooth', '🦴': 'Bone', '🎹': 'Piano'
};
export const CODE_LENGTH = 3;
export const SHOWN = 20;

/** A new code, and the emojis to pick it from in the order to show them. Which ones are right is only in `code`. */
export function makeEmojiCode(random = randomInt) {
    const all = Object.keys(SIGN_IN_EMOJIS);
    const shuffle = list => {
        for (let i = list.length - 1; i > 0; i--) { const j = random(0, i + 1); [list[i], list[j]] = [list[j], list[i]]; }
        return list;
    };
    const shown = shuffle(all).slice(0, SHOWN);
    const picked = shown.slice(0, CODE_LENGTH);
    return {
        code: picked.join(''),
        picked: picked.map(emoji => ({ emoji, name: SIGN_IN_EMOJIS[emoji] })),
        emojis: shuffle([...shown]).map(emoji => ({ emoji, name: SIGN_IN_EMOJIS[emoji] }))
    };
}
