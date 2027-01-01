// richTextToPlain() from utils/richText.mjs for the CommonJS email code, which can't load that file
// everywhere it runs. tests/rich-text.test.mjs checks that the two agree.
const KEPT = /\uE000(\d+)\uE001/g;
const PRIVATE = /[\uE000-\uE005]/g;
const LIST_ITEM = /^\s*[-*]\s+/;

const ADDRESS = /<(https?:\/\/[^\s<>]+)>|(?<![\p{L}\p{N}/=])https?:\/\/(?:[^\s<>\uE000]|\uE000\d+\uE001)+/gu;

function trimAddress(text) {
  for (;;) {
    const last = text.at(-1);
    if (!/[.,;:!?'"*_)\]}’”…]/.test(last) || (last === ')' && text.split('(').length >= text.split(')').length)) return text;
    text = text.slice(0, -1);
  }
}

function plainLine(raw) {
  const kept = [];
  const keep = value => `\uE000${kept.push(value) - 1}\uE001`;
  const restore = value => value.replace(KEPT, (_, i) => restore(kept[i]));
  const marks = value => value
    .replace(/\*\*([^*\n]+)\*\*/g, '\uE002$1\uE003')
    .replace(/__([^_\n]+)__/g, '\uE002$1\uE003')
    .replace(/(^|[^*])\*([^*\s](?:[^*\n]*[^*\s])?)\*(?!\*)/g, '$1\uE004$2\uE005')
    .replace(/(^|[^_\p{L}\p{N}])_([^_\s](?:[^_\n]*[^_\s])?)_(?![_\p{L}\p{N}])/gu, '$1\uE004$2\uE005');
  const text = raw.replace(PRIVATE, '')
    .replace(/\\([\\*_[\]])/g, (_, c) => keep(c))
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, label, address) => {
      const url = restore(address);
      const words = restore(marks(label));
      return keep(words.replace(PRIVATE, '').replace(/\/$/, '') === url.replace(/\/$/, '') ? url : `${words} (${url})`);
    })
    .replace(ADDRESS, (found, marked) => {
      const other = marked ? -1 : [...found.matchAll(KEPT)].find(([, i]) => kept[i].length > 1)?.index ?? -1;
      const address = marked || trimAddress(other < 0 ? found : found.slice(0, other));
      if (!/^https?:\/\/[^\s/?#]/.test(address)) return found;
      return keep(restore(address)) + (marked ? '' : found.slice(address.length));
    });
  return restore(marks(text)).replace(PRIVATE, '');
}

/** Stored rich text without its marks. */
function richTextToPlain(value) {
  return String(value ?? '').replace(/\r\n?/g, '\n').split('\n')
    .map(line => LIST_ITEM.test(line) ? `- ${plainLine(line.replace(LIST_ITEM, ''))}` : plainLine(line)).join('\n').trim();
}

module.exports = { richTextToPlain };
