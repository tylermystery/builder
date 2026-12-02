const { readFileSync } = require('node:fs');
const Module = require('node:module');
const { resolve, dirname } = require('node:path');
const { transformSync } = require('esbuild');

module.exports = function loadPaymentEntry(name, overrides = {}) {
    const path = resolve(__dirname, '../../netlify/functions', `${name}.cts`);
    const entry = new Module(path, module);
    entry.filename = path;
    entry.paths = Module._nodeModulePaths(dirname(path));
    const requireDependency = entry.require.bind(entry);
    entry.require = dependency => Object.hasOwn(overrides, dependency) ? overrides[dependency]() : requireDependency(dependency);
    const { code } = transformSync(readFileSync(path, 'utf8'), { loader: 'ts', format: 'cjs', target: 'node22' });
    entry._compile(code, path);
    return entry.exports;
};
