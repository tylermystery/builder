import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { posix } from 'node:path';

const root = new URL('..', import.meta.url);
const read = path => readFileSync(new URL(`.${path}`, root), 'utf8');
const html = read('/index.html');

function staticImports(entries) {
    const seen = new Set();
    const queue = [...entries];
    while (queue.length) {
        const path = queue.shift();
        if (seen.has(path)) continue;
        seen.add(path);
        for (const [, spec] of read(path).matchAll(/^\s*(?:import|export)\s*(?:[^'";]*?\sfrom\s*)?['"]([^'"]+)['"]/gm)) {
            if (/^[./]/.test(spec)) queue.push(posix.resolve(posix.dirname(path), spec));
        }
    }
    return [...seen].sort();
}

test('index.html preloads exactly the modules the app statically imports', () => {
    const preloaded = [...html.matchAll(/<link rel="modulepreload" href="([^"]+)"/g)].map(m => m[1]);
    assert.equal(new Set(preloaded).size, preloaded.length, 'no duplicate preloads');
    assert.deepEqual(preloaded.sort(), staticImports(['/main.js', '/utils/debug-panel.js']));
});

test('the startup gate always has a way to open', () => {
    assert.match(html, /setTimeout\(window\.__appBoot\.finish, \d+\)/);
    assert.match(html, /src="\/main\.js" onerror="window\.__appBoot\.finish\(\)"/);
    assert.match(read('/main.js'), /initialize\(\)\.finally\(finishBoot\)/);
});

test('the plan drag menu starts hidden', () => {
    assert.match(html, /id="presentation-drag-buckets"[^>]*style="display: none;"/);
});
