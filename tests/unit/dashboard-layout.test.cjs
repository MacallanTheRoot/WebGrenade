const test = require('node:test');
const assert = require('node:assert/strict');
const layout = require('../../src/shared/dashboard-layout.js');
const routes = require('../../src/shared/dashboard-routes.js');

test('widget registry defaults to five visible panels in the approved order', () => {
  const defaults = layout.defaults();
  assert.equal(defaults.version, 1);
  assert.deepEqual(defaults.widgets.map(item => [item.id, item.visible, item.size]), [
    ['context', true, 'full'], ['focus', true, 'full'], ['tools', true, 'full'],
    ['notes', true, 'pair'], ['media', true, 'pair'],
  ]);
  assert.deepEqual(defaults.tools, ['color', 'password', 'quicknotes', 'qr']);
  defaults.widgets[0].visible = false;
  defaults.tools.pop();
  assert.deepEqual(layout.defaults(), layout.normalize(null));
});

test('widget registry keeps valid order and repairs unknown, duplicate and missing entries', () => {
  const result = layout.normalize({
    version: 1,
    widgets: [
      { id: 'media', visible: false, size: 'full' }, { id: 'bogus', visible: false },
      null, { id: 'notes', visible: 'false', size: 'large' }, { id: 'media', visible: true },
      { id: 'focus', visible: false, size: 'pair' },
    ],
    tools: ['removed', 'qr', null, 'qr', 'media', 'color', 'lyrics', 'password'],
  });
  assert.deepEqual(result.widgets, [
    { id: 'media', visible: false, size: 'full' }, { id: 'notes', visible: true, size: 'pair' },
    { id: 'focus', visible: true, size: 'full' }, { id: 'context', visible: true, size: 'full' },
    { id: 'tools', visible: true, size: 'full' },
  ]);
  assert.deepEqual(result.tools, ['qr', 'media', 'color', 'lyrics']);
  assert.deepEqual(layout.normalize(result), result);
});

test('malformed and unsupported preferences fall back without mutating the source', () => {
  for (const value of [null, 2, 'layout', [], {}, { version: '1' }, { version: 2 },
    { version: 1, widgets: {}, tools: false }]) {
    assert.deepEqual(layout.normalize(value), layout.defaults());
  }
  const value = { version: 1, widgets: Object.freeze([]), tools: Object.freeze([]) };
  assert.deepEqual(layout.normalize(Object.freeze(value)).tools, []);
});

test('favorites are unique and resolve only to existing routes and targets', () => {
  const keys = layout.favorites.map(tool => tool.key);
  assert.equal(new Set(keys).size, keys.length);
  for (const tool of layout.favorites) {
    assert.ok(routes.get(tool.id));
    if (tool.target) assert.ok(routes.tools.some(entry => entry.id === tool.id && entry.target === tool.target));
  }
  assert.equal(layout.maximumTools, 4);
});

test('bounded move preserves count and supports either direction', () => {
  const order = ['a', 'b', 'c'];
  for (const [from, to] of [[0, 0], [-1, 0], [0, 3], [1.2, 1], [0, '1']]) {
    assert.equal(layout.move(order, from, to), false);
  }
  assert.deepEqual(order, ['a', 'b', 'c']);
  assert.equal(layout.move(order, 0, 2), true);
  assert.deepEqual(order, ['b', 'c', 'a']);
  assert.equal(layout.move(order, 2, 0), true);
  assert.deepEqual(order, ['a', 'b', 'c']);
});
