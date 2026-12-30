/** Fades out the opening screen from index.html once the app has drawn, after at least a short moment so it never just flickers. */
const MIN_SHOWN_MS = 1400;

export function hideSplash() {
  const el = document.getElementById('splash');
  if (!el) return;
  // performance.now() counts from when the page opened, so index.html needs no script of its own (the site blocks those).
  const wait = Math.max(0, MIN_SHOWN_MS - performance.now());
  window.setTimeout(() => {
    el.classList.add('leaving');
    window.setTimeout(() => el.remove(), 400);
  }, wait);
}
