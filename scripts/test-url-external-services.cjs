const assert = require('node:assert/strict');
const { isSharedRuntimeFile, loadBackground, loadShared } = require('../tests/helpers/runtime.cjs');
const { test } = require('node:test');
const vm = require('node:vm');

function fixture(fetch = () => { throw new Error('Unexpected fixture network request'); }) {
  const context = vm.createContext({ AbortController, Blob, TextDecoder, TextEncoder, setTimeout,
    clearTimeout, URL, URLSearchParams, fetch });
  for (const file of ['url-policy.js', 'external-services.js']) loadShared(file, context);
  return { urls: context.WGUrls, external: context.WGExternal, context };
}
const base = 'https://fixture.test/synthetic';
const options = { timeout: 1000, maxBytes: 32 };
const error = code => result => result.code === code;
const videoId = 'AbcDef123_-';
const config = { apiHost: 'youtube-media-downloader.p.rapidapi.com', apiKey: 'fixture-only' };

test('URL001 both packages share the same policy, service helpers and local QR code', () => {
  for (const file of ['url-policy.js', 'external-services.js', 'feed-content.js', 'local-qr.js', 'vendor/qrcode-generator.js']) {
    assert.ok(isSharedRuntimeFile(file), file);
  }
});

test('URL002 valid HTTP, HTTPS, explicit ports, IPv6 and internal resource separation', () => {
  const { urls } = fixture();
  for (const value of ['http://localhost:8765/feed', 'http://[::1]:8000/feed', 'https://fixture.test:8443/x']) {
    assert.equal(urls.web(value).href, value);
    assert.equal(urls.feed(value).href, value);
  }
  assert.equal(urls.feedInput('localhost:8765/feed').href, 'https://localhost:8765/feed');
  assert.equal(urls.web('moz-extension://fixture/popup.html'), null);
  assert.equal(urls.web('chrome-extension://fixture/popup.html'), null);
});

test('URL003 scheme, syntax, credentials and invalid input types are rejected', () => {
  const { urls } = fixture();
  for (const value of [undefined, null, {}, 23, '', 'fixture.test', '//fixture.test', 'https:fixture.test',
    'https:///fixture.test', 'https://', 'https://a b.test/', 'https://test.invalid:/', 'https://test.invalid:99999/',
    'http://u:p@fixture.test/', 'https://@fixture.test/', 'https://fixture.test/a%zz',
    'https://fixture.test/\ntext', 'https://fixture.test\\text', ' https://fixture.test/',
    'javascript:void(0)', 'blob:https://fixture.test/id', 'ftp://fixture.test/', 'file:///tmp/file',
    'data:text/plain,sample', 'about:blank']) {
    assert.equal(urls.web(value), null, String(value));
  }
  assert.equal(urls.feedInput('file:///tmp/feed'), null);
  assert.equal(urls.feedInput('ftp://fixture.test/feed'), null);
});

test('URL004 canonicalizes Unicode hosts and preserves encoded path, query and fragment', () => {
  const { urls } = fixture();
  const url = urls.web('https://bücher.test/a%2Fb%20x?z=%2F&x=a+b&x=c%2bd#q%23');
  assert.equal(url.href, 'https://xn--bcher-kva.test/a%2Fb%20x?z=%2F&x=a+b&x=c%2bd#q%23');
  assert.equal(urls.extracted('../a%2Fb?b=&a=%26#f', 'https://fixture.test/start/path').href,
    'https://fixture.test/a%2Fb?b=&a=%26#f');
  assert.equal(urls.extracted('//fixture.test:8443/rss', base).port, '8443');
  assert.equal(urls.extracted('https:\\fixture.test/path', base), null);
});

test('URL010 clean links lose only tracking parameters and keep the rest as written', () => {
  const { urls } = fixture();
  for (const [input, href, removed] of [
    ['https://example.test/a?utm_source=x&id=1&fbclid=y#part', 'https://example.test/a?id=1#part', 2],
    ['https://example.test/?q=a+b&x=%C3%BC&&sig=a%2Fb%3D', 'https://example.test/?q=a+b&x=%C3%BC&&sig=a%2Fb%3D', 0],
    ['https://example.test/?UTM_Campaign=1&gclid=2&dclid=3', 'https://example.test/', 3],
    ['https://www.youtube.com/watch?v=abc&si=123&t=10', 'https://www.youtube.com/watch?v=abc&t=10', 1],
    ['https://youtu.be/abc?si=123', 'https://youtu.be/abc', 1],
    ['https://x.com/a/status/1?s=20&t=abc', 'https://x.com/a/status/1', 2],
    ['https://example.test/?s=search&t=1&si=2', 'https://example.test/?s=search&t=1&si=2', 0],
    ['https://notyoutube.com/?si=1', 'https://notyoutube.com/?si=1', 0]
  ]) assert.deepEqual({ ...urls.clean(input) }, { href, removed }, input);
  for (const input of ['', 'text', 'javascript:alert(1)', 'https://user:secret@example.test/?utm_source=1']) {
    assert.equal(urls.clean(input), null);
  }
});

test('URL005 operation-specific size limits apply before and after URL normalization', () => {
  const { urls } = fixture();
  assert.equal(urls.shortSource('https://fixture.test/' + 'a'.repeat(2048)), null);
  assert.equal(urls.feed('https://fixture.test/' + 'ä'.repeat(1000)), null);
  assert.equal(urls.download('https://fixture.test/' + 'a'.repeat(6000)).href.length, 6021);
  assert.equal(urls.download('https://fixture.test/' + 'a'.repeat(8192)), null);
});

test('URL006 provider authorization is based on exact normalized origins', () => {
  const { urls } = fixture();
  assert.equal(urls.genius('https://GENIUS.com:443/song')?.href, 'https://genius.com/song');
  for (const url of ['https://sub.genius.com/song', 'https://genius.com:444/song', 'http://genius.com/song',
    'https://genius.com.fixture.test/song', 'https://genius.com./song', 'https://genius.com@fixture.test/song']) {
    assert.equal(urls.genius(url), null, url);
  }
  assert.equal(urls.shortened('https://tinyurl.com/example', 'isgd'), null);
  assert.equal(urls.shortened('https://tinyurl.com/example', 'toString'), null);
});

test('URL007 stored RapidAPI values and endpoint changes require a valid scoped host and path', () => {
  const { urls } = fixture();
  assert.equal(urls.rapidConfig({ ...config, apiHost: config.apiHost.toUpperCase() + ':443' }).origin,
    'https://' + config.apiHost);
  assert.equal(urls.rapidConfig({ ...config, endpoint: '/v2/media%2Fdetails', method: 'POST' }).endpoint,
    '/v2/media%2Fdetails');
  for (const change of [null, { apiHost: '' }, { apiHost: config.apiHost + ':444' }, { apiHost: 'fixture.test' },
    { apiHost: config.apiHost + '.fixture.test' }, { apiHost: 'https://' + config.apiHost }, { apiHost: 'x@' + config.apiHost },
    { endpoint: '//fixture.test/path' }, { endpoint: 'https://fixture.test/path' }, { endpoint: '/v2?q=one' },
    { method: 'PUT' }, { endpoint: 1 }, { apiKey: 'incorrect\nheader' }]) {
    assert.equal(urls.rapidConfig(change ? { ...config, ...change } : null), null);
  }
});

test('URL008 video ID is extracted from supported hosts and paths only', () => {
  const { urls } = fixture();
  assert.equal(urls.youtubeVideo('https://www.youtube.com/watch?other=private&v=' + videoId + '#timestamp'), videoId);
  assert.equal(urls.youtubeVideo('https://youtu.be/' + videoId + '?private=fixture'), videoId);
  assert.equal(urls.youtubeVideo('https://m.youtube.com/shorts/' + videoId), videoId);
  assert.equal(urls.youtubeVideo('https://fixture.test/' + videoId + '?youtube.com'), null);
  assert.equal(urls.youtubeVideo('https://youtube.com/watch?v=' + videoId + '%26extra'), null);
  assert.equal(urls.youtubeVideo('https://youtube.com:8443/watch?v=' + videoId), null);
});

test('NET001 request omits cookies, cache and referrer and fails closed on redirects', async () => {
  let sent = 0;
  const { urls, external } = fixture(async (value, request) => {
    sent++;
    assert.equal(value, base);
    assert.equal(request.credentials, 'omit');
    assert.equal(request.referrerPolicy, 'no-referrer');
    assert.equal(request.redirect, 'error');
    assert.equal(request.cache, 'no-store');
    return new Response('fixture', { headers: { 'content-length': '2' } });
  });
  assert.equal(await external.request(base, urls.web, options), 'fixture');
  await assert.rejects(external.request('file:///fixture', urls.web, options), error('INVALID_DESTINATION'));
  assert.equal(sent, 1);
});

test('NET002 adverse HTTP status and rate limit use fixed diagnostics', async () => {
  for (const [status, code] of [[403, 'HTTP_ERROR'], [503, 'HTTP_ERROR'], [429, 'RATE_LIMITED']]) {
    const { external, urls } = fixture(() => new Response('fixture-provider-message', { status }));
    const result = await external.request(base, urls.web, options).catch(value => value);
    assert.equal(result.code, code);
    assert.doesNotMatch(external.message(result), /fixture|https:/i);
  }
});

test('NET003 offline and Fetch redirect rejection hide source errors', async () => {
  const { external, urls } = fixture(() => { throw new TypeError('synthetic private details'); });
  const result = await external.request(base, urls.web, options).catch(value => value);
  assert.equal(result.code, 'NETWORK_ERROR');
  assert.doesNotMatch(external.message(result), /synthetic private/i);
  const redirected = fixture(() => ({ ok: true, redirected: true, url: 'https://other.test/' }));
  await assert.rejects(redirected.external.request(base, redirected.urls.web, options), error('INVALID_DESTINATION'));
});

test('NET004 header limit and decoded stream limit both apply with inaccurate or missing length', async () => {
  for (const header of [undefined, '1', 'garbage', '1024']) {
    const headers = header === undefined ? undefined : { 'content-length': header };
    const { external, urls } = fixture(() => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(20));
        controller.enqueue(new Uint8Array(20));
        controller.close();
      }
    }), { headers }));
    await assert.rejects(external.request(base, urls.web, options), error('RESPONSE_TOO_LARGE'));
  }
});

test('NET005 timeout remains active while consuming the body', async () => {
  const { external, urls } = fixture((_value, { signal }) => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array([65]));
      signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
    }
  })));
  await assert.rejects(external.request(base, urls.web, { ...options, timeout: 15 }), error('TIMEOUT'));
});

test('NET006 replacement and explicit cancellation abort in-flight requests and exclude obsolete results', async () => {
  const { external, urls } = fixture((_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  const slot = external.requestSlot();
  const old = slot.start();
  const first = assert.rejects(external.request(base, urls.web, { ...options, signal: old }), error('CANCELLED'));
  const latest = slot.start();
  assert.equal(old.aborted, true);
  assert.equal(latest.aborted, false);
  const second = assert.rejects(external.request(base, urls.web, { ...options, signal: latest }), error('CANCELLED'));
  slot.cancel();
  await Promise.all([first, second]);
  await assert.rejects(external.request(base, urls.web, { ...options, signal: latest }), error('CANCELLED'));
});

test('NET007 malformed JSON, missing body and invalid image formats fail with stable errors', async () => {
  for (const [format, response] of [['json', new Response('{no-json')],
    ['text', new Response(null)], ['image', new Response('<svg/>', { headers: { 'content-type': 'image/svg+xml' } })]]) {
    const { external, urls } = fixture(() => response);
    await assert.rejects(external.request(base, urls.web, { ...options, format }), error('INVALID_RESPONSE'));
  }
});

test('NET008 both shorteners preserve the single nested URL and validate responses', async () => {
  const original = 'https://fixture.test/a%2Fb?z=one+two&x=%26#fragment';
  for (const [provider, origin] of [['isgd', 'https://is.gd'], ['tinyurl', 'https://tinyurl.com']]) {
    const fixtureResponse = value => provider === 'isgd' ? JSON.stringify({ shorturl: value }) : value + '\n';
    let next = origin + '/example';
    const { external } = fixture((value, options) => {
      const target = new URL(value);
      assert.equal(target.origin, origin);
      assert.equal(target.searchParams.get('url'), original);
      assert.equal(options.headers, undefined);
      return new Response(fixtureResponse(next));
    });
    assert.equal(await external.shorten(provider, original), next);
    next = origin + '.fixture.test/example';
    await assert.rejects(external.shorten(provider, original), error('INVALID_RESPONSE'));
    next = 'javascript:void(0)';
    await assert.rejects(external.shorten(provider, original), error('INVALID_RESPONSE'));
  }
});

test('NET009 custom RapidAPI credential headers never travel to result URLs or redirects', async () => {
  const calls = [];
  const { external } = fixture(async (value, request) => {
    calls.push([value, request]);
    return new Response(JSON.stringify({
      title: 'Synthetic',
      thumbnail: 'https://img.fixture.test/synthetic',
      formats: [{ mimeType: 'video/mp4', url: 'https://video.fixture.test/a%2Fb?signature=fixture' }],
      audioFormats: [{ url: 'data:text/html,fixture' }]
    }));
  });
  const result = await external.media({ ...config, apiHost: 'custom.p.rapidapi.com', endpoint: '/custom/media',
    method: 'POST' }, videoId);
  assert.equal(calls.length, 1);
  const [[url, request]] = calls;
  assert.equal(url, 'https://custom.p.rapidapi.com/custom/media');
  assert.equal(request.headers['X-RapidAPI-Host'], 'custom.p.rapidapi.com');
  assert.equal(request.headers['X-RapidAPI-Key'], config.apiKey);
  assert.equal(request.credentials, 'omit');
  assert.equal(request.redirect, 'error');
  assert.deepEqual(JSON.parse(request.body), { videoId });
  assert.equal(result.formats[0].url, 'https://video.fixture.test/a%2Fb?signature=fixture');
  assert.equal(result.audioFormats.length, 0);
  await assert.rejects(external.media({ ...config, apiHost: 'fixture.test' }, videoId), error('INVALID_DESTINATION'));
  assert.equal(calls.length, 1);
});

test('NET010 MP3 preset selects the documented ID parameter and validates audio output', async () => {
  const { external } = fixture(value => {
    assert.equal(value, 'https://youtube-mp36.p.rapidapi.com/dl?id=' + videoId);
    return new Response(JSON.stringify({ status: 'ok', link: 'https://media.fixture.test/example.mp3' }));
  });
  const result = await external.media({ ...config, apiHost: 'youtube-mp36.p.rapidapi.com' }, videoId);
  assert.equal(result.audioFormats[0].url, 'https://media.fixture.test/example.mp3');
  assert.equal(result.formats.length, 0);
});

test('NET011 invalid provider success objects and unsafe media URLs are rejected', async () => {
  for (const body of ['null', '[]', '{}', '{"formats":"fixture"}',
    '{"formats":[{"url":"https://user@fixture.test/","mimeType":"video/mp4"}]}']) {
    const { external } = fixture(() => new Response(body));
    await assert.rejects(external.media(config, videoId), error('INVALID_RESPONSE'));
  }
});

test('QR001 local encoder renders bytes with quiet zones and rejects oversized UTF-8 input', () => {
  const { context } = fixture();
  const rectangles = [];
  const drawing = { fillRect(...args) { rectangles.push([this.fillStyle, ...args]); } };
  context.document = { createElement: () => ({ setAttribute() {}, getContext: () => drawing }) };
  for (const file of ['vendor/qrcode-generator.js', 'local-qr.js']) loadShared(file, context);
  assert.equal(context.WGQR.render('https://fixture.test/?query=synthetic#fragment').width, 400);
  assert.deepEqual(rectangles[0], ['#fff', 0, 0, 400, 400]);
  assert.ok(rectangles.slice(1).every(([, x, y, width]) => x >= width * 4 && y >= width * 4));
  assert.throws(() => context.WGQR.render('é'.repeat(1500)), /too long/);
  assert.throws(() => context.WGQR.render(''), /Enter text/);
  assert.equal(context.WGQR.render('a'.repeat(2953)).width, 400);
});

test('URL009 reverse image actions use fixed destinations and disclose only the selected web image', async () => {
  const { context } = fixture();
  const menus = [];
  const tabs = [];
  let clicked;
  const installed = [];
  const api = {
    runtime: {
      getURL: path => 'chrome-extension://fixture/' + path,
      onInstalled: { addListener: listener => installed.push(listener) },
      onMessage: { addListener() {} }
    },
    contextMenus: {
      removeAll: callback => { callback(); },
      create: menu => menus.push(menu),
      onClicked: { addListener: listener => { clicked = listener; } }
    },
    storage: { local: { get: async () => ({}), set: async () => {} } },
    tabs: { create: details => { tabs.push(details); return Promise.resolve(); } }
  };
  context.chrome = api;
  loadBackground('chrome', context, file => {
    if (file !== 'focus-background.js') loadShared(file, context);
  });
  for (const listener of installed) listener();
  const destinations = {
    google: ['lens.google.com', 'url'], bing: ['www.bing.com', 'imgurl'],
    yandex: ['yandex.com', 'url'], tineye: ['tineye.com', 'url'],
    baidu: ['graph.baidu.com', 'image']
  };
  const img = 'https://fixture.test/a%2Fb.png?signature=a%2Bb';
  for (const [id, [host, parameter]] of Object.entries(destinations)) {
    assert.match(menus.find(menu => menu.id === id).title, /^Send image URL to /);
    await clicked({ menuItemId: id, srcUrl: img + '#local-fragment', pageUrl: 'https://irrelevant.test/' });
    const result = new URL(tabs.at(-1).url);
    assert.equal(result.hostname, host);
    assert.equal(result.searchParams.get(parameter), img);
    assert.doesNotMatch(result.href, /irrelevant/);
  }
  for (const srcUrl of ['blob:https://fixture.test/id', 'https://one:two@fixture.test/a.png', 'data:image/png,a']) {
    await clicked({ menuItemId: 'google', srcUrl });
  }
  await clicked({ menuItemId: 'toString', srcUrl: img });
  assert.equal(tabs.length, Object.keys(destinations).length);
});
