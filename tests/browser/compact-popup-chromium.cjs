#!/usr/bin/env node
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createServer } = require('node:http');
const { mkdtemp, mkdir, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { chromium } = require('playwright');
const { compactRoutes, favorites } = require('../../src/shared/dashboard-routes.js');

const [extension, output] = process.argv.slice(2).map(value => resolve(value));
const title = 'Field Manual <img src=x onerror=alert(1)> — العربية 日本語 '.repeat(12);
const active = '.module-content.active';
const back = '#wg-compact-back';
const status = 'focusTimerState';

function nativeCapture(name) {
  const filename = join(output, name + '.png');
  execFileSync('import', ['-window', 'root', filename], { timeout: 8000 });
  const colors = Number(execFileSync('identify', ['-format', '%k', filename], { encoding: 'utf8' }));
  assert.ok(colors > 64, 'X11 capture is blank: ' + name);
}

async function main() {
  const profile = await mkdtemp(join(tmpdir(), 'wg-compact-testing-'));
  await mkdir(output, { recursive: true });
  const requests = [];
  const errors = [];
  const results = [];
  const nativePaint = [];
  const server = createServer((request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end(`<!doctype html><meta charset=utf-8><title>${request.url === '/long' ? title : 'Field Manual'}</title>
      <body style="background:#283c46;color:#fff"><h1 style="margin:80px">WebGrenade fixture</h1></body>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  let context;

  const pass = name => { results.push(name); console.log('PASS ' + name); };

  try {
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium', headless: !process.env.DISPLAY,
      viewport: { width: 380, height: 560 },
      args: ['--enable-unsafe-extension-debugging', '--window-size=1100,900', '--ozone-platform=x11',
        `--load-extension=${extension}`, `--disable-extensions-except=${extension}`,
        '--proxy-server=http://127.0.0.1:9'],
    });
    context.setDefaultTimeout(7000);
    context.on('request', request => {
      if (/^https?:/.test(request.url()) && !request.url().startsWith(origin + '/')) requests.push(request.url());
    });
    context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
    context.on('console', message => {
      if (message.type() === 'error' && message.location().url.startsWith('chrome-extension:')) errors.push(message.text());
    });

    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const root = new URL('popup.html', worker.url()).href;
    const page = context.pages()[0];
    const tools = page.getByRole('button', { name: 'All tools', exact: true });
    const search = page.getByRole('combobox', { name: 'Find a tool' });
    const load = async (suffix = '') => {
      await page.goto(root + suffix);
      await page.locator('#wg-workspace[data-ready]').waitFor();
    };
    const isRoute = async route => assert.equal(await page.locator(active).getAttribute('data-module'), route);
    async function capture(name) {
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      await page.screenshot({ path: join(output, name + '.png') });
    }
    const storageSet = values => worker.evaluate(values => chrome.storage.local.set(values), values);
    const storageGet = key => worker.evaluate(async key => (await chrome.storage.local.get(key))[key], key);
    const openHome = async () => {
      await storageSet({ lastActiveModule: 'overview' });
      await load();
      await isRoute('compact-home');
    };

    await load();
    await isRoute('compact-home');
    assert.equal(await storageGet('lastActiveModule'), undefined);
    assert.equal(await page.locator('#wg-compact-context').isDisabled(), true);
    await page.locator('#focus-time:not([hidden])').waitFor();
    await capture('restricted-home');
    await storageSet({ lastActiveModule: 'overview', 'wg.dashboard.layout.v1': { version: 1, tools: [] } });
    await load();
    await isRoute('compact-home');
    assert.equal(await storageGet('lastActiveModule'), 'overview');
    assert.deepEqual(await page.locator('#wg-compact-favorites button').allTextContents(), favorites.map(tool => tool.label));
    pass('fresh Home, Overview excluded, dashboard preferences isolated');

    await search.fill('volume');
    await page.keyboard.press('ArrowDown');
    assert.equal(await search.getAttribute('aria-expanded'), 'true');
    await capture('search-results');
    await page.keyboard.press('Enter');
    await isRoute('media');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'volume-heading');
    await page.locator(back).click();
    await isRoute('compact-home');
    assert.equal(await search.evaluate(el => document.activeElement === el), true);
    await search.fill('no fixture match');
    await page.getByRole('status').filter({ hasText: 'No tools found' }).waitFor();
    await capture('search-empty');
    await page.keyboard.press('Escape');
    assert.equal(await search.inputValue(), '');
    assert.equal(await search.evaluate(el => document.activeElement === el), true);
    pass('keyboard search, subtool target, empty result, Escape and Home focus restoration');

    for (const entry of favorites) {
      const favorite = page.locator('#wg-compact-favorites').getByRole('button', { name: entry.label, exact: true });
      await favorite.focus();
      await page.keyboard.press('Enter');
      await isRoute(entry.id);
      assert.equal(await page.evaluate(() => document.activeElement.id), entry.target);
      await page.locator(back).click();
      assert.equal(await favorite.evaluate(el => document.activeElement === el), true);
    }
    pass('four favorite destinations and their focus targets');
    await tools.click();
    await isRoute('compact-tools');
    assert.equal(await page.locator('#wg-compact-directory').getByRole('button', { name: 'Quick Notes', exact: true }).count(), 1);
    await capture('all-tools');
    for (const [index, entry] of compactRoutes.entries()) {
      if (index) await tools.click();
      await page.locator(`#wg-compact-directory button[data-module="${entry.id}"]`).click();
      await isRoute(entry.id);
      if (entry.id === 'settings') {
        await page.locator('#permission-capabilities button').first().waitFor();
        await capture('settings');
      }
      await page.locator(back).click();
    }
    // Saved text loads asynchronously after its module opens.
    const notesHold = value => page.waitForFunction(
      expected => document.querySelector('#quick-notes-textarea').value === expected, value);
    await storageSet({ lastActiveModule: 'color', quickNotes: 'Synthetic saved note <b>literal</b>' });
    await load();
    await isRoute('color');
    await page.locator(back).click();
    await page.locator('#wg-compact-favorites button[data-popup-route=quicknotes]').click();
    await notesHold('Synthetic saved note <b>literal</b>');
    pass('every module, saved module restoration, Settings readiness and notes continuity');

    await openHome();
    await search.fill('quick notes');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await page.keyboard.press('End');
    await page.keyboard.type('!');
    await isRoute('quicknotes');
    const editor = page.locator('#quick-notes-textarea');
    assert.equal(await editor.evaluate(element => document.activeElement === element), true);
    const edited = 'Synthetic saved note <b>literal</b>!';
    await notesHold(edited);
    await page.waitForFunction(value => chrome.storage.local.get('quickNotes').then(saved => saved.quickNotes === value), edited);
    await load();
    await isRoute('quicknotes');
    assert.equal(await editor.inputValue(), edited);
    pass('keyboard search, immediate Notes typing and reopen continuity');

    await openHome();
    const primary = page.locator('#wg-compact-focus-primary');
    await page.getByRole('button', { name: 'Start', exact: true }).waitFor();
    await capture('focus-idle');
    await primary.click();
    await page.waitForFunction(() => document.querySelector('#wg-compact-focus-primary').textContent.includes('Pause'));
    await page.waitForFunction(() => document.querySelector('#focus-time').textContent !== '25:00');
    await page.mouse.move(2, 2);
    await capture('focus-running');
    await primary.click();
    await page.waitForFunction(() => document.querySelector('#wg-compact-focus-primary').textContent.includes('Resume'));
    assert.equal((await storageGet(status)).status, 'paused');
    await capture('focus-paused');
    await load();
    await isRoute('compact-home');
    await page.getByRole('button', { name: 'Resume', exact: true }).waitFor();
    const dashboard = await context.newPage({ viewport: { width: 1440, height: 900 } });
    await dashboard.goto(root + '?view=full&module=overview');
    await dashboard.getByRole('button', { name: 'Resume', exact: true }).waitFor();
    await primary.click();
    await dashboard.getByRole('button', { name: 'Pause', exact: true }).waitFor();
    await dashboard.locator('#wg-focus-reset').click();
    await page.getByRole('button', { name: 'Start', exact: true }).waitFor();
    await dashboard.locator('#wg-customize').click();
    assert.equal(await dashboard.locator('#wg-customize-dialog').isVisible(), true);
    await dashboard.close();
    pass('Focus tick, pause, reopening, resume, dashboard sync and shared reset');

    for (const width of [320, 340, 360, 380, 400, 420]) {
      for (const height of [400, 480, 520, 560, 600]) {
        await page.setViewportSize({ width, height });
        await page.evaluate(width => document.documentElement.style.setProperty('--wg-popup-width', width + 'px'), width);
        const geometry = await page.evaluate(() => {
          const main = document.querySelector('main');
          return { body: document.documentElement.scrollWidth, width: innerWidth,
            main: main.scrollWidth, client: main.clientWidth,
            footer: document.querySelector('#wg-resize-handle').getBoundingClientRect().bottom,
            height: innerHeight };
        });
        assert.ok(geometry.body <= geometry.width && geometry.main <= geometry.client &&
          geometry.footer <= geometry.height, JSON.stringify(geometry));
      }
    }
    await page.setViewportSize({ width: 320, height: 400 });
    await page.evaluate(() => document.documentElement.style.removeProperty('--wg-popup-width'));
    await capture('constrained-320x400');
    const resizer = page.getByRole('separator', { name: 'Resize popup' });
    await resizer.focus();
    await page.keyboard.press('Home');
    assert.equal(await resizer.getAttribute('aria-valuenow'), '400');
    await page.setViewportSize({ width: 380, height: 600 });
    await capture('size-minimum');
    await page.keyboard.press('ArrowDown');
    assert.equal(await resizer.getAttribute('aria-valuenow'), '408');
    await page.waitForFunction(async () => (await chrome.storage.local.get('dashboardHeight')).dashboardHeight === 408);
    await load();
    assert.equal(await resizer.getAttribute('aria-valuenow'), '408');
    await resizer.focus();
    await page.keyboard.press('End');
    assert.equal(await resizer.getAttribute('aria-valuenow'), '600');
    await capture('size-maximum');
    await storageSet({ dashboardHeight: 560 });
    await load();
    await search.focus();
    await capture('keyboard-focus');
    await page.emulateMedia({ reducedMotion: 'reduce', forcedColors: 'active' });
    assert.equal(await search.evaluate(el => el.matches(':focus-visible')), true);
    await capture('forced-colors');
    await page.emulateMedia({ reducedMotion: null, forcedColors: null });
    pass('30 viewport combinations, keyboard resize, persistence, forced colors and focus');

    if (process.env.DISPLAY) {
      const fixture = await context.newPage();
      const cdp = await context.browser().newBrowserCDPSession();
      const extId = new URL(root).hostname;
      const native = async (url, name) => {
        await fixture.goto(url);
        await fixture.bringToFront();
        const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] });
        const tab = targetInfos.find(item => item.url === fixture.url());
        assert.ok(tab);
        const started = performance.now();
        await cdp.send('Extensions.triggerAction', { id: extId, targetId: tab.targetId });
        await page.waitForFunction(() => {
          const popup = chrome.extension.getViews({ type: 'popup' })[0];
          return popup?.document.querySelector('#wg-workspace[data-ready]') &&
            popup.document.querySelector('#focus-time:not([hidden])');
        });
        const dimensions = await page.evaluate(async () => {
          const popup = chrome.extension.getViews({ type: 'popup' })[0];
          await popup.document.fonts.ready;
          await new Promise(resolve => popup.requestAnimationFrame(() => popup.requestAnimationFrame(resolve)));
          return { w: popup.innerWidth, h: popup.innerHeight,
            client: popup.document.documentElement.clientWidth, scroll: popup.document.documentElement.scrollWidth,
            route: popup.document.querySelector('.module-content.active').dataset.module,
            context: popup.document.querySelector('#wg-compact-context').dataset.contextReady,
            title: popup.document.querySelector('#wg-compact-page-title').textContent,
            injectedMarkup: popup.document.querySelector('#wg-compact-page-title img') !== null,
            external: popup.performance.getEntriesByType('resource').filter(item => /^https?:/.test(item.name)).length,
            firstContentfulPaint: popup.performance.getEntriesByName('first-contentful-paint')[0]?.startTime };
        });
        nativePaint.push({ scenario: name, dispatchToPaintOpportunity: performance.now() - started,
          firstContentfulPaint: dimensions.firstContentfulPaint });
        assert.ok(dimensions.w >= 376 && dimensions.w <= 380, JSON.stringify(dimensions));
        assert.ok(dimensions.h >= 556 && dimensions.h <= 580, JSON.stringify(dimensions));
        assert.equal(dimensions.scroll, dimensions.client, JSON.stringify(dimensions));
        assert.equal(dimensions.route, 'compact-home');
        assert.equal(dimensions.external, 0);
        assert.equal(dimensions.injectedMarkup, false);
        if (name) {
          nativeCapture(name);
          await writeFile(join(output, name + '.json'), JSON.stringify(dimensions, null, 2) + '\n');
        }
        return dimensions;
      };
      await storageSet({ lastActiveModule: 'overview' });
      const restricted = await native('about:blank', 'native-chromium-restricted');
      assert.notEqual(restricted.context, 'page');
      const closeNative = async () => {
        await page.evaluate(() => chrome.extension.getViews({ type: 'popup' })[0]?.close());
        await page.waitForFunction(() => !chrome.extension.getViews({ type: 'popup' }).length);
      };
      await closeNative();
      const authorized = await native(origin + '/long', 'native-chromium-long-title');
      assert.equal(authorized.context, 'page');
      assert.ok(authorized.title.includes('<img src=x onerror=alert(1)>'));
      const toggle = (key, desired) => page.evaluate(async ({ key, desired }) => {
        const popup = chrome.extension.getViews({ type: 'popup' })[0];
        const control = popup.document.querySelector(`[data-page-switch="${key}"]`);
        const limit = Date.now() + 4000;
        while (control.disabled && Date.now() < limit) await new Promise(resolve => setTimeout(resolve, 25));
        if (desired !== control.checked) control.click();
      }, { key, desired });
      await page.evaluate(() => {
        const popup = chrome.extension.getViews({ type: 'popup' })[0];
        const set = popup.chrome.storage.local.set.bind(popup.chrome.storage.local);
        popup.chrome.storage.local.set = values => popup.failSwitchWrite && 'darkModeEnabled' in values ?
          Promise.reject(new Error('Synthetic write failure')) : set(values);
        popup.failSwitchWrite = true;
      });
      await toggle('darkModeEnabled', true);
      await page.waitForFunction(() => chrome.extension.getViews({ type: 'popup' })[0].document
        .getElementById('wg-compact-switch-status').textContent.includes('Could not save'));
      assert.equal(await fixture.locator('#wg-dark-mode').count(), 0);
      assert.equal(await storageGet('darkModeEnabled'), undefined);
      await page.evaluate(() => { chrome.extension.getViews({ type: 'popup' })[0].failSwitchWrite = false; });
      await toggle('darkModeEnabled', true);
      await fixture.locator('#wg-dark-mode').waitFor({ state: 'attached' });
      await page.waitForFunction(async () => (await chrome.storage.local.get('darkModeEnabled')).darkModeEnabled);
      await toggle('popupBlockerEnabled', true);
      await page.waitForFunction(async () => (await chrome.storage.local.get('popupBlockerEnabled')).popupBlockerEnabled);
      nativeCapture('native-chromium-switches');
      await toggle('darkModeEnabled', false);
      await fixture.locator('#wg-dark-mode').waitFor({ state: 'detached' });
      await closeNative();
      await storageSet({ lastActiveModule: 'overview' });
      await native(origin + '/normal', 'native-chromium-authorized');
      await page.evaluate(() => chrome.extension.getViews({ type: 'popup' })[0].document
        .getElementById('wg-open-dashboard').focus());
      execFileSync('python3', ['-B', join(__dirname, 'x11-keys.py'), 'Tab', 'q', 'r', 'Return']);
      await page.waitForFunction(() => {
        const popup = chrome.extension.getViews({ type: 'popup' })[0];
        return popup?.document.querySelector('.module-content.active')?.dataset.module === 'link' &&
          popup.document.activeElement.id === 'current-url';
      });
      nativeCapture('native-chromium-keyboard');
      await page.evaluate(() => chrome.extension.getViews({ type: 'popup' })[0].document.getElementById('wg-compact-back').click());
      const nativeInventory = await page.evaluate(async routes => {
        const popup = chrome.extension.getViews({ type: 'popup' })[0];
        const panel = () => popup.document.querySelector('.module-content.active');
        const measurements = [];
        for (const id of routes) {
          popup.document.querySelector('[data-popup-route=compact-tools]').click();
          popup.document.querySelector(`#wg-compact-directory button[data-module="${id}"]`).click();
          await new Promise(resolve => popup.requestAnimationFrame(() => popup.requestAnimationFrame(resolve)));
          const main = popup.document.getElementById('wg-main');
          measurements.push({ route: panel().dataset.module, heading: Boolean(panel().querySelector('h1')),
            width: main.clientWidth, scroll: main.scrollWidth });
          popup.document.getElementById('wg-compact-back').click();
          if (panel().dataset.module !== 'compact-home') throw new Error('Native back did not return Home');
        }
        return measurements;
      }, compactRoutes.map(route => route.id));
      for (const [index, row] of nativeInventory.entries()) {
        assert.equal(row.route, compactRoutes[index].id);
        assert.equal(row.heading, true);
        assert.equal(row.scroll, row.width, JSON.stringify(row));
      }
      await writeFile(join(output, 'native-chromium-module-inventory.json'), JSON.stringify(nativeInventory, null, 2) + '\n');
      pass('all ten modules and Back through the native Chromium toolbar');
      await storageSet({ lastActiveModule: 'overview' });
      const [opened] = await Promise.all([
        context.waitForEvent('page'),
        page.evaluate(() => chrome.extension.getViews({ type: 'popup' })[0].document.getElementById('wg-open-dashboard').click())
      ]);
      await opened.waitForURL(root + '?view=full&module=overview');
      await opened.close();
      await page.waitForFunction(() => !chrome.extension.getViews({ type: 'popup' }).length);
      pass('native toolbar, restricted and authorized context, Unicode literal title, real switches, X11 keyboard and dashboard launch');
      // Only a real key press gives these shortcuts temporary access to the page.
      const press = key => execFileSync('python3', ['-B', join(__dirname, 'x11-keys.py'), `Alt_L+Shift_L+${key}`], { timeout: 5000 });
      await fixture.goto(origin + '/long');
      await fixture.bringToFront();
      press('l');
      await fixture.locator('#wg-dark-mode').waitFor({ state: 'attached' });
      press('l');
      await fixture.locator('#wg-dark-mode').waitFor({ state: 'detached' });
      press('k');
      await fixture.locator('#wg-eyedropper').waitFor();
      await fixture.mouse.click(300, 400);
      await fixture.getByText('#283c46 copied').waitFor();
      press('o');
      await page.waitForFunction(() => chrome.extension.getViews({ type: 'popup' }).length === 1);
      execFileSync('python3', ['-B', join(__dirname, 'x11-keys.py'), 'Escape'], { timeout: 5000 });
      pass('real key presses run Dark Mode, the color picker and the popup without site access');
      await fixture.close();
    }

    assert.deepEqual(requests, []);
    assert.deepEqual(errors, []);
    pass('zero external document requests and zero extension errors');
  } finally {
    await writeFile(join(output, 'compact-results.json'), JSON.stringify({ results, errors, requests, nativePaint }, null, 2) + '\n');
    await context?.close();
    server.close();
    await rm(profile, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
