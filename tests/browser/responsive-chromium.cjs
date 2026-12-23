const assert = require('node:assert/strict');
const { mkdtemp, mkdir, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { chromium } = require('playwright');
const { routes } = require('../../src/shared/dashboard-routes.js');

const [extension, output] = process.argv.slice(2).map(path => resolve(path));
const widths = [320, 351, 352, 353, 360, 375, 390, 420, 431, 432, 433, 480, 600, 719, 720, 721,
  768, 820, 895, 896, 897, 900, 1024, 1280, 1366, 1440, 1536, 1920, 2560, 3440];
const compactSizes = [[320, 400], [320, 560], [340, 480], [360, 520], [375, 560],
  [380, 400], [380, 560], [380, 600], [400, 600], [420, 600]];
const settledFrame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));

function inspect(modal = null) {
  const root = document.documentElement;
  const main = document.querySelector('#wg-main');
  const panel = modal ? document.querySelector(modal) : document.querySelector('.module-content.active');
  const regions = [main, panel, document.querySelector('#wg-toolbar')];
  const issues = [];
  for (const region of regions) {
    if (region?.clientWidth && region.scrollWidth > region.clientWidth + 1) {
      issues.push([region.id || 'active panel', 'overflow', region.scrollWidth, region.clientWidth]);
    }
  }
  if (root.scrollWidth > innerWidth + 1) issues.push(['document', 'overflow', root.scrollWidth, innerWidth]);
  const area = (modal ? panel : main)?.getBoundingClientRect();
  for (const control of panel?.querySelectorAll('button, input:not([type=hidden]), select, textarea, [role=switch]') || []) {
    const bounds = control.getBoundingClientRect();
    if (!bounds.height || !bounds.width || control.closest('[hidden]') || getComputedStyle(control).visibility === 'hidden') continue;
    if (bounds.left < area.left - 1 || bounds.right > Math.min(area.right, innerWidth) + 1) {
      issues.push([control.id || control.getAttribute('aria-label') || control.textContent.trim(), 'outside', bounds.left, bounds.right]);
    }
  }
  const search = document.querySelector('#wg-tool-search span');
  let searchLines = 0;
  if (search?.getClientRects().length) {
    const range = document.createRange();
    range.selectNodeContents(search);
    searchLines = range.getClientRects().length;
  }
  return { viewport: [innerWidth, innerHeight], dpr: devicePixelRatio, scroll: main.scrollHeight, searchLines, issues };
}

async function run() {
  const profile = await mkdtemp(join(tmpdir(), 'wg-responsive-'));
  await mkdir(output, { recursive: true });
  let context;
  const data = { matrix: [], zoom: [], requests: [], pageErrors: [] };
  try {
    context = await chromium.launchPersistentContext(profile, { channel: 'chromium',
      viewport: { width: 1440, height: 900 },
      args: [`--load-extension=${extension}`, `--disable-extensions-except=${extension}`, '--proxy-server=http://127.0.0.1:9'],
    });
    context.on('request', request => {
      if (/^https?:/.test(request.url())) data.requests.push(new URL(request.url()).hostname);
    });
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const origin = new URL(worker.url());
    const page = await context.newPage();
    page.on('pageerror', error => data.pageErrors.push(error.message));
    const storage = values => worker.evaluate(values => chrome.storage.local.set(values), values);
    await storage({ quickNotes: 'Synthetic review\nالعربية 日本語\n' + 'Text with line breaks.\n'.repeat(20),
      colorHistory: ['#ff761b', '#243243'] });
    const viewport = (width, height) => page.setViewportSize({ width, height });
    const open = async path => {
      await page.goto(new URL(path, origin).href);
      await page.locator('#wg-workspace[data-ready="true"]').waitFor();
      await page.evaluate(() => document.fonts.ready);
    };
    const shot = name => page.screenshot({ path: join(output, name + '.png'), animations: 'disabled' });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    for (const { id } of routes) {
      await viewport(1440, 900);
      await open('popup.html?view=full&module=' + id);
      if (id === 'settings') await page.locator('#permission-capabilities button').first().waitFor();
      if (id === 'overview') await page.locator('#focus-time:not([hidden])').waitFor();
      await shot('dashboard-' + id + '-1440');
      for (const width of widths) {
        const height = width <= 480 ? 400 : 900;
        await viewport(width, height);
        data.matrix.push({ mode: 'dashboard', route: id, ...await page.evaluate(inspect) });
      }
      await viewport(320, 400);
      await shot('dashboard-' + id + '-320');
    }

    for (const id of ['compact-home', 'compact-tools', ...routes.filter(route => route.id !== 'overview').map(route => route.id)]) {
      await viewport(380, 560);
      await storage({ lastActiveModule: id === 'compact-tools' ? 'overview' : id });
      await open('popup.html');
      if (id === 'compact-tools') await page.getByRole('button', { name: 'All tools' }).click();
      if (id === 'settings') await page.locator('#permission-capabilities button').first().waitFor();
      if (id === 'compact-home') await page.locator('#focus-time:not([hidden])').waitFor();
      assert.equal(await page.locator('.module-content.active').getAttribute('data-module'), id);
      await shot('compact-' + id + '-380');
      for (const [width, height] of compactSizes) {
        await viewport(width, height);
        data.matrix.push({ mode: 'compact', route: id, ...await page.evaluate(inspect) });
      }
    }

    for (const [width, height] of [[320, 400], [432, 360], [896, 400], [1440, 900], [3440, 900]]) {
      await viewport(width, height);
      await open('popup.html?view=full&module=overview');
      await page.keyboard.press('Control+k');
      await page.locator('#wg-command-input').fill('notes');
      data.matrix.push({ mode: 'dialog', route: 'palette', ...await page.evaluate(inspect, '#wg-command-palette') });
      if (width === 320) await shot('dialog-palette-320');
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('#wg-command-palette').evaluate(dialog => !dialog.open), true);
      await page.locator('#wg-customize').click();
      data.matrix.push({ mode: 'dialog', route: 'customize', ...await page.evaluate(inspect, '#wg-customize-dialog') });
      if (width === 320 || width === 1440) await shot('dialog-customize-' + width);
      await page.keyboard.press('Escape');
    }

    // Supply disposable cookie state so the permission-gated dialog can be measured.
    await page.addInitScript(() => {
      if (!location.search.includes('fixture-cookies')) return;
      chrome.tabs.query = async () => [{ id: 1, url: 'https://example.test/guide', title: 'Synthetic review' }];
      chrome.permissions.contains = async () => true;
      const send = chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage = (message, ...args) => message.action === 'getCookies' ?
        Promise.resolve({ cookies: [{ name: 'fixture_' + 'scope'.repeat(40), value: 'مثال', domain: 'example.test', path: '/' }] }) :
        send(message, ...args);
    });
    for (const [route, trigger, modal] of [
      ['cookies', '#import-cookies-btn', '#import-modal'],
      ['utils', '#view-whitelist-btn', '#whitelist-modal'],
    ]) {
      await viewport(320, 400);
      if (route === 'cookies') {
        await storage({ lastActiveModule: 'cookies' });
        await open('popup.html?fixture-cookies');
      } else {
        await open('popup.html?view=full&module=' + route);
      }
      await page.locator(trigger).click({ timeout: 5000 });
      data.matrix.push({ mode: 'dialog', route, ...await page.evaluate(inspect, modal) });
      await shot('dialog-' + route + '-320');
      await page.keyboard.press('Escape');
      assert.equal(await page.locator(trigger).evaluate(button => document.activeElement === button), true);
    }

    await viewport(1280, 900);
    await open('options.html');
    for (const zoom of [.8, 1, 1.25, 1.5, 1.75, 2, 4]) {
      try {
        const actual = await page.evaluate(async value => {
          const { id } = await chrome.tabs.getCurrent();
          await chrome.tabs.setZoom(id, value);
          return chrome.tabs.getZoom(id);
        }, zoom);
        await page.evaluate(settledFrame);
        data.zoom.push({ zoom, actual, ...await page.evaluate(inspect) });
        if (zoom === 4) await shot('options-400-percent');
      } catch (error) {
        data.zoom.push({ zoom, unavailable: error.message });
      }
    }
    await page.evaluate(async () => {
      const { id } = await chrome.tabs.getCurrent();
      await chrome.tabs.setZoom(id, 1);
    }).catch(() => {});
    await page.emulateMedia({ forcedColors: 'active' });
    await page.locator('#permission-capabilities button').first().focus();
    await shot('options-forced-colors-focus');

    const failures = [...data.matrix, ...data.zoom].filter(record => record.issues?.length);
    console.log(`${data.matrix.length} geometry cases, ${data.zoom.length} real zoom probes, ${failures.length} geometry findings`);
    assert.deepEqual(data.requests, []);
    assert.deepEqual(data.pageErrors, []);
    assert.deepEqual(failures, []);
  } finally {
    await writeFile(join(output, 'geometry.json'), JSON.stringify(data, null, 2) + '\n');
    await context?.close();
    await rm(profile, { recursive: true, force: true });
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
