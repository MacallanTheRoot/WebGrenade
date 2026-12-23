/**
 * WebGrenade volume bridge (main world).
 * Routes sound that the page sends to its own AudioContext through one gain per context.
 */

(function () {
  'use strict';

  if (window.__wgVolumeBridgeInstalled || typeof AudioNode !== 'function') return;
  window.__wgVolumeBridgeInstalled = true;

  const gains = new Map();
  const { connect, disconnect } = AudioNode.prototype;
  let level = 1;

  function gainFor(node, target) {
    const context = node.context;
    if (!(context instanceof AudioContext) || target !== context.destination) return null;
    if (!gains.has(context)) {
      const gain = context.createGain();
      gain.gain.value = level;
      connect.call(gain, target);
      gains.set(context, gain);
    }
    return gains.get(context);
  }

  AudioNode.prototype.connect = function (target, ...rest) {
    const gain = target instanceof AudioDestinationNode ? gainFor(this, target) : null;
    if (!gain) return connect.call(this, target, ...rest);
    connect.call(this, gain, ...rest);
    return target;
  };

  AudioNode.prototype.disconnect = function (...args) {
    const gain = args[0] instanceof AudioDestinationNode ? gains.get(this.context) : null;
    if (gain) {
      try {
        return disconnect.call(this, gain, ...args.slice(1));
      } catch {
        // This node was connected before the bridge ran.
      }
    }
    return disconnect.apply(this, args);
  };

  window.addEventListener('__wgSetMasterVolume', event => {
    if (event.target !== window || !Number.isFinite(event.detail) || event.detail < 0 || event.detail > 5) return;
    level = event.detail;
    for (const [context, gain] of gains) {
      if (context.state === 'closed') gains.delete(context);
      else gain.gain.value = level;
    }
  });
})();
