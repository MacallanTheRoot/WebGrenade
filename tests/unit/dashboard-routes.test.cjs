const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const routes = require('../../src/shared/dashboard-routes.js');

test('each shared module has one stable registry entry and one production panel', () => {
  const markup = readFileSync('src/shared/popup.html', 'utf8');
  const panels = [...markup.matchAll(/class="module-content(?: wg-module)?" data-module="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual([...panels].sort(), routes.routes.map(route => route.id).sort());
  assert.equal(new Set(panels).size, panels.length);
  const legacy = routes.routes.filter(route => route.popup).sort((a, b) => a.popup[0] - b.popup[0]);
  assert.deepEqual(legacy.map(route => route.id),
    ['media', 'lyrics', 'link', 'quicknotes', 'password', 'cookies', 'rss', 'utils', 'settings']);
});

test('explicit Settings wins, valid legacy identifiers restore, and modes recover independently', () => {
  assert.equal(routes.initial(true, 'settings', 'media'), 'settings');
  assert.equal(routes.initial(true, 'color', 'settings'), 'color');
  assert.equal(routes.initial(false, 'settings', 'quicknotes'), 'quicknotes');
  assert.equal(routes.initial(false, null, 'color'), 'color');
  assert.equal(routes.initial(true, '__proto__', 'rss'), 'rss');
  assert.equal(routes.initial(true, 'missing', { id: 'settings' }), 'overview');
  assert.equal(routes.initial(false, null, 'overview'), 'compact-home');
  assert.equal(routes.initial(false, null, undefined), 'compact-home');
});

test('commands resolve aliases to known panels and static, non-action focus targets', () => {
  const queries = {
    TIMER: ['utils', 'focus-heading'], '  Qr    CODE ': ['link', 'current-url'],
    sound: ['media', 'volume-heading'], PRIVACY: ['settings', 'permission-heading'],
    'browsing history': ['utils', 'history-cleaner-heading'], scratchpad: ['quicknotes', undefined],
    Atom: ['rss', undefined], autofill: ['utils', 'fake-filler-heading'],
  };
  const markup = readFileSync('src/shared/popup.html', 'utf8');
  for (const [query, [id, target]] of Object.entries(queries)) {
    const [match] = routes.search(query);
    assert.equal(match.id, id);
    assert.equal(match.target, target);
    if (target) assert.match(markup, new RegExp('<(?:h2|h3|input) [^>]*id="' + target + '"'));
  }
  assert.deepEqual(routes.search('no_such_tool'), []);
  assert.deepEqual(routes.search('').slice(0, routes.routes.length), routes.routes);
});

test('selection is bounded by the visible command results', () => {
  assert.equal(routes.move(-1, 1, 0), -1);
  assert.equal(routes.move(-1, -1, 3), 2);
  assert.equal(routes.move(-1, 1, 3), 0);
  assert.equal(routes.move(1, 1, 3), 2);
  assert.equal(routes.move(2, 1, 3), 2);
  assert.equal(routes.move(0, -1, 3), 0);
});

test('only a validated explicit collapse is restored', () => {
  assert.equal(routes.sidebarPreference('collapsed'), 'collapsed');
  for (const value of ['expanded', 'COLLAPSED', undefined, null, true, { collapsed: true }]) {
    assert.equal(routes.sidebarPreference(value), 'expanded');
  }
});

test('compact inventory excludes Overview and provides all established modules and subtools', () => {
  assert.deepEqual(routes.compactRoutes.map(route => route.id),
    routes.routes.filter(route => route.id !== 'overview').map(route => route.id));
  assert.deepEqual(routes.favorites.map(tool => tool.label), ['QR Code', 'Color Picker', 'Password Generator', 'Quick Notes']);
  for (const entry of routes.tools) assert.ok(routes.compactSearch.includes(entry));
  assert.equal(routes.search('overview', routes.compactSearch).length, 0);
  assert.equal(routes.search('eyedropper', routes.compactSearch)[0].id, 'color');
  assert.equal(routes.search('qr barcode', routes.compactSearch)[0].target, 'current-url');
  assert.equal(routes.initial(true, 'compact-home', 'compact-tools'), 'overview');
  assert.equal(routes.initial(false, 'overview', 'compact-tools'), 'compact-home');
});
