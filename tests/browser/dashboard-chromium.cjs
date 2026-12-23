#!/usr/bin/env node
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtemp, mkdir, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { chromium } = require('playwright');
const routes = require('../../src/shared/dashboard-routes.js');

const size = { width: 1440, height: 900 };
const selector = id => `.sidebar-btn[data-module="${id}"]`;
const ready = '#wg-workspace[data-ready="true"]';
const searchButton = '#wg-tool-search';
const input = '#wg-command-input';
const [extensionFolder, evidenceFolder] = process.argv.slice(2);
const files = {
  overview: '10-overview', media: '11-media', link: '12-links', color: '13-color-studio',
  password: '14-security', cookies: '15-cookies', rss: '16-feeds', utils: '17-utilities',
  settings: '18-settings', lyrics: '34-lyrics', quicknotes: '35-quick-notes',
};

async function main() {
  const extension = resolve(extensionFolder);
  const output = resolve(evidenceFolder);
  await mkdir(output, { recursive: true });
  const source = await readFile(join(__dirname, 'dashboard-readiness.js'), 'utf8');
  const settingsSource = await readFile(join(__dirname, 'settings-readiness.js'), 'utf8');
  const profile = await mkdtemp(join(tmpdir(), 'wg-dashboard-'));
  let context;
  const errors = [];
  const requests = [];
  const perf = [];

  async function launch() {
    const browser = await chromium.launchPersistentContext(profile, {
      channel: 'chromium', headless: !process.env.DISPLAY, viewport: size,
      args: ['--enable-unsafe-extension-debugging', `--load-extension=${extension}`,
        `--disable-extensions-except=${extension}`, '--proxy-server=http://127.0.0.1:9'],
    });
    browser.setDefaultTimeout(7000);
    browser.on('page', page => page.on('pageerror', error => errors.push(error.message)));
    browser.on('console', message => {
      if (message.type() === 'error' && message.location().url.startsWith('chrome-extension:')) {
        errors.push(message.text());
      }
    });
    browser.on('request', request => {
      if (/^https?:/.test(request.url())) requests.push(new URL(request.url()).origin);
    });
    return browser;
  }

  async function capture(page, name, id) {
    if (id) {
      const settings = id === 'settings';
      const read = settings ? `(${settingsSource})()` : `(${source})({ route: ${JSON.stringify(id)} })`;
      const geometry = await page.evaluate(read);
      const png = await page.screenshot();
      assert.deepEqual(await page.evaluate(read), geometry, 'Geometry changed while capturing ' + name);
      execFileSync('python3', ['-B', join(__dirname, 'check_settings_pixels.py'), JSON.stringify(geometry),
        ...(settings ? [] : ['--route'])], { input: png });
      await writeFile(join(output, name + '.png'), png);
    } else {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: join(output, name + '.png') });
    }
    console.log('PASS screenshot ' + name);
  }

  async function select(page, id) {
    await page.locator(selector(id)).click();
    await page.locator(`${selector(id)}[aria-current="page"]`).waitFor();
    assert.equal(await page.locator('.module-content.active').getAttribute('data-module'), id);
    assert.equal(await page.locator('[aria-current="page"]').count(), 1);
  }

  async function display(page, collapsed) {
    assert.equal(await page.locator('#wg-sidebar').getAttribute('data-collapsed'), String(collapsed));
  }

  async function noOverflow(page) {
    const dimensions = await page.evaluate(() => ({
      body: [document.documentElement.scrollWidth, innerWidth],
      main: [document.querySelector('main').scrollWidth, document.querySelector('main').clientWidth],
    }));
    assert.equal(dimensions.body[0], dimensions.body[1], JSON.stringify(dimensions));
    assert.equal(dimensions.main[0], dimensions.main[1], JSON.stringify(dimensions));
  }

  try {
    context = await launch();
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const root = worker.url().replace(/background\.js$/, '');
    const url = root + 'popup.html';
    const full = url + '?view=full';
    const page = await context.newPage();

    // Hold a production startup dependency on the real packaged page. Before it settles,
    // dispatch from the visible browser keyboard and confirm there is no false current route.
    await page.addInitScript(() => {
      if (!location.search.includes('startup-probe')) return;
      const get = chrome.storage.local.get.bind(chrome.storage.local);
      chrome.storage.local.get = (...args) => {
        if (Array.isArray(args[0]) && args[0].includes('lastActiveModule')) {
          return new Promise(resolve => { window.wgReleaseStartup = () => resolve(get(...args)); });
        }
        return get(...args);
      };
    });
    await page.goto(full + '&startup-probe=1');
    await page.waitForFunction(() => typeof window.wgReleaseStartup === 'function');
    assert.equal(await page.locator('[aria-current="page"]').count(), 0);
    assert.equal(await page.locator('#wg-toolbar').getAttribute('inert'), '');
    await page.locator('#wg-shell-loading p').waitFor();
    await page.keyboard.press('Control+k');
    assert.equal(await page.locator('#wg-command-palette').isVisible(), false);
    await page.evaluate(() => { window.wgReleaseStartup(); });
    await page.locator(ready).waitFor();
    await page.locator('#focus-time:not([hidden])').waitFor();
    console.log('PASS initial wait, inert controls and fresh Overview');

    await capture(page, '03-dashboard-expanded-1440', 'overview');
    const toggle = page.getByRole('button', { name: 'Collapse navigation' });
    await toggle.focus();
    await page.keyboard.press('Enter');
    await display(page, true);
    assert.equal(await page.locator('#wg-sidebar-toggle').evaluate(el => el === document.activeElement), true);
    await page.waitForFunction(async key => (await chrome.storage.local.get(key))[key] === 'collapsed', routes.preferenceKey);
    await capture(page, '04-dashboard-collapsed-1440', 'overview');
    await page.reload();
    await page.locator(ready).waitFor();
    await display(page, true);
    await page.locator(selector('media')).focus();
    await page.locator('#wg-sidebar-tooltip').waitFor();
    assert.equal(await page.locator('#wg-sidebar-tooltip').textContent(), 'Media');
    await capture(page, '23-collapsed-tooltip');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#wg-sidebar-tooltip').isVisible(), false);

    await context.close();
    context = await launch();
    const reopened = await context.newPage();
    await reopened.goto(full);
    await reopened.locator(ready).waitFor();
    await display(reopened, true);
    await reopened.getByRole('button', { name: 'Expand navigation' }).click();
    await display(reopened, false);
    await reopened.waitForFunction(async key => (await chrome.storage.local.get(key))[key] === 'expanded', routes.preferenceKey);
    console.log('PASS sidebar keyboard focus, tooltip dismissal, reload and browser recreation');

    for (const [width, height, name] of [
      [1920, 1080, '05-dashboard-expanded-1920'], [1366, 768, '36-dashboard-1366'],
      [1280, 800, '06-dashboard-1280'], [1024, 768, '07-dashboard-1024'], [900, 700, '37-dashboard-900'],
      [768, 1024, '08-dashboard-768'], [600, 800, '09-dashboard-600'],
    ]) {
      await reopened.setViewportSize({ width, height });
      await reopened.waitForFunction(collapsed => document.querySelector('#wg-sidebar').dataset.collapsed === String(collapsed),
        width <= 896);
      await noOverflow(reopened);
      await capture(reopened, name, 'overview');
    }
    await reopened.locator(selector('settings')).focus();
    await capture(reopened, '24-narrow-navigation');
    await reopened.keyboard.press('Enter');
    assert.equal(await reopened.locator('.module-content.active').getAttribute('data-module'), 'settings');
    await noOverflow(reopened);
    await reopened.setViewportSize(size);
    await reopened.waitForFunction(() => document.querySelector('#wg-sidebar').dataset.collapsed === 'false');
    await reopened.evaluate(() => chrome.storage.local.set({ 'wg.dashboard.sidebar': { invalid: true } }));
    await reopened.goto(full);
    await reopened.locator(ready).waitFor();
    await display(reopened, false);
    assert.equal(await reopened.locator('[aria-current]').getAttribute('data-module'), 'settings');
    console.log('PASS responsive persistence, narrow Settings and invalid preference recovery');

    await reopened.setViewportSize({ width: 320, height: 800 });
    for (const route of routes.routes) {
      await reopened.goto(full + '&module=' + route.id);
      await reopened.locator(ready).waitFor();
      await noOverflow(reopened);
    }
    await reopened.setViewportSize(size);
    console.log('PASS 320 CSS pixel reflow across all modules');

    for (const route of routes.routes) {
      await reopened.locator(selector(route.id)).focus();
      await reopened.keyboard.press('Enter');
      await reopened.locator(`${selector(route.id)}[aria-current="page"]`).waitFor();
      assert.equal(await reopened.locator('.module-content.active h1').evaluate(el => el === document.activeElement), true);
      await noOverflow(reopened);
      if (route.id === 'overview') await reopened.locator('#focus-time:not([hidden])').waitFor();
      await capture(reopened, files[route.id], route.id);
    }
    assert.equal(await reopened.evaluate(() => document.title), 'Settings · WebGrenade');
    await reopened.goBack();
    await reopened.locator(`${selector('rss')}[aria-current]`).waitFor();
    await reopened.goForward();
    await reopened.locator(`${selector('settings')}[aria-current]`).waitFor();
    await reopened.locator(selector('overview')).focus();
    await reopened.keyboard.press('Enter');
    assert.equal(await reopened.locator('.module-content.active h1').evaluate(el => el.matches(':focus-visible')), true);
    await capture(reopened, '22-keyboard-focus', 'overview');
    await reopened.keyboard.press('Control+k');
    await reopened.locator('#wg-command-palette:modal').waitFor();
    assert.equal(await reopened.locator(input).evaluate(el => el === document.activeElement), true);
    await capture(reopened, '19-command-palette');
    await reopened.locator(input).fill('This tool does not exist');
    await reopened.getByRole('status').filter({hasText: 'No tools found'}).waitFor();
    await reopened.keyboard.press('Enter');
    assert.equal(await reopened.locator('#wg-command-palette').isVisible(), true);
    await capture(reopened, '21-command-empty-results');
    await reopened.keyboard.press('Escape');
    assert.equal(await reopened.locator('.module-content.active h1').evaluate(el => el === document.activeElement), true);

    await reopened.locator(searchButton).click();
    await reopened.locator(input).fill('  TIMER ');
    await reopened.getByRole('option', { name: /Focus Timer/ }).waitFor();
    await capture(reopened, '20-command-search-results');
    await reopened.keyboard.press('Enter');
    assert.equal(await reopened.evaluate(() => document.activeElement.id), 'focus-heading');
    const navigationStamp = await reopened.evaluate(() => performance.getEntriesByType('navigation')[0].startTime);
    const permissions = await reopened.evaluate(() => chrome.permissions.getAll());
    await reopened.locator(searchButton).click();
    await reopened.locator(input).fill('cookies');
    await reopened.getByRole('option', { name: 'Cookies' }).click();
    await reopened.getByText('Open an HTTP or HTTPS page to manage cookies.').waitFor();
    await reopened.locator(searchButton).click();
    await reopened.locator(input).fill('history cleaner');
    await reopened.keyboard.press('Enter');
    assert.equal(await reopened.evaluate(() => document.activeElement.id), 'history-cleaner-heading');
    assert.deepEqual(await reopened.evaluate(() => chrome.permissions.getAll()), permissions);
    assert.equal(await reopened.evaluate(() => performance.getEntriesByType('navigation')[0].startTime), navigationStamp);
    console.log('PASS command results, no-match, Enter, pointer, Escape restoration and permission gating');

    await reopened.locator(searchButton).focus();
    await reopened.keyboard.press('Enter');
    await reopened.keyboard.press('ArrowDown');
    assert.equal(await reopened.locator('li[aria-selected="true"]').textContent(), 'Media');
    await reopened.keyboard.press('ArrowUp');
    assert.equal(await reopened.locator('li[aria-selected="true"]').textContent(), 'Overview');
    await reopened.keyboard.press('Escape');
    assert.equal(await reopened.locator(searchButton).evaluate(el => el === document.activeElement), true);

    await reopened.evaluate(() => {
      WGDashboard.initialize(() => { throw new Error('Duplicate route registration'); });
      for (const route of ['utils', 'rss', 'lyrics', 'media', 'rss', 'settings', 'utils']) {
        document.querySelector(`.sidebar-btn[data-module="${route}"]`).click();
      }
    });
    assert.equal(await reopened.locator('.module-content.active').getAttribute('data-module'), 'utils');
    await reopened.locator('#focus-start-btn:not([disabled])').waitFor();
    await reopened.locator('#focus-start-btn').click();
    const focusState = async () => reopened.evaluate(async () => (await chrome.storage.local.get('focusTimerState')).focusTimerState);
    await reopened.waitForFunction(async () =>
      (await chrome.storage.local.get('focusTimerState')).focusTimerState?.status === 'running');
    const running = await focusState();
    await select(reopened, 'media');
    await select(reopened, 'settings');
    await reopened.locator(searchButton).click();
    await reopened.locator(input).fill('timer');
    await reopened.keyboard.press('Enter');
    assert.equal((await focusState()).deadline, running.deadline);
    await reopened.locator('#focus-pause-btn').click();
    await reopened.locator('#focus-pause-btn').getByText('Resume').waitFor();
    await reopened.locator('#focus-pause-btn').click();
    await reopened.locator('#focus-pause-btn').getByText('Pause').waitFor();
    await select(reopened, 'overview');
    await reopened.locator('#focus-time:not([hidden])').waitFor();
    assert.equal(await reopened.locator('#wg-focus-face').count(), 1);
    await reopened.waitForFunction(() => Number(document.getElementById('focus-progress-ruler')
      .querySelector('progress').value) > 0);
    await capture(reopened, '26-focus-active', 'overview');
    await reopened.reload();
    await reopened.locator('#focus-time:not([hidden])').waitFor();
    assert.equal((await focusState()).status, 'running');
    await select(reopened, 'utils');
    await reopened.locator('#focus-reset-btn:not([disabled])').click();
    await reopened.waitForFunction(async () =>
      (await chrome.storage.local.get('focusTimerState')).focusTimerState?.status === 'idle');
    console.log('PASS Focus start, cross-route continuity, pause/resume, reopen and reset');

    const [options] = await Promise.all([
      context.waitForEvent('page'), reopened.evaluate(() => chrome.runtime.openOptionsPage()),
    ]);
    await options.waitForURL(full + '&module=settings');
    await options.locator(ready).waitFor();
    await capture(options, '38-chromium-options', 'settings');
    await options.close();
    await reopened.goto(full + '&module=overview');
    await reopened.locator('#focus-time:not([hidden])').waitFor();

    await reopened.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await reopened.locator('body').evaluate(el => getComputedStyle(el).getPropertyValue('--wg-hover-time').trim()), '0ms');
    await capture(reopened, '31-reduced-motion', 'overview');
    await reopened.emulateMedia({ forcedColors: 'active' });
    assert.equal(await reopened.evaluate(() => matchMedia('(forced-colors: active)').matches), true);
    await capture(reopened, '39-forced-colors');
    await reopened.emulateMedia({ forcedColors: 'none', reducedMotion: 'no-preference' });

    await reopened.setViewportSize({ width: 1280, height: 900 });
    await reopened.evaluate(async () => chrome.tabs.setZoom((await chrome.tabs.getCurrent()).id, 2));
    await reopened.waitForFunction(() => innerWidth === 640);
    await noOverflow(reopened);
    await capture(reopened, '32-zoom-200', 'overview');
    await reopened.evaluate(async () => chrome.tabs.setZoom((await chrome.tabs.getCurrent()).id, 1));
    await reopened.setViewportSize(size);

    const popup = await context.newPage();
    await popup.setViewportSize({ width: 380, height: 560 });
    await popup.goto(url);
    await popup.locator(ready).waitFor();
    assert.equal(await popup.locator('html').evaluate(el => el.classList.contains('wg-fullview')), false);
    assert.equal(await popup.locator(searchButton).isVisible(), false);
    await popup.getByRole('combobox', { name: 'Find a tool' }).waitFor();
    assert.equal(await popup.locator('.module-content.active').getAttribute('data-module'), 'compact-home');
    await capture(popup, '25-popup-compatibility');
    const resizer = popup.getByRole('separator', { name: 'Resize popup' });
    await resizer.focus();
    await popup.keyboard.press('Home');
    assert.equal(await resizer.getAttribute('aria-valuenow'), '400');
    await popup.getByRole('button', { name: 'All tools' }).focus();
    await popup.keyboard.press('Enter');
    await popup.locator(selector('settings')).focus();
    await popup.keyboard.press('Enter');
    assert.equal(await popup.locator('.module-content.active').getAttribute('data-module'), 'settings');
    await popup.evaluate(() => chrome.storage.local.set({ lastActiveModule: 'overview' }));
    await popup.getByRole('button', { name: 'Open dashboard' }).focus();
    const [opened] = await Promise.all([context.waitForEvent('page'), popup.keyboard.press('Enter')]);
    await opened.locator('#focus-time:not([hidden])').waitFor();
    assert.equal(await opened.locator('.module-content.active').getAttribute('data-module'), 'overview');
    await opened.close();
    await popup.close();
    console.log('PASS popup isolation, keyboard resizing and keyboard dashboard opening from the extension document');

    if (process.env.DISPLAY) {
      await reopened.bringToFront();
      const session = await context.browser().newBrowserCDPSession();
      const { targetInfos } = await session.send('Target.getTargets', { filter: [{ type: 'tab' }] });
      const tab = targetInfos.find(target => target.url === reopened.url());
      assert.ok(tab, 'Native action needs the actual browser tab target');
      await session.send('Extensions.triggerAction', { id: new URL(root).hostname, targetId: tab.targetId });
      await reopened.waitForFunction(() =>
        chrome.extension.getViews({ type: 'popup' }).some(view => view.document.querySelector('#wg-workspace[data-ready]')));
      const data = await reopened.evaluate(() => {
        const view = chrome.extension.getViews({ type: 'popup' })[0];
        return {
          width: view.innerWidth,
          full: view.document.documentElement.classList.contains('wg-fullview'),
          route: view.document.querySelector('.module-content.active').dataset.module,
          button: view.document.getElementById('wg-open-dashboard').getAttribute('aria-label'),
        };
      });
      assert.ok(data.width >= 376 && data.width <= 380, JSON.stringify(data));
      delete data.width;
      assert.deepEqual(data, { full: false, route: 'compact-home', button: 'Open dashboard' });
      const nativeOpened = context.waitForEvent('page');
      await reopened.evaluate(() =>
        chrome.extension.getViews({ type: 'popup' })[0].document.getElementById('wg-open-dashboard').click());
      const nativeDashboard = await nativeOpened;
      await nativeDashboard.locator(ready).waitFor();
      assert.equal(await nativeDashboard.locator('.module-content.active').getAttribute('data-module'), 'overview');
      await nativeDashboard.close();
      console.log('PASS real Chromium toolbar popup and dashboard opening from its own document');
    } else {
      console.log('SKIP native Chromium toolbar popup requires Xvfb or a desktop display');
    }

    const negative = await context.newPage();
    try {
      await negative.setContent(`<div id="wg-workspace" data-ready="true">
        <a class="sidebar-btn" aria-current="page" data-module="overview">Overview</a>
        <main><div class="module-content active" data-module="overview" style="height:300px"></div></main></div>`);
      await assert.rejects(negative.evaluate(`(${source})({route:'overview',timeout:0})`), /Missing meaningful route heading/);
    } finally {
      await negative.close();
    }
    console.log('PASS blank active dashboard rejected');

    for (let sample = 0; sample < 6; sample++) {
      for (const id of ['media', 'overview', 'settings']) {
        await reopened.goto(full + '&module=' + id);
        await reopened.locator(ready).waitFor();
        if (id === 'settings') await reopened.evaluate(`(${settingsSource})()`);
        else await reopened.locator('.module-content.active h1').waitFor();
        perf.push(await reopened.evaluate((route) => {
          const nav = performance.getEntriesByType('navigation')[0];
          return { route, dcl: nav.domContentLoadedEventEnd, ready: performance.now() };
        }, id));
      }
    }
    await reopened.goto(full + '&module=overview');
    await reopened.locator('#focus-time:not([hidden])').waitFor();
    await capture(reopened, '33-final-dashboard', 'overview');
    await writeFile(join(output, '../test-final-visual-performance.json'), JSON.stringify(perf, null, 2) + '\n');
    assert.deepEqual(errors, []);
    assert.deepEqual(requests, []);
    console.log('PASS no extension console errors or external page requests');
  } finally {
    await context?.close();
    await rm(profile, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
