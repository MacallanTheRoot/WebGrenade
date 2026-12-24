/* Shared presentation routes. Activation remains owned by popup.js. */
(function () {
  'use strict';

  const routes = [
    { id: 'overview', label: 'Overview', icon: 'overview', keywords: 'home workspace dashboard' },
    { id: 'media', label: 'Media', icon: 'media', keywords: 'video download player', popup: [0, 'Media Center'] },
    { id: 'lyrics', label: 'Lyrics', icon: 'music', keywords: 'genius song artist', popup: [1, 'Genius Lyrics'] },
    { id: 'link', label: 'Links', icon: 'links', keywords: 'url shortener copy clean link tracking utm', popup: [2, 'Link Station'] },
    { id: 'color', label: 'Color Studio', icon: 'picker', keywords: 'colour pick picker eyedropper hex rgb palette' },
    { id: 'quicknotes', label: 'Quick Notes', icon: 'notes', keywords: 'scratchpad markdown notepad', popup: [3, 'Quick Notes'] },
    { id: 'password', label: 'Security Hub', icon: 'password', keywords: 'password generator passphrase security', popup: [4, 'Security Hub'] },
    { id: 'cookies', label: 'Cookies', icon: 'cookies', keywords: 'cookie manager site storage', popup: [5, 'Cookie Manager'] },
    { id: 'utils', label: 'Utilities', icon: 'utilities', keywords: 'page tools dark mode ad popup blocker pip cleaner', popup: [7, 'Utilities'] },
    { id: 'rss', label: 'Feeds', icon: 'feeds', keywords: 'rss atom subscribe reader', popup: [6, 'RSS Reader'] },
    { id: 'settings', label: 'Settings', icon: 'settings', keywords: 'preferences configuration browser user agent provider', popup: [8, 'Settings'] }
  ].map(Object.freeze);

  const tools = [
    { id: 'utils', label: 'Focus Timer', icon: 'focus', target: 'focus-heading', keywords: 'pomodoro work break timer site blocker' },
    { id: 'link', label: 'QR Code', icon: 'qr', target: 'current-url', keywords: 'qrcode quick response barcode' },
    { id: 'media', label: 'Volume Booster', icon: 'volume', target: 'volume-heading', keywords: 'audio sound gain amplify' },
    { id: 'media', label: 'Video Speed', icon: 'play', target: 'speed-heading', keywords: 'playback rate fast slow tempo' },
    { id: 'settings', label: 'Permissions', icon: 'permissions', target: 'permission-heading', keywords: 'access consent optional privacy site grants' },
    { id: 'settings', label: 'Keyboard Shortcuts', icon: 'sliders', target: 'shortcuts-heading', keywords: 'keys hotkeys commands' },
    { id: 'utils', label: 'History Cleaner', icon: 'history', target: 'history-cleaner-heading', keywords: 'browsing history clear delete' },
    { id: 'utils', label: 'Fake Input Filler', icon: 'wand', target: 'fake-filler-heading', keywords: 'dummy sample test form fill autofill' }
  ].map(Object.freeze);

  const compactHome = Object.freeze({ id: 'compact-home', label: 'Home', icon: 'overview' });
  const compactTools = Object.freeze({ id: 'compact-tools', label: 'All tools', icon: 'utilities' });
  const favorites = Object.freeze([
    tools.find(tool => tool.label === 'QR Code'),
    Object.freeze({ ...routes.find(route => route.id === 'color'), label: 'Color Picker', target: 'eyedropper-btn' }),
    Object.freeze({ ...routes.find(route => route.id === 'password'), label: 'Password Generator', target: 'generate-password-btn' }),
    Object.freeze({ ...routes.find(route => route.id === 'quicknotes'), target: 'quick-notes-textarea' })
  ]);

  function get(id) {
    return routes.find(route => route.id === id);
  }

  function initial(full, explicit, saved) {
    if (full && get(explicit)) return explicit;
    if (get(saved) && (full || saved !== 'overview')) return saved;
    return full ? 'overview' : compactHome.id;
  }

  function search(query, entries = [...routes, ...tools]) {
    const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
    return entries.filter(entry => {
      const terms = `${entry.label.toLowerCase()} ${entry.keywords}`;
      return words.every(word => terms.includes(word));
    });
  }

  function move(index, delta, count) {
    if (!count) return -1;
    if (index < 0) return delta > 0 ? 0 : count - 1;
    return Math.max(0, Math.min(count - 1, index + delta));
  }

  const preferenceKey = 'wg.dashboard.sidebar';
  const sidebarPreference = value => value === 'collapsed' ? 'collapsed' : 'expanded';
  const compactRoutes = Object.freeze(routes.filter(route => route.id !== 'overview'));
  const compactSearch = Object.freeze([...favorites, ...compactRoutes.filter(route =>
    !favorites.some(favorite => favorite.id === route.id && favorite.label === route.label)),
    ...tools.filter(tool => !favorites.includes(tool))]);
  const api = Object.freeze({ routes: Object.freeze(routes), tools: Object.freeze(tools), compactHome, compactTools,
    compactRoutes, compactSearch, favorites, get, initial, search, move, preferenceKey, sidebarPreference });
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    globalThis.WGRoutes = api;
    if (new URLSearchParams(location.search).get('view') === 'full') {
      document.documentElement.classList.add('wg-fullview');
    } else if (new URLSearchParams(location.search).get('view') === 'sidebar') {
      document.documentElement.classList.add('wg-browser-sidebar');
    } else if (globalThis.chrome?.extension?.getViews?.({ type: 'popup' }).includes(window)) {
      document.documentElement.classList.add('wg-native-popup');
    }
  }
})();
