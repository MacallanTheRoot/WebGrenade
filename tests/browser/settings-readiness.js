// Evaluated inside the extension page by Playwright and Gecko WebDriver.
async (timeout = 5000) => {
  const deadline = performance.now() + timeout;
  const selectors = {
    heading: '.module-header :is(h1, h2)',
    permission: '#permission-capabilities button',
    userAgent: '#ua-switcher',
    provider: '#provider-preset',
    providerHost: '#api-host-input',
  };
  // Only the Firefox build has a media provider.
  if (!document.getElementById('wg-media-provider')) {
    delete selectors.provider;
    delete selectors.providerHost;
  }
  const frame = () => new Promise(requestAnimationFrame);

  function snapshot() {
    const panel = document.querySelector('.module-content.active[data-module="settings"]');
    const main = panel?.closest('main');
    const current = [...document.querySelectorAll('.sidebar-btn[aria-current="page"]')];
    if (!main || current.length !== 1 || current[0].dataset.module !== 'settings') {
      return { reason: 'Settings is not the active route' };
    }
    if (document.fonts.status !== 'loaded') return { reason: 'Local fonts are loading' };
    if (/could not check optional access/i.test(panel.querySelector('#permission-status')?.textContent)) {
      return { reason: 'Initial permission refresh failed', fatal: true };
    }

    const boxes = {};
    const textBoxes = {};
    for (const [name, selector] of Object.entries(selectors)) {
      const element = panel.querySelector(selector);
      if (!element || (['heading', 'permission'].includes(name) && !element.textContent.trim())) {
        return { reason: 'Missing Settings ' + name };
      }
      for (let node = element; node; node = node.parentElement) {
        const css = getComputedStyle(node);
        if (node.hidden || css.display === 'none' || css.visibility !== 'visible' || Number(css.opacity) < .99) {
          return { reason: 'Hidden or fading Settings ' + name };
        }
        if (node.getAnimations().some(animation => animation.pending || animation.playState === 'running')) {
          return { reason: 'Animation still affects Settings ' + name };
        }
      }

      const bounds = element.getBoundingClientRect();
      if (bounds.width < 8 || bounds.height < 8) return { reason: 'Empty geometry for Settings ' + name };
      boxes[name] = [bounds.left, bounds.top, bounds.width, bounds.height];
      // The initial capture must show the heading and at least one generated permission control.
      // UA and provider fields can legitimately be below the fold in narrow viewports.
      if (!['heading', 'permission'].includes(name)) continue;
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
        return { reason: 'Clipped or obscured Settings ' + name };
      }
      textBoxes[name] = [left, top, right, bottom];
    }
    if (!panel.querySelector('#permission-ua-state')?.textContent.trim()) {
      return { reason: 'Optional access state is still loading' };
    }
    return { boxes, textBoxes, viewport: [innerWidth, innerHeight], scroll: main.scrollTop };
  }

  let previous;
  let stableFrames = 0;
  do {
    const current = snapshot();
    if (current.fatal) throw new Error(current.reason);
    const key = JSON.stringify(current);
    stableFrames = !current.reason && key === previous ? stableFrames + 1 : 0;
    // Identical measurements in three successive frames span two paint opportunities.
    if (stableFrames === 2) return current;
    previous = key;
    if (performance.now() >= deadline) throw new Error(current.reason || 'Settings geometry is unstable');
    await frame();
  } while (true);
}
