// Light, dark or automatic colours, on every page. Loaded in <head> before anything is
// painted, so a dark page never flashes white.
//
// - The visitor's choice is kept in this browser; "auto" (the default) follows the device.
// - <html data-theme="dark"> turns the dark colours on. Light pages carry no attribute.
// - data-dark-css on this script names the page's dark stylesheet (see tools/dark-theme/).
//   It is only downloaded when it is needed.
// - Any <div data-theme-picker> becomes the Auto / Light / Dark control.
(function () {
    var KEY = 'siteTheme';
    var CHOICES = [['auto', 'Auto', 'Match this device'], ['light', 'Light', 'Always light'], ['dark', 'Dark', 'Always dark']];
    var root = document.documentElement;
    var darkCss = document.currentScript && document.currentScript.dataset.darkCss;
    var device = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : { matches: false };
    var link = null;
    var chosen = null; // used when the browser blocks storage

    function choice() {
        var saved = null;
        try { saved = localStorage.getItem(KEY); } catch (e) { /* storage blocked */ }
        saved = saved || chosen;
        return saved === 'light' || saved === 'dark' ? saved : 'auto';
    }
    function wantsDark() { var c = choice(); return c === 'dark' || (c === 'auto' && device.matches); }

    function setBrowserBar(dark) {
        var meta = document.querySelector('meta[name="theme-color"]');
        if (!meta) return;
        if (!meta.dataset.light) meta.dataset.light = meta.content;
        meta.content = dark ? '#16181c' : meta.dataset.light;
    }
    function show(dark) {
        var was = root.dataset.theme === 'dark';
        if (dark) root.dataset.theme = 'dark'; else delete root.dataset.theme;
        setBrowserBar(dark);
        syncPickers();
        if (was !== dark) document.dispatchEvent(new CustomEvent('themechange', { detail: { dark: dark } }));
    }
    function apply() {
        if (!wantsDark() || !darkCss || link) return show(wantsDark());
        // Turned on after the page opened: wait for the colours, so nothing is half dark.
        link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = darkCss;
        link.onload = function () { show(wantsDark()); };
        link.onerror = function () { link.remove(); link = null; show(false); };
        document.head.appendChild(link);
        syncPickers();
    }

    function syncPickers() {
        var current = choice();
        document.querySelectorAll('[data-theme-choice]').forEach(function (input) { input.checked = input.value === current; });
    }
    var STYLE = '.theme-picker{display:flex;align-items:center;justify-content:space-between;gap:8px 14px;flex-wrap:wrap;margin:0;padding:0;border:0;min-width:0;font:inherit;font-size:14px;color:inherit}' +
        '.theme-picker-label{float:left;padding:0}' +
        '.theme-picker-options{display:inline-flex;padding:3px;border-radius:10px;background:rgba(127,135,150,.2)}' +
        '.theme-picker label{position:relative;display:block;margin:0;padding:0;font:inherit;color:inherit;letter-spacing:normal;text-transform:none;cursor:pointer;width:auto}' +
        '.theme-picker input{position:absolute;inset:0;width:100%;height:100%;margin:0;padding:0;opacity:0;cursor:pointer}' +
        '.theme-picker label span{display:block;min-width:36px;padding:7px 11px;border-radius:7px;line-height:1.3;text-align:center;color:inherit}' +
        '.theme-picker input:checked+span{background:#fff;color:#1c2230;font-weight:600;box-shadow:0 1px 3px rgba(0,0,0,.25)}' +
        '[data-theme="dark"] .theme-picker input:checked+span{background:#4a5160;color:#fff}' +
        '.theme-picker input:focus-visible+span{outline:2px solid currentColor;outline-offset:2px}' +
        '.theme-picker-foot{max-width:340px;margin:24px auto;padding:0 20px}' +
        '@media print{[data-theme-picker]{display:none}}';
    var made = 0;
    function mount() {
        var places = document.querySelectorAll('[data-theme-picker]:empty');
        if (places.length && !document.getElementById('theme-picker-styles')) {
            var style = document.createElement('style');
            style.id = 'theme-picker-styles';
            style.textContent = STYLE;
            document.head.appendChild(style);
        }
        places.forEach(function (place) {
            var name = 'theme-choice-' + (++made);
            place.innerHTML = '<div class="theme-picker" role="radiogroup" aria-labelledby="' + name + '"><span class="theme-picker-label" id="' + name + '">Appearance</span><span class="theme-picker-options">' +
                CHOICES.map(function (c) { return '<label title="' + c[2] + '"><input type="radio" data-theme-choice name="' + name + '" value="' + c[0] + '"><span>' + c[1] + '</span></label>'; }).join('') + '</span></div>';
            place.addEventListener('change', function (event) { set(event.target.value); });
        });
        syncPickers();
        setBrowserBar(root.dataset.theme === 'dark');
    }
    function set(value) {
        chosen = value;
        try { localStorage.setItem(KEY, value); } catch (e) { /* kept for this page only */ }
        apply();
    }

    if (wantsDark()) {
        root.dataset.theme = 'dark';
        if (darkCss) {
            // Written into the page so the browser waits for it before painting.
            document.write('<link rel="stylesheet" id="dark-css" href="' + darkCss + '">');
            link = document.getElementById('dark-css');
        }
    }
    if (device.addEventListener) device.addEventListener('change', apply);
    window.addEventListener('storage', function (event) { if (event.key === KEY || event.key === null) apply(); });
    window.siteTheme = { choice: choice, set: set, isDark: function () { return root.dataset.theme === 'dark'; }, mount: mount };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
})();
