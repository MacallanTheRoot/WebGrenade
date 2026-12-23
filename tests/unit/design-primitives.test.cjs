const assert = require('node:assert/strict');
const test = require('node:test');
const { normalizeProgress, setRulerProgress } = require('../../src/shared/design-primitives.js');

test('Focus ruler keeps normalized values and clamps at both endpoints', () => {
  for (const progress of [0, .01, .25, .5, .75, .99, 1]) {
    assert.equal(normalizeProgress(progress), progress);
  }
  assert.equal(normalizeProgress(-.3), 0);
  assert.equal(normalizeProgress(1.6), 1);
});

test('Focus ruler defaults to zero for non-numeric and non-finite input', () => {
  for (const invalid of [NaN, Infinity, -Infinity, null, undefined, '0.5', {}]) {
    assert.equal(normalizeProgress(invalid), 0);
  }
});

test('Focus ruler keeps semantic progress and visual fill in sync', () => {
  const properties = new Map();
  const native = {};
  const ruler = {
    style: { setProperty: (name, value) => properties.set(name, value) },
    querySelector: (selector) => {
      assert.equal(selector, 'progress');
      return native;
    },
  };
  for (const [input, percentage] of [[.25, 25], [3, 100], [NaN, 0]]) {
    setRulerProgress(ruler, input);
    assert.equal(native.value, percentage / 100);
    assert.equal(properties.get('--wg-progress'), String(percentage / 100));
  }
});
