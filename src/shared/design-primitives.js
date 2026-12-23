/* Presentation only. No extension API, clock or storage access. */
(function () {
  'use strict';

  function normalizeProgress(value) {
    return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
  }

  function setRulerProgress(ruler, value) {
    const progress = normalizeProgress(value);
    ruler.style.setProperty('--wg-progress', `${progress * 100}%`);
    ruler.querySelector('progress').value = progress;
  }

  const primitives = Object.freeze({ normalizeProgress, setRulerProgress });
  if (typeof module === 'object' && module.exports) module.exports = primitives;
  else globalThis.WGDesign = primitives;
})();
