import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { elementToRichText, linkAddress, renderRichText, richTextToPlain } from '../utils/richText.mjs';
import { planEventData } from '../netlify/functions/utils/plan-event.mjs';

const { richTextToPlain: serverPlain } = createRequire(import.meta.url)('../netlify/functions/utils/plain-text.js');

// Just enough of a DOM for the HTML used here.
function dom(html) {
    const root = { nodeType: 1, nodeName: 'DIV', childNodes: [], getAttribute: () => null };
    const stack = [root];
    const decode = text => text.replace(/&nbsp;/g, '\u00A0').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
    for (const [, tag, text] of html.matchAll(/(<[^>]+>)|([^<]+)/g)) {
        const top = stack.at(-1);
        if (text) { top.childNodes.push({ nodeType: 3, nodeName: '#text', nodeValue: decode(text), childNodes: [], parentNode: top }); continue; }
        if (tag[1] === '/') { stack.pop(); continue; }
        const attributes = Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, name, value]) => [name, decode(value)]));
        const node = { nodeType: 1, nodeName: /^<(\w+)/.exec(tag)[1].toUpperCase(), childNodes: [], parentNode: top, getAttribute: name => attributes[name] ?? null };
        top.childNodes.push(node);
        if (!/^<(br|img|hr|meta)/i.test(tag)) stack.push(node);
    }
    return root;
}
const read = html => elementToRichText(dom(html));

test('stored text is drawn as it always was', () => {
    assert.equal(renderRichText('One **two** __three__ *four* _five_\nsix'), '<p>One <strong>two</strong> <strong>three</strong> <em>four</em> <em>five</em><br>six</p>');
    assert.equal(renderRichText('Intro\n\n- a\n* b'), '<p>Intro</p><ul><li>a</li><li>b</li></ul>');
    assert.equal(renderRichText('[Menu](https://example.com/a?b=1&c=2)'), '<p><a href="https://example.com/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">Menu</a></p>');
    for (const empty of [null, undefined, '', ' \n ']) assert.equal(renderRichText(empty), '');
});

test('nothing in a description can become a tag or an attribute', () => {
    assert.equal(renderRichText('<img src=x onerror=alert(1)>'), '<p>&lt;img src=x onerror=alert(1)&gt;</p>');
    assert.match(renderRichText('[x](https://a.co/"onmouseover="alert(1))'), /href="https:\/\/a\.co\/&quot;onmouseover=&quot;alert\(1" target/);
    assert.equal(renderRichText('[x](javascript:alert(1))'), '<p>[x](javascript:alert(1))</p>');
    assert.match(renderRichText('**[a_b](https://a.co/x_y_z)** _c_'), /<strong><a href="https:\/\/a\.co\/x_y_z" target="_blank" rel="noopener noreferrer">a_b<\/a><\/strong> <em>c<\/em>/);
});

test('plain notes keep their asterisks and underscores', () => {
    for (const text of ['my_file_name', '2 * 3 * 4', '5* hotel', 'a_b']) assert.equal(renderRichText(text), `<p>${text}</p>`);
});

test('a web address on its own is a link, however it is stored', () => {
    const link = url => `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`;
    for (const [text, html] of [
        ['Peeps (<https://a.co/>) and', `Peeps (${link('https://a.co/')}) and`], // as Airtable stores one
        ['See https://a.co/x_y_z, ok.', `See ${link('https://a.co/x_y_z')}, ok.`],
        ['(https://a.co/w_(b)).', `(${link('https://a.co/w_(b)')}).`],
        ['**https://a.co**', `<strong>${link('https://a.co')}</strong>`],
        ['https://a.co/a\\_b', link('https://a.co/a_b')],
        ['https:// http://…', 'https:// http://…'],
        ['<javascript:alert(1)>', '&lt;javascript:alert(1)&gt;']
    ]) assert.equal(renderRichText(text), `<p>${html}</p>`);
    assert.equal(renderRichText('[https://a.co](https://a.co)'), `<p>${link('https://a.co')}</p>`);
    assert.doesNotMatch(renderRichText('<https://a.co/"onx="1> https://a.co/"><script>'), /"onx|<script/);
    assert.equal(read(renderRichText('See https://a.co/x_y')), 'See [https://a.co/x_y](https://a.co/x_y)');
});

test('a list can follow straight on from its introduction', () => {
    assert.equal(renderRichText('Bring:\n- a\n- b\nThanks'), '<p>Bring:</p><ul><li>a</li><li>b</li></ul><p>Thanks</p>');
});

test('what is typed in the editor comes back the same', () => {
    const texts = ['Plain', 'One\ntwo', 'One\n\ntwo', '**bold** _italic_ **_both_**', 'Bring:\n\n- **food**\n- _drink_\n- [a map](https://a.co/x)', '[a **bold** word](https://a.co/%28x%29)', 'un*believ*able', 'un**believ**able', '\\*not this\\*', '5* hotel', 'my_file_name', '**a** b _c_ **d**', '- one'];
    for (const text of texts) assert.equal(read(renderRichText(text)), text);
});

test('awkward formatting is stored so that it looks the same', () => {
    for (const html of ['<p>a<b>b</b><i>c</i><b><i>d</i></b>e</p>', '<p><i>a</i><b><i>b</i></b><i>c</i></p>', '<p><b>[x]</b> <a href="https://a.co/">[y]</a></p>', '<p>*a* <b>b*c</b> _d_</p>', '<p>\\*a\\* \\</p>', '<p>&lt;b&gt; &amp; "q"</p>', '<p><i>a_b</i> <b>c</b></p>']) {
        const stored = read(html);
        const plain = value => value.replace(/<\/?(?:p|a[^>]*)>/g, '').replace(/strong>/g, 'b>').replace(/em>/g, 'i>').replace(/&#39;/g, "'").replace(/&quot;/g, '"');
        const flat = value => plain(value).replace(/<b><i>(.*?)<\/i><\/b>/g, '<b><i>$1</i></b>');
        assert.equal(flat(renderRichText(stored)), flat(html), stored);
        assert.equal(read(renderRichText(stored)), stored);
    }
});

test('spaces move out of the formatting', () => {
    assert.equal(read('<p>One<b> two </b>three</p>'), 'One **two** three');
    assert.equal(read('<p>One&nbsp;<b>&nbsp;</b> two</p>'), 'One two');
});

test('pasted pages keep only what a description can have', () => {
    assert.equal(read('<style>p{}</style><h2>Menu</h2><p style="color:red">A <u>b</u> <span style="font-weight:700">c</span></p><ul><li><p>one</p></li><li>two<ul><li>three</li></ul></li></ul><ol><li>x</li><li>y</li></ol><script>alert(1)</script>'),
        '**Menu**\n\nA b **c**\n\n- one\n- two\n- three\n\n1. x\n2. y'.replace('\n\n1. x', '\n1. x'));
    assert.equal(read('<b style="font-weight:normal"><p><span style="font-style:italic">Docs</span></p><br><p>two</p></b>'), '_Docs_\n\ntwo');
    assert.equal(read('<p><a href="javascript:alert(1)">x</a> <a href="/local">y</a></p>'), 'x y');
    assert.equal(read('<p><br></p>'), '');
});

test('a typed address becomes a link only when it is one', () => {
    assert.equal(linkAddress('example.com/a b'), '');
    assert.equal(linkAddress(' example.com/menu '), 'https://example.com/menu');
    assert.equal(linkAddress('HTTP://example.com/(a)'), 'http://example.com/%28a%29');
    for (const bad of ['', 'menu', 'javascript:alert(1)', 'mailto:a@b.co', 'https:example.com']) assert.equal(linkAddress(bad), '');
});

test('emails and calendars get the words only, the same on both sides', () => {
    const text = 'Bring **food** and _drink_:\r\n- [a map](https://a.co/x_y)\n- [https://a.co](https://a.co)\n\n\\*Not\\* un*believ*able my_file_name';
    assert.equal(richTextToPlain(text), 'Bring food and drink:\n- a map (https://a.co/x_y)\n- https://a.co\n\n*Not* unbelievable my_file_name');
    for (const sample of [text, '', null, 'Plain', '**[a_b](https://a.co/x_y_z)** _c_', '***x*** * y', '[**b**](https://a.co/)', '\\\\ \\[x\\](https://a.co)', '(<https://a.co/x_y>) https://a.co/a_(b)_c. **https://a.co/\\_d**', 'https://a.co/[b](https://b.co)']) assert.equal(serverPlain(sample), richTextToPlain(sample));
    assert.equal(planEventData({ id: 'recA', fields: { Goals: '**Hi** _you_' } }, 'https://a.co').description, 'Hi you');
});
