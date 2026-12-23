const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const file = (dist, name) => readFileSync(join(__dirname, '..', dist, name), 'utf8');
const url = 'http://127.0.0.1:8443/feed?fixture=1';
const patternFor = dist => dist === 'chrome' ? 'http://127.0.0.1:8443/*' : 'http://127.0.0.1/*';
const copy = value => JSON.parse(JSON.stringify(value));

function fixture(dist, { legacy = false, missing = false } = {}) {
  const firefox = dist === 'firefox';
  const manifest = JSON.parse(file(dist, 'manifest.json'));
  const granted = new Set();
  const requests = [];
  const registrations = new Map();
  const writes = [];
  const stored = {};
  const calls = [];
  let recordedFetch = new Response('fixture');
  let answer = 'yes';

  function event() {
    const listeners = new Set();
    return {
      addListener: fn => listeners.add(fn),
      removeListener: fn => listeners.delete(fn),
      get size() { return listeners.size; },
      dispatch: (...args) => { for (const fn of listeners) fn(...args); }
    };
  }

  const onAdded = event();
  const onRemoved = event();
  const onStorage = event();
  const items = rule => Object.values(rule).flat();
  const has = item => granted.has(item) || (item.includes('://') && granted.has(item.split('://')[0] + '://*/*'));
  function grant(...values) {
    for (const value of values) granted.add(value);
    onAdded.dispatch();
  }
  function revoke(...values) {
    for (const value of values) granted.delete(value);
    onRemoved.dispatch();
  }
  const api = {
    runtime: { getManifest: () => manifest },
    storage: { onChanged: onStorage, local: {
      get: async keys => structuredClone(Object.fromEntries([keys].flat().map(key => [key, stored[key]]))),
      set: async data => { Object.assign(stored, copy(data)); writes.push(copy(data)); }
    } },
    permissions: missing ? undefined : {
      onAdded, onRemoved,
      getAll: async () => ({
        origins: [...granted].filter(value => value.includes('://') || value === '<all_urls>'),
        ...(firefox && !legacy ? { data_collection: [] } : {})
      }),
      contains: async rule => items(rule).every(has),
      request: async rule => {
        requests.push(copy(rule));
        if (answer === 'dismiss') throw new Error('Native prompt dismissed');
        if (answer === 'no') return false;
        const values = items(rule);
        grant(...(answer === 'partial' ? values.slice(0, 1) : values));
        return answer !== 'partial';
      },
      remove: async rule => { revoke(...items(rule)); return true; }
    },
    scripting: missing ? undefined : {
      getRegisteredContentScripts: async () => [...registrations.values()],
      registerContentScripts: async specs => {
        for (const spec of specs) {
          assert.equal(registrations.has(spec.id), false);
          registrations.set(spec.id, copy(spec));
        }
        calls.push('register');
      },
      unregisterContentScripts: async ({ ids }) => {
        for (const id of ids) registrations.delete(id);
        calls.push('unregister');
      },
      executeScript: async options => {
        calls.push(copy(options));
        if (options.target.tabId !== 7) throw new Error('Restricted page');
      }
    }
  };
  function boot() {
    const context = vm.createContext({ chrome: api, browser: firefox ? api : undefined,
      URL, setTimeout, clearTimeout, AbortController, TextDecoder,
      fetch: async (target, options) => {
        calls.push({ target });
        return typeof recordedFetch === 'function' ? recordedFetch(options) : recordedFetch;
      } });
    for (const name of ['url-policy.js', 'permissions.js', 'page-access.js', 'external-services.js'])
      vm.runInContext(file(dist, name), context, { filename: join(__dirname, '..', dist, name) });
    return context;
  }
  return { manifest, stored, writes, calls, requests, registrations, onAdded, onRemoved, boot, grant, revoke,
    setAnswer: next => { answer = next; }, setFetch: next => { recordedFetch = next; } };
}

for (const dist of ['chrome', 'firefox']) {
  const origin = patternFor(dist);
  test(`${dist} required permissions have live callers and no install-wide host or declarative content grant`, () => {
    const { manifest } = fixture(dist);
    assert.deepEqual(Object.keys(manifest).filter(key => ['host_permissions', 'content_scripts', 'externally_connectable'].includes(key)), []);
    const callers = {
      activeTab: /executeScript/, scripting: /executeScript/, storage: /storage\.local/,
      contextMenus: /contextMenus\.onClicked/, alarms: /alarms\.onAlarm/,
      webNavigation: /webNavigation\.getAllFrames/, declarativeNetRequest: /updateSessionRules/
    };
    assert.deepEqual([...manifest.permissions].sort(), Object.keys(callers).sort());
    const packaged = ['permissions.js', 'focus-background.js', 'popup.js', 'background.js']
      .map(name => file(dist, name)).join('\n');
    for (const caller of Object.values(callers)) assert.match(packaged, caller);
    const access = fixture(dist).boot().WGAccess;
    for (const name of ['notifications', 'history', 'cookies']) {
      const required = access.requirement(name, url);
      assert.ok(required.permissions.every(permission => manifest.optional_permissions.includes(permission)));
    }
    const hostKeys = manifest.optional_host_permissions ?? manifest.optional_permissions.filter(key => key.includes('://'));
    assert.deepEqual(hostKeys, copy(access.webSites));
    assert.equal(manifest.version, '4.2.0');
    assert.equal(manifest.content_security_policy.extension_pages, "script-src 'self'; object-src 'self'");
  });

  test(`${dist} request from one feature checks a fresh narrow grant and isolates denial or dismissal`, async () => {
    const f = fixture(dist);
    const { WGAccess: access } = f.boot();
    const mode = await access.dataMode();
    assert.deepEqual(f.requests, []);
    assert.equal(await access.contains('rss', url), false);
    assert.equal(await access.request('rss', url, mode), true);
    assert.deepEqual(f.requests[0], dist === 'firefox'
      ? { origins: [origin], data_collection: ['browsingActivity'] }
      : { origins: [origin] });
    assert.equal(await access.contains('rss', url), true);
    assert.equal(await access.contains('rss', 'https://127.0.0.1/feed'), false);
    assert.equal(await access.contains('rss', 'http://localhost/feed'), false);
    assert.equal(await access.contains('rss', 'http://127.0.0.1:9999/feed'), dist === 'firefox');
    assert.equal(await access.contains('cookies', url), false);
    f.setAnswer('no');
    assert.equal(await access.request('history', undefined, mode), false);
    f.setAnswer('dismiss');
    assert.equal(await access.request('notifications', undefined, mode), false);
    assert.equal(await access.contains('rss', url), true);
    for (const value of [null, 'https://*.example.test', 'file:///fixture', 'http://u:p@127.0.0.1/feed']) {
      assert.equal(await access.request('rss', value, mode), false);
    }
    assert.equal(await access.request('arbitrary', 'https://example.test/', mode), false);
    assert.equal(await access.request('legacyAll', null, mode), false);
    assert.equal(f.requests.length, 3);
    f.setAnswer('yes');
    assert.equal(await access.request('shorten', 'isgd', mode), true);
    assert.deepEqual(f.requests.at(-1).origins, [dist === 'chrome' ? 'https://is.gd:443/*' : 'https://is.gd/*']);
  });

  test(`${dist} partial permission, external revocation and reopened access check return actual browser state`, async () => {
    const f = fixture(dist);
    const cookiePattern = 'http://127.0.0.1/*';
    const { WGAccess: access } = f.boot();
    f.setAnswer('partial');
    assert.equal(await access.request('cookies', url), false);
    assert.equal(await access.contains('cookies', url), false);
    const events = [];
    const unobserve = access.onChange(() => events.push('change'));
    f.grant('cookies');
    assert.equal(await access.contains('cookies', url), true);
    f.revoke(cookiePattern);
    assert.equal(await f.boot().WGAccess.contains('cookies', url), false);
    unobserve();
    f.grant(cookiePattern);
    assert.deepEqual(events, ['change', 'change']);
    assert.equal(await access.contains('cookies', url), true);
    assert.equal(await access.remove('cookies'), true);
    assert.equal(await access.contains('hostGrant', cookiePattern), true);
    assert.equal(await access.contains('cookies', url), false);
  });

  test(`${dist} registration reconciles across background recreation and never activates provider-only access`, async () => {
    const f = fixture(dist);
    const updates = [];
    const update = async ua => { updates.push(ua); };
    let { WGPageAccess: pages } = f.boot();
    f.grant(origin, 'https://is.gd/*');
    await pages.refresh(update);
    assert.deepEqual(f.calls, []);
    assert.deepEqual(f.requests, []);
    f.stored.wgAutomaticPageSites = [origin, 'https://*.fixture.test/*', origin];
    await Promise.all([pages.refresh(update), pages.refresh(update)]);
    assert.deepEqual(f.calls, ['register']);
    assert.deepEqual([...f.registrations.values()][0].matches, [origin]);
    assert.equal([...f.registrations.values()][0].allFrames, true);
    assert.equal([...f.registrations.values()][0].runAt, 'document_start');
    pages = f.boot().WGPageAccess;
    await pages.refresh(update);
    assert.deepEqual(f.calls, ['register']);
    f.revoke(origin);
    await pages.refresh(update);
    assert.deepEqual(f.calls, ['register', 'unregister']);
    assert.deepEqual(f.stored.wgGrantedPageSites.pages, []);
    assert.ok(f.stored.wgAutomaticPageSites.includes(origin));
    f.stored.customUA = 'Synthetic profile';
    f.grant('https://*/*', 'http://*/*');
    await pages.refresh(update);
    assert.equal(updates.at(-1), 'default');
    f.stored.wgUAEnabled = true;
    await pages.refresh(update);
    assert.equal(updates.at(-1), 'Synthetic profile');
    f.revoke('https://*/*');
    await pages.refresh(update);
    assert.equal(updates.at(-1), 'default');
    assert.equal(f.stored.customUA, 'Synthetic profile');
  });

  test(`${dist} upgrade retires the inherited all-URLs grant and keeps specific grants and preferences`, async () => {
    const f = fixture(dist);
    f.stored.customUA = 'Previous profile';
    f.stored.quickNotes = 'Synthetic migration data';
    f.grant(...(dist === 'chrome' ? ['http://*/*','https://*/*'] : ['<all_urls>']), 'http://127.0.0.1/*', 'cookies');
    await f.boot().WGPageAccess.refresh(async ua => assert.equal(ua, 'default'));
    const { WGAccess: access } = f.boot();
    assert.equal(await access.contains('legacyAll'), false);
    assert.equal(await access.contains('ua'), false);
    assert.equal(f.stored.wgPermissionModel, 1);
    assert.equal(await access.contains('cookies', url), true);
    assert.equal(f.stored.customUA, 'Previous profile');
    assert.equal(f.stored.quickNotes, 'Synthetic migration data');
    assert.deepEqual(f.requests, []);
  });

  test(`${dist} restricted pages and unavailable APIs are handled without requesting access`, async () => {
    const active = fixture(dist).boot().WGAccess;
    assert.equal(await active.inject(99), false);
    assert.equal(await active.inject(7, 3), true);
    assert.equal(await active.inject(null), false);
    const f = fixture(dist, { missing: true });
    const { WGAccess: access, WGPageAccess: pages } = f.boot();
    assert.equal(await access.request('notifications'), false);
    assert.equal(await access.contains('history'), false);
    assert.equal(await access.remove('history'), false);
    assert.equal(await access.inject(7), false);
    await pages.refresh(async ua => assert.equal(ua, 'default'));
    assert.deepEqual(f.requests, []);
  });

  test(`${dist} an ongoing provider request stops on revocation and listeners detach`, async () => {
    const f = fixture(dist);
    const { WGExternal: external, WGAccess: access, WGUrls: urls } = f.boot();
    const options = { access: ['rss', url], timeout: 1000, maxBytes: 40 };
    await assert.rejects(external.request(url, urls.feed, options), { code: 'ACCESS_REQUIRED' });
    assert.deepEqual(f.calls, []);
    await access.request('rss', url, await access.dataMode());
    let started;
    const ready = new Promise(resolve => { started = resolve; });
    f.setFetch(({ signal }) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      started();
    }));
    const current = assert.rejects(external.request(url, urls.feed, options), { code: 'CANCELLED' });
    await ready;
    f.revoke('history');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.onRemoved.size, 1);
    f.revoke(origin);
    await current;
    assert.equal(f.onRemoved.size, 0);
    assert.equal(f.onAdded.size, 0);
  });
}

test('Firefox keeps optional data declarations synchronized with supported flows and legacy consent', async () => {
  const origin = patternFor('firefox');
  const native = fixture('firefox');
  const { WGAccess: access } = native.boot();
  assert.deepEqual(native.manifest.browser_specific_settings.gecko.data_collection_permissions,
    { required: ['none'], optional: copy(access.dataTypes) });
  assert.equal(await access.contains('imageSearch'), false);
  await access.request('imageSearch', null, 'native');
  assert.equal(await access.contains('imageSearch'), true);
  assert.deepEqual(native.requests[0], { data_collection: ['websiteContent', 'browsingActivity'] });
  const legacy = fixture('firefox', { legacy: true });
  const { WGAccess: older } = legacy.boot();
  assert.equal(await older.dataMode(), 'legacy');
  assert.equal(await older.request('rss', url, 'legacy'), false);
  assert.equal(await older.contains('imageSearch'), false);
  assert.deepEqual(legacy.requests, []);
  legacy.stored.wgLegacyDataConsent = true;
  assert.equal(await older.request('rss', url, 'legacy-allowed'), true);
  assert.deepEqual(legacy.requests[0], { origins: [origin] });
  legacy.stored.wgLegacyDataConsent = false;
  assert.equal(await older.contains('rss', url), false);
});
