const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const url = 'http://fixture.test/example';
const cookie = { url, name: 'synthetic', value: 'fixture-only' };
const validBackground = [
  { action: 'getCookies', url },
  { action: 'setCookie', cookie },
  { action: 'deleteCookie', url, name: cookie.name },
  { action: 'deleteAllCookies', url },
  { action: 'setUserAgent', ua: 'Synthetic test agent' },
  { action: 'nukeHistory', query: 'fixture.test' },
  { action: 'fetchRSS', url },
  { action: 'fetchHTML', url },
  { action: 'searchGenius', query: 'Synthetic fixture' },
  { action: 'fetchGeniusLyricsPage', url: 'https://genius.com/synthetic-lyrics' },
  { action: 'cancelExternalRequest', group: 'rss' },
  { action: 'focusTimerCommand', command: 'getState' },
  { action: 'getAccessState' },
  { action: 'captureTab', tabId: 1 }
];
const validContent = [
  { action: 'enableDarkMode' }, { action: 'disableDarkMode' },
  { action: 'setVolume', level: 0 }, { action: 'resetVolume', level: 100 },
  { action: 'enablePopupBlocker' }, { action: 'disablePopupBlocker' },
  { action: 'sniffVideos' }, { action: 'getMediaMeta' },
  { action: 'setUA', ua: 'default' }, { action: 'stopEyedropperPolyfill' },
  { action: 'fillFakeData' }
];

function fixture(distribution = 'chrome') {
  const gecko = distribution === 'firefox';
  const root = gecko ? 'moz-extension://test-fixture-uuid/' : 'chrome-extension://testfixture/';
  const id = gecko ? 'wg@example.invalid' : 'testfixture';
  const popup = { id, url: root + 'popup.html', origin: root.slice(0, -1) };
  const content = { id, url, tab: { id: 1 }, frameId: 0, origin: 'http://fixture.test' };
  const background = { id, url: root + (gecko ? '_generated_background_page.html' : 'background.js') };
  const storage = { wgPermissionModel: 1, wgGrantedPageSites: { pages: [], ua: "" } };
  let userAgentRule;
  const writes = [];
  const calls = [];
  const log = [];
  let listener;

  function traced(name, implementation = () => {}) {
    return async (...args) => {
      calls.push([name, ...structuredClone(args)]);
      return implementation(...args);
    };
  }

  const api = {
    contextMenus: { onClicked: { addListener() {} } },
    runtime: {
      id, getURL: path => root + path,
      getManifest: () => gecko ? { browser_specific_settings: { gecko: {} } } : {},
      onInstalled: { addListener() {} },
      onMessage: { addListener(fn) { assert.equal(listener, undefined); listener = fn; } }
    },
    permissions: {
      contains: async () => true,
      getAll: async () => ({ data_collection: [] })
    },
    scripting: { executeScript: traced('scripting.executeScript') },
    history: {
      search: traced('history.search', () => [{ url }, { url: 'http://other.test/' }]),
      deleteUrl: traced('history.deleteUrl')
    },
    cookies: {
      getAll: traced('cookies.getAll', () => [cookie]),
      set: traced('cookies.set', details => details),
      remove: traced('cookies.remove', details => details)
    },
    tabs: {
      create: traced('tabs.create', () => ({ id: 2 })),
      query: traced('tabs.query', () => [{ id: 1, windowId: 1, url }]),
      captureVisibleTab: traced('tabs.captureVisibleTab', () => 'data:image/png;base64,AA=='),
      sendMessage: traced('tabs.sendMessage', () => ({ success: true, color: '#123456' }))
    },
    storage: { local: {
      get: key => Array.isArray(key)
        ? Promise.resolve(structuredClone(Object.fromEntries(key.map(name => [name, storage[name]]))))
        : traced('storage.get', name => ({ [name]: storage[name] }))(key),
      set: traced('storage.set', changes => {
        writes.push(changes);
        Object.assign(storage, changes);
      })
    } },
    declarativeNetRequest: {
      getDynamicRules: async () => userAgentRule ? [userAgentRule] : [],
      updateDynamicRules: traced('dnr.updateDynamicRules', changes => { userAgentRule = changes.addRules[0]; })
    }
  };
  if (gecko) api.tabs.captureTab = traced('tabs.captureTab', () => 'data:image/png;base64,AA==');
  const context = vm.createContext({
    chrome: api, browser: gecko ? api : undefined,
    URL, AbortController, TextDecoder, setTimeout, clearTimeout,
    console: Object.fromEntries(['log', 'info', 'warn', 'error'].map(level => [level, (...args) => log.push(args)])),
    fetch: traced('fetch', url => new Response(new URL(url).pathname === '/api/search/multi'
      ? JSON.stringify({ response: { sections: [{ hits: [{ type: 'song', result: { url: 'https://genius.com/synthetic' } }] }] } })
      : 'synthetic response'))
  });
  function load(name) {
    vm.runInContext(readFileSync(join(__dirname, '..', distribution, name), 'utf8'), context, { filename: join(__dirname, '..', distribution, name) });
  }
  function stubFocus() {
    context.wgFocusCommand = traced('focus.command', () => ({ success: true, state: { status: 'idle' }, sites: [] }));
  }
  context.importScripts = (...names) => names.forEach(name => name === 'focus-background.js' ? stubFocus() : load(name));
  if (gecko) {
    load('url-policy.js');
    load('permissions.js');
    load('page-access.js');
    load('external-services.js');
    load('messaging.js');
    stubFocus();
  }
  load('background.js');
  function copy(message) {
    return vm.runInContext(`JSON.parse(${JSON.stringify(JSON.stringify(message))})`, context);
  }
  function start(message, sender = popup, alreadyCopied = false) {
    let done;
    const responses = [];
    const completed = new Promise(resolve => { done = resolve; });
    const keepOpen = listener(alreadyCopied ? message : copy(message), sender, response => {
      responses.push(structuredClone(response));
      done(responses[0]);
    });
    return { keepOpen, responses, completed };
  }
  const validation = (route, request, sender) =>
    context.WGMessages.validate(context.WGMessages[route], copy(request), sender);
  return {
    api, popup, content, background, calls, writes, storage, log, context, validation, start,
    send: (message, sender) => start(message, sender).completed
  };
}

async function rejects(f, message, code, sender) {
  const response = await f.send(message, sender);
  assert.deepEqual(Object.keys(response).sort(), ['code', 'error', 'success']);
  assert.equal(response.success, false);
  assert.equal(response.code, code);
  assert.equal(typeof response.error, 'string');
}

test('M01 supported action reaches its intended API', async () => {
  const f = fixture();
  assert.deepEqual((await f.send({ action: 'getCookies', url })).cookies, [cookie]);
  assert.equal(f.calls[0][0], 'cookies.getAll');
});

test('M02 an unknown action returns an explicit error', async () => {
  await rejects(fixture(), { action: 'unregistered' }, 'UNSUPPORTED_ACTION');
});

test('M03 null is rejected synchronously', async () => {
  const call = fixture().start(null);
  assert.equal(call.keepOpen, false);
  assert.equal((await call.completed).code, 'INVALID_MESSAGE');
});

test('M04 invalid envelopes and nested records are rejected', async () => {
  const f = fixture();
  for (const request of [[], 'getCookies', 42, {}, { action: {} }]) await rejects(f, request, 'INVALID_MESSAGE');
  await rejects(f, { action: 'setCookie', cookie: [] }, 'INVALID_PAYLOAD');
  await rejects(f, { action: 'getCookies', url, extra: true }, 'INVALID_PAYLOAD');
});

test('M05 required fields are enforced', async () => {
  const f = fixture();
  await rejects(f, { action: 'getCookies' }, 'INVALID_PAYLOAD');
  await rejects(f, { action: 'setCookie', cookie: { url, name: cookie.name } }, 'INVALID_PAYLOAD');
});

test('M06 fields require actual strings and booleans', async () => {
  const f = fixture();
  await rejects(f, { action: 'setCookie', cookie: { ...cookie, secure: 'true' } }, 'INVALID_PAYLOAD');
  await rejects(f, { action: 'nukeHistory', query: 123 }, 'INVALID_PAYLOAD');
});

test('M07 numeric bounds and finiteness apply to both transports', async () => {
  const f = fixture();
  for (const expression of ['NaN', 'Infinity', '-1', '1.5', '2147483648']) {
    const request = vm.runInContext(`({action:'captureTab',tabId:${expression}})`, f.context);
    assert.equal((await f.start(request, f.popup, true).completed).code, 'INVALID_PAYLOAD');
  }
  for (const level of [-1, 501, null]) {
    assert.equal(f.validation('toContent', { action: 'setVolume', level }, f.popup).error.code, 'INVALID_PAYLOAD');
  }
});

test('M08 oversize strings and unsupported collections are rejected', async () => {
  const f = fixture();
  await rejects(f, { action: 'setUserAgent', ua: 'a'.repeat(1025) }, 'INVALID_PAYLOAD');
  await rejects(f, { action: 'focusTimerCommand', command: 'saveSites', payload: { sites: 'a'.repeat(65_537) } }, 'INVALID_PAYLOAD');
  await rejects(f, { action: 'setCookie', cookie: { ...cookie, value: 'x'.repeat(4097) } }, 'INVALID_PAYLOAD');
  await rejects(f, { action: 'focusTimerCommand', command: 'saveSites', payload: { sites: [] } }, 'INVALID_PAYLOAD');
});

test('M09 action-specific enumerations are enforced', async () => {
  const f = fixture();
  await rejects(f, { action: 'setCookie', cookie: { ...cookie, sameSite: 'other' } }, 'INVALID_PAYLOAD');
  await rejects(f, { action: 'focusTimerCommand', command: 'other' }, 'INVALID_PAYLOAD');
});

test('M10 sender ID, document and frame are each checked', async () => {
  const f = fixture();
  for (const sender of [
    {},
    { ...f.popup, id: 'different' },
    { ...f.popup, url: f.popup.url.replace('popup.html', 'other.html') },
    { ...f.popup, frameId: 1 },
    { ...f.popup, origin: 'null' },
    { ...f.content, frameId: undefined }
  ]) await rejects(f, { action: 'getCookies', url }, 'UNAUTHORIZED_SENDER', sender);
});

test('M11 popup can change its User-Agent rule', async () => {
  const f = fixture();
  assert.equal((await f.send({ action: 'setUserAgent', ua: 'Synthetic' })).success, true);
  assert.equal(f.calls.find(([name]) => name === 'dnr.updateDynamicRules')[1].addRules[0].id, 2001);
});

test('M12 native options routes to the exact Settings UI document', async () => {
  const f = fixture('firefox');
  const options = { ...f.popup, url: f.popup.url.replace('popup.html', 'options.html') };
  const request = { action: 'setUserAgent', ua: 'default' };
  await rejects(f, request, 'UNAUTHORIZED_SENDER', options);
  assert.equal((await f.send(request, { ...f.popup, url: f.popup.url + '?view=full&module=settings' })).success, true);
  assert.equal(f.calls.some(([name]) => name === 'dnr.updateDynamicRules'), false);
});

test('M13 authenticated content reporting derives the domain from browser metadata', async () => {
  const f = fixture();
  assert.equal((await f.send({ action: 'incrementBlockedCount' }, f.content)).count, 1);
  assert.equal(f.storage.blockedCounts['fixture.test'], 1);
  await rejects(f, { action: 'incrementBlockedCount', domain: 'other.test' }, 'INVALID_PAYLOAD', f.content);
});

test('M14 content cannot invoke any of the popup background actions', async () => {
  const f = fixture();
  for (const request of validBackground) await rejects(f, request, 'UNAUTHORIZED_SENDER', f.content);
  await rejects(f, { action: 'open_allowed_popup', url }, 'UNAUTHORIZED_SENDER');
  assert.deepEqual(f.calls, []);
});

test('M15 rejected requests produce no browser call or storage write', async () => {
  const f = fixture();
  await rejects(f, { action: 'open_allowed_popup', url: '' }, 'INVALID_PAYLOAD', f.content);
  await rejects(f, { action: 'setUserAgent', ua: '' }, 'INVALID_PAYLOAD');
  await rejects(f, { action: 'focusTimerCommand', command: 'start', payload: { focusMinutes: 121 } }, 'INVALID_PAYLOAD');
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.writes, []);
});

test('M16 empty history deletion does not even search history', async () => {
  const f = fixture();
  for (const request of [{ action: 'nukeHistory' }, { action: 'nukeHistory', query: '' }, { action: 'nukeHistory', query: ' \t ' }]) {
    await rejects(f, request, 'INVALID_PAYLOAD');
  }
  assert.deepEqual(f.calls, []);
  assert.equal((await f.send({ action: 'nukeHistory', query: 'FIXTURE.TEST' })).count, 1);
  assert.deepEqual(f.calls.filter(([name]) => name === 'history.deleteUrl'), [['history.deleteUrl', { url }]]);
});

test('M17 worker errors and validation failures share a stable envelope', async () => {
  const f = fixture();
  f.api.cookies.getAll = async () => { throw new Error('synthetic diagnostic value'); };
  const expected = { success: false, code: 'OPERATION_FAILED', error: 'The extension could not complete the action.' };
  assert.deepEqual(await f.send({ action: 'getCookies', url }), expected);
  await rejects(f, null, 'INVALID_MESSAGE');
});

test('M18 background listener keeps the asynchronous response channel open', async () => {
  const f = fixture();
  let complete;
  f.api.cookies.getAll = () => new Promise(resolve => { complete = resolve; });
  const call = f.start({ action: 'getCookies', url });
  assert.equal(call.keepOpen, true);
  assert.equal(call.responses.length, 0);
  await new Promise(resolve => setImmediate(resolve));
  complete([]);
  assert.deepEqual(await call.completed, { cookies: [] });
});

test('M19 one listener and exactly one response per request', async () => {
  const f = fixture();
  const cases = [f.start({ action: 'deleteAllCookies', url }), f.start({ action: 'missing' })];
  for (const call of cases) await call.completed;
  await new Promise(resolve => setImmediate(resolve));
  for (const call of cases) assert.equal(call.responses.length, 1);
});

test('M20 diagnostic errors and request values stay out of message logs', async () => {
  const f = fixture();
  const marker = 'synthetic diagnostic sentinel';
  f.api.cookies.set = () => { throw new Error(marker); };
  const fail = await f.send({ action: 'setCookie', cookie: { ...cookie, value: marker } });
  assert.ok(!JSON.stringify(fail).includes(marker));
  await f.send({ action: 'open_allowed_popup', url }, f.content);
  assert.deepEqual(f.log, []);
});

for (const [id, distribution] of [['M21', 'chrome'], ['M22', 'firefox']]) {
  test(`${id} ${distribution} build preserves valid response contracts`, async () => {
    const f = fixture(distribution);
    for (const request of validBackground) {
      const response = await f.send(request);
      assert.ok(response && !response.error, request.action);
      if (request.action === 'captureTab') {
        assert.equal(response.color, '#123456');
        const transfer = f.calls.find(([name]) => name === 'tabs.sendMessage');
        assert.deepEqual(transfer[3], { frameId: 0 });
      }
    }
    const approved = await f.send({ action: 'open_allowed_popup', url }, f.content);
    assert.equal(approved.success, true);
    assert.ok(approved.expiresAt > Date.now());
  });
}

test('M23 Focus validates its six commands before handing off', async () => {
  const f = fixture();
  const commands = [
    ['start', { focusMinutes: 1, breakMinutes: 60 }], ['pause'], ['resume'], ['reset'],
    ['getState'], ['saveSites', { sites: 'fixture.test' }]
  ];
  for (const [command, payload] of commands) {
    assert.equal((await f.send({ action: 'focusTimerCommand', command, payload })).success, true);
  }
  await rejects(f, { action: 'focusTimerCommand', command: 'reset', payload: {} }, 'INVALID_PAYLOAD');
  assert.equal(f.calls.filter(([name]) => name === 'focus.command').length, commands.length);
});

test('M24 Firefox tab-hosted popup and Chromium worker metadata are supported', () => {
  for (const distribution of ['chrome', 'firefox']) {
    const f = fixture(distribution);
    const popupInTab = { id: f.popup.id, url: f.popup.url, tab: { id: 5 }, frameId: 0 };
    assert.equal(f.validation('toBackground', { action: 'getCookies', url }, popupInTab).context.kind, 'popup');
    const fill = { action: 'fillFakeData' };
    assert.equal(f.validation('toContent', fill, f.background).context.kind, 'background');
    const withoutUrl = f.validation('toContent', fill, { id: f.popup.id });
    if (distribution === 'chrome') assert.equal(withoutUrl.context.kind, 'background');
    else assert.equal(withoutUrl.error.code, 'UNAUTHORIZED_SENDER');
  }
});

test('M25 all existing valid content calls and the limited page notice are recognized', () => {
  const f = fixture();
  for (const request of validContent) assert.ok(f.validation('toContent', request, f.popup).context, request.action);
  const request = { action: 'startEyedropperPolyfill', dataUrl: 'data:image/png;base64,AA==' };
  assert.ok(f.validation('toContent', request, f.background).context);
  assert.equal(f.validation('toContent', request, f.popup).error.code, 'UNAUTHORIZED_SENDER');
  const window = {};
  const notice = { type: '__wgPopupBlocked', target: window, detail: 'http://fixture.test/' };
  const validate = f.context.WGMessages.pagePopupNotice;
  assert.equal(validate(notice, window).url, 'http://fixture.test/');
  assert.equal(validate({ ...notice, target: {} }, window), null);
  assert.equal(validate({ ...notice, type: 'other' }, window), null);
  assert.equal(validate({ ...notice, detail: { url } }, window), null);
});
