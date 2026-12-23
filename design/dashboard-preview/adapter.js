/* Portable review fixture. There are no browser or extension privileges here. */
(() => {
  'use strict';

  const key = 'webgrenade-dashboard-preview-v4';
  const listeners = new Set();
  document.addEventListener('DOMContentLoaded', () => {
    const heading = document.querySelector('[data-module="overview"] .module-header');
    const label = document.createElement('p');
    label.className = 'module-subtitle';
    label.textContent = 'Local preview · Synthetic notes and timer state';
    heading.append(label);
  }, { once: true });
  const defaults = {
    quickNotes: 'Review the dashboard with a keyboard.\nCheck Settings in the compact rail.',
  };

  function values() {
    try {
      return { ...defaults, ...JSON.parse(localStorage.getItem(key) || '{}') };
    } catch {
      return { ...defaults };
    }
  }

  const storage = {
    local: {
      async get(keys, callback) {
        const data = values();
        const list = typeof keys === 'string' ? [keys] : keys ?? Object.keys(data);
        const result = Object.fromEntries(list.filter(name => Object.hasOwn(data, name)).map(name => [name, data[name]]));
        callback?.(result);
        return result;
      },
      async set(patch) {
        const previous = values();
        localStorage.setItem(key, JSON.stringify({ ...previous, ...patch }));
        const changes = Object.fromEntries(Object.entries(patch).map(([name, newValue]) =>
          [name, { oldValue: previous[name], newValue }]));
        for (const listener of listeners) listener(changes, 'local');
      }
    },
    onChanged: {
      addListener: listener => listeners.add(listener),
      removeListener: listener => listeners.delete(listener),
    }
  };

  async function sendMessage(message) {
    if (message.action === 'getAccessState') return { success: true };
    if (message.action === 'focusTimerCommand' && message.command === 'getState') {
      return {
        success: true,
        state: { status: 'idle', phase: 'focus', focusMinutes: 25, breakMinutes: 5 },
        sites: [],
      };
    }
    if (message.action === 'focusTimerCommand') {
      return { success: false, error: 'Focus controls require the installed extension.',
        state: { status: 'idle', phase: 'focus', focusMinutes: 25, breakMinutes: 5 }, sites: [] };
    }
    return { success: false, error: 'This operation requires the installed extension.' };
  }

  Object.assign(globalThis.chrome ??= {}, {
    storage,
    runtime: {
      getManifest: () => ({ version: '__WG_VERSION__' }),
      getURL: path => new URL(path, location.href).href,
      sendMessage,
    },
    tabs: {
      query: async () => [],
      create: async () => { throw new Error('Opening browser tabs requires the installed extension.'); },
    },
    permissions: {
      getAll: async () => ({ permissions: [], origins: [] }),
      contains: async () => false,
      request: async () => false,
      remove: async () => false,
    },
  });
})();
