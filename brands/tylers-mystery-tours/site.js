// Scroll-in effects, the moving "New Offering!" line, and pause buttons for looping photos.
// The page head adds class "reveal", which hides these elements until they scroll into view;
// if this file fails to load, the class is removed and everything simply shows.
const ITEMS = 'main :is(h1, h2, h3, p, ul, details, form, iframe, img):not(form *):not(details *):not(.hero img):not(.quote img):not(.banner:first-child img)';
const items = [...document.querySelectorAll(ITEMS)];
const watcher = new IntersectionObserver(entries => {
  entries.filter(entry => entry.isIntersecting).forEach(({ target }, i) => {
    target.style.transitionDelay = `${Math.min(i * 70, 420)}ms`;
    target.classList.add('shown');
    watcher.unobserve(target);
  });
}, { rootMargin: '0px 0px -6% 0px' });
items.forEach(item => { item.classList.add('reveal-item'); watcher.observe(item); });

for (const button of document.querySelectorAll('.motion-toggle')) {
  const image = button.parentElement.querySelector('img');
  const moving = image.src;
  button.hidden = false;
  button.addEventListener('click', () => {
    const paused = button.getAttribute('aria-pressed') !== 'true';
    button.setAttribute('aria-pressed', paused);
    button.textContent = paused ? 'Play' : 'Pause';
    image.src = paused ? image.dataset.still : moving;
  });
}

// Constantly moving text stays still for visitors who asked their device for less motion.
const line = document.querySelector('.offering textPath');
if (line && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
  const text = line.textContent;
  const step = line.getComputedTextLength() / 4; // the phrase appears four times
  line.textContent = text + '\u00a0 ' + text;
  let visible = false;
  let offset = 0;
  let last = 0;
  const move = now => {
    if (!visible) return;
    offset = (offset + Math.min(now - last, 50) * 0.06) % step;
    last = now;
    line.setAttribute('startOffset', -offset);
    requestAnimationFrame(move);
  };
  new IntersectionObserver(([entry]) => {
    const start = entry.isIntersecting && !visible;
    visible = entry.isIntersecting;
    if (start) { last = performance.now(); requestAnimationFrame(move); }
  }).observe(line.closest('svg'));
}

// The shop's name follows the store dashboard's "Shop type label".
fetch('/api/brand-label?brand=tylers-mystery-tours').then(response => response.json()).then(({ label }) => {
  if (!label) return;
  for (const el of document.querySelectorAll('[data-shop-label]')) if (el.textContent !== label) el.textContent = label;
  try { localStorage.setItem('shopLabel', label); } catch { /* storage unavailable */ }
}).catch(() => {}); // the name on the page stays
