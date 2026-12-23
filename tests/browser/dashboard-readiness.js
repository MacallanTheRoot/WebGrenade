// Cross-engine evaluation in a rendered extension page.
async ({ route, timeout = 5000 } = {}) => {
  const expected = {
    overview: '#wg-overview-focus a',
    media: '#volume-heading',
    lyrics: 'label[for="lyrics-artist-input"]',
    link: 'label[for="current-url"]',
    color: 'label[for="color-hex"]',
    quicknotes: '#quick-notes-append-md-btn',
    password: '.strength-label span',
    cookies: '#cookie-access-status',
    rss: 'label[for="rss-feed-url"]',
    utils: '.util-header h3',
    settings: '#permission-capabilities button',
  };
  const deadline = performance.now() + timeout;

  function snapshot() {
    const [panel, ...others] = document.querySelectorAll('.module-content.active');
    const [current, ...otherCurrent] = document.querySelectorAll('.sidebar-btn[aria-current="page"]');
    const main = panel?.closest('main');
    if (!main || panel.dataset.module !== route || others.length || current?.dataset.module !== route ||
        otherCurrent.length || document.querySelector('#wg-workspace')?.dataset.ready !== 'true') {
      return { reason: 'Route is not ready: ' + route };
    }
    if (document.fonts.status !== 'loaded') return { reason: 'Local fonts are loading' };
    const textBoxes = {};
    for (const [name, selector] of Object.entries({ heading: '.module-header h1', content: expected[route] })) {
      const element = panel.querySelector(selector);
      if (!element?.textContent.trim()) return { reason: 'Missing meaningful route ' + name };
      for (let node = element; node; node = node.parentElement) {
        const css = getComputedStyle(node);
        if (node.hidden || css.display === 'none' || css.visibility !== 'visible' || Number(css.opacity) < .99) {
          return { reason: 'Hidden or fading route ' + name };
        }
        if (node.getAnimations().some(animation => animation.pending || animation.playState === 'running')) {
          return { reason: 'Animation still affects route ' + name };
        }
      }
      const range = document.createRange();
      range.selectNodeContents(element);
      const ink = range.getBoundingClientRect();
      const clip = main.getBoundingClientRect();
      const left = Math.max(0, ink.left, clip.left);
      const top = Math.max(0, ink.top, clip.top);
      const right = Math.min(innerWidth, ink.right, clip.right);
      const bottom = Math.min(innerHeight, ink.bottom, clip.bottom);
      if (right - left < 8 || bottom - top < 8 ||
          !element.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2))) {
        return { reason: 'Clipped or obscured route ' + name };
      }
      textBoxes[name] = [left, top, right, bottom];
    }
    return { textBoxes, viewport: [innerWidth, innerHeight], scroll: main.scrollTop };
  }

  let previous;
  let stableFrames = 0;
  do {
    const current = snapshot();
    const key = JSON.stringify(current);
    stableFrames = !current.reason && key === previous ? stableFrames + 1 : 0;
    if (stableFrames === 2) return current;
    previous = key;
    if (performance.now() >= deadline) throw new Error(current.reason || 'Route geometry is unstable');
    await new Promise(requestAnimationFrame);
  } while (true);
}
