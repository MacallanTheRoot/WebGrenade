const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const origin = new URL(process.env.WG_FIXTURE_ORIGIN);
assert.equal(origin.hostname, '127.0.0.1', 'This suite only accepts a numeric loopback fixture');
assert.equal(origin.protocol, 'http:');

const filename = resolve(__dirname, '../../src/shared/external-services.js');
const context = vm.createContext({ AbortController, TextDecoder, setTimeout, clearTimeout, fetch });
vm.runInContext(readFileSync(filename, 'utf8'), context, { filename });

function request(path, overrides = {}) {
  return context.WGExternal.request(new URL(path, origin).href, value => {
    const url = new URL(value);
    return url.origin === origin.origin ? url : null;
  }, { maxBytes: 1024, timeout: 1000, format: 'json', ...overrides });
}

test('real loopback HTTP returns JSON and rejects malformed or rate-limited responses', async () => {
  assert.equal((await request('/provider')).url, 'https://example.invalid/fixture');
  await assert.rejects(request('/invalid'), { code: 'INVALID_RESPONSE' });
  await assert.rejects(request('/limited'), { code: 'RATE_LIMITED' });
});

test('real Fetch rejects redirect, enforces size and bounds delayed input', async () => {
  await assert.rejects(request('/redirect'), { code: 'NETWORK_ERROR' });
  await assert.rejects(request('/oversized'), { code: 'RESPONSE_TOO_LARGE' });
  await assert.rejects(request('/delay', { timeout: 150 }), { code: 'TIMEOUT' });
});
