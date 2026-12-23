/* Versioned Overview preferences. This module has no storage or DOM side effects. */
(function () {
  'use strict';

  const routes = typeof module === 'object' && module.exports ? require('./dashboard-routes.js') : WGRoutes;
  const key = 'wg.dashboard.layout.v1';
  const maximumTools = 4;
  const widgets = Object.freeze([
    { id: 'context', label: 'Page link', size: 'full' },
    { id: 'focus', label: 'Focus session', size: 'full', required: true },
    { id: 'tools', label: 'Quick tools', size: 'full' },
    { id: 'notes', label: 'Quick Notes', size: 'pair' },
    { id: 'media', label: 'Media', size: 'pair' }
  ].map(Object.freeze));
  const favorites = Object.freeze([
    { ...routes.get('color'), key: 'color' },
    { ...routes.get('password'), key: 'password', label: 'Password Generator' },
    { ...routes.get('quicknotes'), key: 'quicknotes' },
    { ...routes.tools.find(tool => tool.target === 'current-url'), key: 'qr' },
    { ...routes.get('utils'), key: 'utils' },
    { ...routes.tools.find(tool => tool.target === 'focus-heading'), key: 'focus' },
    ...['media', 'link', 'rss', 'lyrics', 'cookies', 'settings'].map(key => ({ ...routes.get(key), key }))
  ].map(Object.freeze));
  const defaultTools = Object.freeze(['color', 'password', 'quicknotes', 'qr']);

  function defaults() {
    return {
      version: 1,
      widgets: widgets.map(widget => ({ id: widget.id, visible: true, size: widget.size })),
      tools: [...defaultTools]
    };
  }

  function normalize(value) {
    if (value?.version !== 1) return defaults();
    const order = new Map();
    for (const item of Array.isArray(value.widgets) ? value.widgets : []) {
      const widget = widgets.find(entry => entry.id === item?.id);
      if (!widget || order.has(widget.id)) continue;
      order.set(widget.id, {
        id: widget.id,
        visible: widget.required || item.visible !== false,
        size: widget.size === 'pair' && item.size === 'full' ? 'full' : widget.size
      });
    }
    for (const widget of defaults().widgets) {
      if (!order.has(widget.id)) order.set(widget.id, widget);
    }
    const tools = Array.isArray(value.tools)
      ? [...new Set(value.tools.filter(id => favorites.some(tool => tool.key === id)))].slice(0, maximumTools)
      : [...defaultTools];
    return { version: 1, widgets: [...order.values()], tools };
  }

  function move(items, from, to) {
    if (!Number.isInteger(from) || !Number.isInteger(to) ||
        from < 0 || to < 0 || from >= items.length || to >= items.length || from === to) return false;
    const [item] = items.splice(from, 1);
    items.splice(to, 0, item);
    return true;
  }

  const api = Object.freeze({ key, maximumTools, widgets, favorites, defaultTools, defaults, normalize, move });
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.WGLayout = api;
})();
