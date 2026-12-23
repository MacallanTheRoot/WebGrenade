/* Presentation only. Callers commit state before starting a transient effect. */
const WGMotion = (() => {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const active = new Map();
  const enabled = () => !document.hidden && !reduced.matches && typeof Element.prototype.animate === 'function';

  function cancel(element) {
    active.get(element)?.cancel();
    active.delete(element);
  }

  function play(element, frames, duration = 'standard', easing = 'enter') {
    cancel(element);
    if (!enabled()) return;
    const style = getComputedStyle(document.documentElement);
    const milliseconds = parseFloat(style.getPropertyValue(`--wg-motion-${duration}`));
    if (!milliseconds) return;
    const animation = element.animate(frames, {
      duration: milliseconds,
      easing: style.getPropertyValue(`--wg-motion-${easing}`).trim(),
    });
    active.set(element, animation);
    const forget = () => { if (active.get(element) === animation) active.delete(element); };
    animation.addEventListener('finish', forget, { once: true });
    animation.addEventListener('cancel', forget, { once: true });
    return animation;
  }

  function settle() {
    for (const animation of active.values()) animation.cancel();
    active.clear();
  }

  function measure(group, key = element => element) {
    const positions = new Map();
    if (enabled()) {
      for (const element of group.children) {
        if (!element.hidden) positions.set(key(element), element.getBoundingClientRect());
      }
    }
    for (const element of group.children) cancel(element);
    return positions;
  }

  function reposition(group, before, key = element => element) {
    if (!enabled() || !before.size) return;
    const changes = [];
    for (const element of group.children) {
      if (element.hidden) continue;
      const previous = before.get(key(element));
      const current = element.getBoundingClientRect();
      const x = previous ? previous.x - current.x : 0;
      const y = previous ? previous.y - current.y : 0;
      if (Math.abs(x) > 1 || Math.abs(y) > 1 || !previous || Math.abs(previous.width - current.width) > 1) {
        changes.push({ element, x, y });
      }
    }
    for (const { element, x, y } of changes) {
      const travel = Math.hypot(x, y);
      const start = travel > 160 ? { opacity: .8 } : { opacity: .92, transform: `translate(${x}px, ${y}px)` };
      play(element, [start, { opacity: 1, transform: 'none' }], 'emphasis', 'mechanical');
    }
  }

  function dialogOpen(dialog) {
    dialog.inert = false;
    dialog.showModal();
  }

  function dialogClose(dialog) {
    if (!dialog.open) return;
    dialog.close();
    dialog.inert = true;
  }

  reduced.addEventListener('change', settle);
  document.addEventListener('visibilitychange', () => {
    document.documentElement.toggleAttribute('data-motion-hidden', document.hidden);
    if (document.hidden) settle();
  });
  document.documentElement.toggleAttribute('data-motion-hidden', document.hidden);
  window.addEventListener('pagehide', settle);

  return { play, cancel, measure, reposition, dialogOpen, dialogClose };
})();
