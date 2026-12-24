#!/usr/bin/env node
// Page tools against a local page. A copied manifest grants site access in place of the toolbar gesture.
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { cp, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { chromium } = require('playwright');

const feed = `<rss><channel><title>Feed</title>
  <item><title>Markup</title><link>https://example.test/a</link><description>&lt;p&gt;First &lt;b&gt;bo&lt;/b&gt;ld&lt;/p&gt;&lt;p&gt;Second&lt;/p&gt;&lt;script&gt;bad()&lt;/script&gt;</description></item>
  <item><title>Image</title><link>https://example.test/b</link><description>&lt;img src="x.png" title="Image text"&gt;</description></item>
  <item><title>Plain</title><link>https://example.test/c</link><description>2 plus 2</description></item></channel></rss>`;

async function main() {
  const work = await mkdtemp(join(tmpdir(), 'wg-page-tools-'));
  const extension = join(work, 'extension');
  await cp(resolve(process.argv[2]), extension, { recursive: true });
  const manifest = JSON.parse(await readFile(join(extension, 'manifest.json'), 'utf8'));
  manifest.host_permissions = manifest.optional_host_permissions;
  manifest.permissions.push(...manifest.optional_permissions);
  delete manifest.optional_host_permissions;
  delete manifest.optional_permissions;
  await writeFile(join(extension, 'manifest.json'), JSON.stringify(manifest));
  const adRequests = [];
  const server = createServer((request, response) => {
    if (request.url === '/banner.js') {
      adRequests.push(request.headers.host);
      return response.end('');
    }
    response.setHeader('Content-Type', request.url === '/feed' ? 'application/rss+xml' : 'text/html');
    response.end(request.url === '/feed' ? feed : `<!doctype html><title>Page</title>
      <body style="user-select:none" oncontextmenu="return false"><p id="text">Text</p><audio></audio>
      <div class="thread-list">Kept</div><div class="box ad-slot">Ad</div></body>`);
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  let context;
  try {
    async function launch() {
      context = await chromium.launchPersistentContext(join(work, 'profile'), { channel: 'chromium',
        args: [`--load-extension=${extension}`, `--disable-extensions-except=${extension}`,
          '--host-resolver-rules=MAP *.doubleclick.net 127.0.0.1, MAP static.test 127.0.0.1'] });
      context.setDefaultTimeout(5000);
      return context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    }
    let worker = await launch();
    const root = new URL('popup.html', worker.url()).href;
    const site = await context.newPage();
    await site.goto(origin);
    const tab = await worker.evaluate(async url => (await chrome.tabs.query({})).find(tab => tab.url?.startsWith(url)).id, origin);
    // A saved preference must not claim that a page without the tool runs it.
    await worker.evaluate(host => chrome.storage.local.set({ darkModeEnabled: true, popupBlockerEnabled: true,
      volumeBoosterEnabled: true, blockedCounts: { [host]: 7 } }), '127.0.0.1');

    async function dashboard(source, route) {
      const page = await context.newPage();
      await page.goto(`${root}?view=full&module=${route}${source}`);
      await page.locator('#wg-workspace[data-ready]').waitFor();
      return page;
    }
    const click = (page, id) => page.locator('#' + id).evaluate(element => element.click());
    const checked = (page, id, value) => page.waitForFunction(([id, value]) => {
      const input = document.getElementById(id);
      return !input.disabled && input.checked === value;
    }, [id, value]);
    const display = selector => site.locator(selector).evaluate(element => getComputedStyle(element).display);
    const blocksMenu = () => site.locator('#text').evaluate(element =>
      !element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));

    const page = await dashboard(`#tab=${tab}`, 'utils');
    for (const id of ['toggle-dark-mode', 'toggle-popup-killer', 'toggle-right-click', 'toggle-page-cleaner']) await checked(page, id, false);
    assert.equal(await page.locator('#blocked-count-badge').textContent(), '7');
    assert.equal(await page.locator('.module-content.active [data-page-note]').isVisible(), false);
    console.log('PASS switches show what runs on the source page');

    await click(page, 'toggle-dark-mode');
    await site.locator('#wg-dark-mode').waitFor({ state: 'attached' });
    await checked(page, 'toggle-dark-mode', true);
    await click(page, 'toggle-page-cleaner');
    await site.waitForFunction(() => getComputedStyle(document.querySelector('.ad-slot')).display === 'none');
    assert.equal(await display('.thread-list'), 'block');
    assert.equal(await blocksMenu(), true);
    await click(page, 'toggle-right-click');
    await page.getByText('Right Click Unlocker on for this page').waitFor();
    assert.equal(await blocksMenu(), false);
    await page.reload();
    for (const id of ['toggle-dark-mode', 'toggle-page-cleaner', 'toggle-right-click']) await checked(page, id, true);
    await click(page, 'toggle-page-cleaner');
    await click(page, 'toggle-right-click');
    await page.getByText('Right Click Unlocker off for this page').waitFor();
    assert.equal(await blocksMenu(), true);
    assert.equal(await display('.ad-slot'), 'block');
    console.log('PASS page tools turn on and off and survive a dashboard reload');

    await click(page, 'pip-mode-btn');
    await page.getByText('No video found on this page').waitFor();
    await page.locator('[data-route="media"]').first().evaluate(element => element.click());
    await checked(page, 'toggle-volume-booster', false);
    await click(page, 'toggle-volume-booster');
    await checked(page, 'toggle-volume-booster', true);
    await page.getByText('Playing at 100% on this page').waitFor();
    await site.reload();
    await checked(page, 'toggle-volume-booster', false);
    console.log('PASS volume follows the page and Picture-in-Picture reports its result');

    const volumeSites = async () => (await worker.evaluate(() => chrome.storage.local.get('volumeSites'))).volumeSites;
    await page.locator('#volume-boost-slider').fill('180');
    await checked(page, 'toggle-volume-booster', true);
    assert.deepEqual(await volumeSites(), { '127.0.0.1': 180 });
    await site.reload();
    await page.getByText('Saved for 127.0.0.1. Turn on to use it.').waitFor();
    assert.equal(await page.locator('#volume-boost-slider').inputValue(), '180');
    const pageVolume = () => worker.evaluate(async tabId => (await chrome.scripting.executeScript({ target: { tabId },
      func: () => globalThis.wgPageState?.().volume ?? null }))[0].result, tab);
    const automatic = pages => worker.evaluate(async pages => {
      await chrome.storage.local.set({ wgAutomaticPageSites: pages });
      while (Boolean((await chrome.scripting.getRegisteredContentScripts()).length) !== Boolean(pages.length)) {
        await new Promise(done => setTimeout(done, 20));
      }
    }, pages);
    await automatic(['http://*/*']);
    await site.reload();
    await checked(page, 'toggle-volume-booster', true);
    assert.equal(await pageVolume(), 180);
    await site.goto(origin.replace('127.0.0.1', 'static.test'));
    assert.equal(await pageVolume(), null);
    await site.goto(origin);
    await checked(page, 'toggle-volume-booster', true);
    await click(page, 'toggle-volume-booster');
    await page.getByText('Volume booster off').waitFor();
    assert.deepEqual(await volumeSites(), {});
    await site.reload();
    await checked(page, 'toggle-volume-booster', false);
    assert.equal(await pageVolume(), null);
    await automatic([]);
    await site.reload();
    console.log('PASS each site keeps its volume until the booster is turned off');

    const speedSites = async () => (await worker.evaluate(() => chrome.storage.local.get('speedSites'))).speedSites;
    const rates = () => site.evaluate(() => [...document.querySelectorAll('audio')].map(media => media.playbackRate));
    await checked(page, 'toggle-speed', false);
    await page.locator('#speed-slider').fill('2');
    await checked(page, 'toggle-speed', true);
    await page.getByText('Playing at 2× on this page').waitFor();
    assert.deepEqual([await rates(), await speedSites()], [[2], { '127.0.0.1': 2 }]);
    // New media starts at the chosen speed. A speed chosen in the player afterwards stays.
    assert.deepEqual(await site.evaluate(async () => {
      // Twenty seconds of silence as a WAV file.
      const wav = new DataView(new ArrayBuffer(44 + 160_000));
      const text = (offset, value) => [...value].forEach((letter, index) => wav.setUint8(offset + index, letter.charCodeAt()));
      text(0, 'RIFF'); wav.setUint32(4, 36 + 160_000, true); text(8, 'WAVEfmt '); wav.setUint32(16, 16, true);
      wav.setUint16(20, 1, true); wav.setUint16(22, 1, true); wav.setUint32(24, 8000, true); wav.setUint32(28, 8000, true);
      wav.setUint16(32, 1, true); wav.setUint16(34, 8, true); text(36, 'data'); wav.setUint32(40, 160_000, true);
      const media = document.createElement('audio');
      media.muted = true;
      media.src = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
      document.body.append(media);
      const next = type => new Promise(done => media.addEventListener(type, done, { once: true }));
      const playing = next('playing');
      await media.play();
      await playing;
      const first = media.playbackRate;
      media.playbackRate = 1.25;
      media.pause();
      const again = next('playing');
      await media.play();
      await again;
      const kept = media.playbackRate;
      media.remove();
      return [first, kept];
    }), [2, 1.25]);
    await site.reload();
    await page.getByText('Saved for 127.0.0.1. Turn on to use it.').first().waitFor();
    assert.equal(await page.locator('#speed-slider').inputValue(), '2');
    await automatic(['http://*/*']);
    await site.reload();
    await checked(page, 'toggle-speed', true);
    await click(page, 'toggle-speed');
    await page.getByText('Video speed off').waitFor();
    assert.deepEqual([await rates(), await speedSites()], [[1], {}]);
    await automatic([]);
    await site.reload();
    console.log('PASS video speed applies to new media, stays per site and turns off');

    const links = await dashboard(`#tab=${tab}`, 'link');
    await links.evaluate(() => { navigator.clipboard.writeText = async text => { window.copied = text; }; });
    await links.locator('#current-url').fill('https://example.test/a?utm_source=x&id=7&fbclid=y#top');
    await click(links, 'clean-link-btn');
    await links.getByText('Clean link copied. Removed 2 tracking parameters.').waitFor();
    assert.deepEqual([await links.evaluate(() => window.copied), await links.locator('#current-url').inputValue()],
      ['https://example.test/a?id=7#top', 'https://example.test/a?id=7#top']);
    await links.locator('#current-url').fill('not a link');
    await click(links, 'clean-link-btn');
    await links.getByText('Enter an HTTP or HTTPS URL.').waitFor();
    await links.close();
    console.log('PASS clean links lose their tracking parameters before copying');

    const keys = await dashboard(`#tab=${tab}`, 'settings');
    await keys.locator('#shortcut-list li').nth(3).waitFor();
    assert.equal(await keys.locator('#shortcut-list kbd').count(), 4);
    const shortcutsPage = context.waitForEvent('page');
    await click(keys, 'edit-shortcuts-btn');
    await (await shortcutsPage).waitForURL('chrome://extensions/shortcuts');
    await (await shortcutsPage).close();
    await keys.close();
    await site.bringToFront();
    const shortcut = name => worker.evaluate(async name => {
      const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      chrome.commands.onCommand.dispatch(name, active);
    }, name);
    const focusStatus = value => worker.evaluate(async value => {
      while ((await chrome.storage.local.get('focusTimerState')).focusTimerState?.status !== value) {
        await new Promise(done => setTimeout(done, 20));
      }
    }, value);
    for (const value of ['running', 'paused', 'running']) {
      await shortcut('toggle-focus');
      await focusStatus(value);
    }
    await worker.evaluate(() => wgFocusCommand('reset'));
    await shortcut('toggle-dark-mode');
    await site.locator('#wg-dark-mode').waitFor({ state: 'attached' });
    await shortcut('toggle-dark-mode');
    await site.locator('#wg-dark-mode').waitFor({ state: 'detached' });
    console.log('PASS shortcuts are listed and run Focus and Dark Mode');

    // This copy starts with every permission, so the browser's answer is replaced in the page.
    const home = await context.newPage();
    await home.setViewportSize({ width: 380, height: 560 });
    await home.addInitScript(() => {
      window.everything = false;
      chrome.permissions.contains = async () => window.everything;
      chrome.permissions.request = async rule => { window.asked = rule; return window.everything = window.answer; };
    });
    await worker.evaluate(() => chrome.storage.local.set({ lastActiveModule: 'compact-home' }));
    await home.goto(root);
    const offer = home.locator('#wg-allow-all');
    await offer.waitFor();
    assert.deepEqual(await home.evaluate(() => {
      const main = document.getElementById('wg-main');
      return main.scrollHeight - main.clientHeight;
    }), 0);
    await home.locator('#wg-allow-all-btn').click();
    await home.getByText('Permissions were not changed.').waitFor();
    assert.equal(await offer.isVisible(), true);
    assert.deepEqual(await home.evaluate(() => window.asked),
      { permissions: ['cookies', 'history', 'notifications'], origins: ['http://*/*', 'https://*/*'] });
    const offerState = () => worker.evaluate(() => chrome.storage.local.get(
      ['wgAllowAllRequested', 'wgAllowAllAccepted', 'wgAutomaticPageSites']));
    assert.deepEqual(await offerState(), { wgAutomaticPageSites: [] });
    await home.evaluate(() => { window.answer = true; });
    await home.locator('#wg-allow-all-btn').click();
    await home.getByText('All permissions allowed').waitFor();
    assert.equal(await offer.isVisible(), false);
    await worker.evaluate(async () => {
      chrome.permissions.onAdded.dispatch({ permissions: ['cookies'] });
      while (!(await chrome.storage.local.get('wgAllowAllAccepted')).wgAllowAllAccepted) await new Promise(done => setTimeout(done, 20));
      while ((await chrome.storage.local.get('wgAllowAllRequested')).wgAllowAllRequested) await new Promise(done => setTimeout(done, 20));
    });
    assert.deepEqual(await offerState(), { wgAllowAllAccepted: true, wgAutomaticPageSites: ['http://*/*', 'https://*/*'] });
    await home.reload();
    await home.locator('#wg-workspace[data-ready]').waitFor();
    await home.waitForTimeout(200);
    assert.equal(await offer.isVisible(), false);
    await home.close();
    await automatic([]);
    console.log('PASS the allow all offer fits, stays after a refusal and ends after acceptance');

    const agent = () => worker.evaluate(async () => (await chrome.storage.local.get('customUA')).customUA);
    await worker.evaluate(() => chrome.storage.local.set({ selectedUA: 'chrome-win', customUA: 'Chrome/121.0.0.0', wgUAEnabled: true }));
    const preferences = await dashboard('', 'settings');
    await preferences.locator('#ua-switcher:enabled').waitFor();
    const { version } = (await agent()).match(/Chrome\/(?<version>\d+)/).groups;
    assert.equal(await preferences.locator('#ua-switcher option:checked').innerText(), `Chrome ${version} (Windows)`);
    assert.notEqual(version, '121');
    await preferences.evaluate(() => chrome.runtime.sendMessage({ action: 'setUserAgent', ua: 'default' }));
    await preferences.close();
    console.log('PASS a saved User-Agent profile moves to its current version');

    await context.route(/^https:/, route => route.fulfill({ body: '' }));
    const opened = async action => {
      const [page] = await Promise.all([context.waitForEvent('page'), action()]);
      await page.waitForLoadState();
      const url = page.url();
      await page.close();
      return url;
    };
    const image = 'https://images.test/a b.png?x=1&y=2';
    for (const [engine, prefix] of Object.entries({ google: 'https://lens.google.com/uploadbyurl?url=',
      bing: 'https://www.bing.com/images/searchbyimage?cbir=sbi&imgurl=', yandex: 'https://yandex.com/images/search?rpt=imageview&url=',
      tineye: 'https://tineye.com/search?url=',
      baidu: 'https://graph.baidu.com/details?isfromtusoupc=1&tn=pc&carousel=0&promotion_name=pc_image_shituindex&image=' })) {
      const url = await worker.evaluate(([menuItemId, srcUrl]) => new Promise(done => {
        const { create } = chrome.tabs;
        chrome.tabs.create = async ({ url }) => { chrome.tabs.create = create; done(url); };
        chrome.contextMenus.onClicked.dispatch({ menuItemId, srcUrl });
      }), [engine, image]);
      assert.ok(url.startsWith(prefix), url);
      assert.equal(new URL(url).searchParams.get(prefix.match(/(\w+)=$/)[1]), new URL(image).href);
    }
    console.log('PASS image search opens each engine with the image address');

    for (const view of ['?view=full&module=cookies', '?view=full&module=settings', '']) {
      const page = await context.newPage();
      if (!view) await page.setViewportSize({ width: 380, height: 560 });
      await page.goto(root + view);
      await page.locator('#wg-workspace[data-ready]').waitFor();
      const credit = page.locator('.wg-credit:visible');
      assert.equal(await credit.innerText(), 'macallantheroot');
      if (view) await page.locator('#wg-sidebar-toggle').click();
      assert.equal(await opened(() => credit.click()), 'https://github.com/macallantheroot');
      await page.close();
    }
    await context.unroute(/^https:/);
    console.log('PASS the author link is visible in every view and opens GitHub');

    const jar = await dashboard(`#tab=${tab}`, 'cookies');
    await jar.locator('#add-cookie-btn').click();
    await jar.locator('#edit-cookie-name').fill('kept');
    await jar.locator('#edit-cookie-value').fill('one;two');
    await jar.locator('#save-cookie-btn').click();
    await jar.getByText('Cookies cannot contain semicolons').waitFor();
    await jar.locator('#edit-cookie-value').fill('one');
    await jar.locator('#save-cookie-btn').click();
    await jar.locator('.cookie-item', { hasText: 'kept' }).waitFor();
    assert.match(await site.evaluate(() => document.cookie), /kept=one/);
    console.log('PASS an invalid cookie value is explained and a valid one is saved');

    const detached = await dashboard('', 'utils');
    for (const id of ['toggle-right-click', 'toggle-page-cleaner', 'copy-markdown-btn', 'fill-forms-btn', 'whitelist-site-btn', 'pip-mode-btn']) {
      assert.equal(await detached.locator('#' + id).isDisabled(), true, id);
    }
    assert.equal(await detached.locator('.module-content.active [data-page-note]').isVisible(), true);
    console.log('PASS page tools without a page are off and say why');

    const reader = await dashboard('', 'rss');
    await reader.locator('#rss-feed-url').fill(origin + '/feed');
    await reader.locator('#add-feed-btn').click();
    await reader.locator('.rss-item').nth(2).waitFor();
    assert.deepEqual(await reader.locator('.rss-item-description').allTextContents(), ['First bold Second', 'Image text', '2 plus 2']);
    console.log('PASS feed descriptions show text instead of markup');

    async function adHosts() {
      adRequests.length = 0;
      await site.reload();
      await site.evaluate(port => Promise.all(['ad.doubleclick.net', 'static.test'].map(host => new Promise(done => {
        const script = document.createElement('script');
        script.onload = script.onerror = done;
        script.src = `http://${host}:${port}/banner.js`;
        document.head.append(script);
      }))), new URL(origin).port);
      return adRequests.map(host => host.split(':')[0]).sort();
    }
    const rules = () => worker.evaluate(async () => [(await chrome.declarativeNetRequest.getEnabledRulesets()).includes('ads'),
      (await chrome.declarativeNetRequest.getDynamicRules()).some(rule => rule.id === 2002)]);
    const settled = async expected => {
      for (let attempt = 0; attempt < 40; attempt++) {
        if (JSON.stringify(await rules()) === JSON.stringify(expected)) return;
        await new Promise(done => setTimeout(done, 50));
      }
      assert.deepEqual(await rules(), expected);
    };
    assert.deepEqual(await adHosts(), ['ad.doubleclick.net', 'static.test']);
    await click(detached, 'toggle-ad-blocker');
    await settled([true, false]);
    assert.deepEqual(await adHosts(), ['static.test']);
    await worker.evaluate(() => chrome.storage.local.set({ popupWhitelist: [{ domain: '127.0.0.1' }] }));
    await settled([true, true]);
    assert.deepEqual(await adHosts(), ['ad.doubleclick.net', 'static.test']);
    await worker.evaluate(() => chrome.storage.local.set({ popupWhitelist: [] }));
    await settled([true, false]);
    console.log('PASS Ad Blocker stops ad networks and respects trusted sites');

    const song = { cacheId: 'artist song', artist: 'Artist', song: 'Song', lyricsText: 'Synthetic line' };
    const other = origin.replace('127.0.0.1', 'static.test');
    const save = page => worker.evaluate(cache => chrome.storage.session.set({ geniusLyricsCache: cache }), { ...song, page });
    const saved = () => worker.evaluate(async () => 'geniusLyricsCache' in await chrome.storage.session.get());
    const player = await context.newPage();
    await player.goto(origin + '/song');
    const playerTab = await worker.evaluate(async url => (await chrome.tabs.query({})).find(tab => tab.url === url).id, origin + '/song');
    const lyricsOn = id => dashboard(`#tab=${id}`, 'lyrics');
    const empty = async page => {
      await page.waitForFunction(() => !document.getElementById('lyrics-output').textContent &&
        document.getElementById('lyrics-song-input').value !== 'Song');
      assert.equal(await page.locator('#lyrics-output-wrapper').isVisible(), false);
      assert.equal(await saved(), false);
    };
    await worker.evaluate(cache => chrome.storage.local.set({ geniusLyricsCache: cache }), { ...song, lyricsText: 'Old copy' });
    await save(`${playerTab} 127.0.0.1`);
    let lyrics = await lyricsOn(playerTab);
    await lyrics.getByText('Synthetic line').waitFor();
    assert.deepEqual(await worker.evaluate(() => chrome.storage.local.get('geniusLyricsCache')), {});
    await player.goto(origin + '/next');
    await lyrics.waitForTimeout(300);
    assert.equal(await lyrics.locator('#lyrics-output').textContent(), 'Synthetic line');
    assert.equal(await saved(), true);
    const next = lyrics.locator('#lyrics-detected-btn');
    await lyrics.locator('#lyrics-detected-track', { hasText: 'Page' }).waitFor();
    assert.equal(await next.isVisible(), true);
    await lyrics.evaluate(() => {
      window.fetchLyrics = () => {};
      document.getElementById('lyrics-detected-btn').click();
    });
    assert.equal(await lyrics.locator('#lyrics-song-input').inputValue(), 'Page');
    assert.equal(await next.isVisible(), false);
    await player.goto(other);
    await empty(lyrics);
    await lyrics.close();
    await save(`${playerTab} 127.0.0.1`);
    lyrics = await lyricsOn(playerTab);
    await lyrics.waitForTimeout(300);
    await empty(lyrics);
    await lyrics.close();
    await save(`${playerTab} static.test`);
    lyrics = await lyricsOn(tab);
    await lyrics.waitForTimeout(300);
    await empty(lyrics);
    await lyrics.close();
    await save(`${playerTab} static.test`);
    lyrics = await lyricsOn(playerTab);
    await lyrics.getByText('Synthetic line').waitFor();
    await player.close();
    await empty(lyrics);
    await lyrics.close();
    console.log('PASS lyrics stay on their site and reset on another site, another tab or a closed tab');

    await save(' ');
    lyrics = await dashboard('', 'lyrics');
    await lyrics.getByText('Synthetic line').waitFor();
    await context.close();
    worker = await launch();
    await settled([true, false]);
    const restarted = await dashboard('', 'lyrics');
    await restarted.waitForTimeout(300);
    assert.equal(await restarted.locator('#lyrics-output').textContent(), '');
    assert.equal(await restarted.locator('#lyrics-song-input').inputValue(), '');
    console.log('PASS lyrics end with the browser session and Ad Blocker survives it');
  } finally {
    await context?.close();
    server.close();
    await rm(work, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
