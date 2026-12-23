#!/usr/bin/env node
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtemp, mkdir, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { chromium } = require('playwright');
const layout = require('../../src/shared/dashboard-layout.js');

const [extensionPath, evidencePath] = process.argv.slice(2).map(path => resolve(path));
const browserReadiness = join(__dirname, 'dashboard-readiness.js');
const widgetOrder = '.wg-overview-grid > [data-widget]:not([hidden])';

async function run() {
  const profile = await mkdtemp(join(tmpdir(), 'wg-overview-test-'));
  await mkdir(evidencePath, { recursive: true });
  const readiness = await readFile(browserReadiness, 'utf8');
  let context;
  try {
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium', headless: !process.env.DISPLAY, viewport: { width: 1440, height: 900 },
      args: [`--load-extension=${extensionPath}`, `--disable-extensions-except=${extensionPath}`,
        '--proxy-server=http://127.0.0.1:9'],
    });
    context.setDefaultTimeout(8000);
    const requests = [];
    const errors = [];
    context.on('request', request => { if (/^https?:/.test(request.url())) requests.push(request.url()); });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const full = worker.url().replace(/background\.js$/, 'popup.html?view=full&module=overview');
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(key => {
      const get = chrome.storage.local.get.bind(chrome.storage.local);
      const set = chrome.storage.local.set.bind(chrome.storage.local);
      const query = chrome.tabs.query.bind(chrome.tabs);
      const send = chrome.runtime.sendMessage.bind(chrome.runtime);
      window.wgReadErrors = 0;
      window.wgWrites = [];
      window.wgTabQueries = 0;
      window.wgFocusCommands = [];
      chrome.tabs.query = (...args) => { window.wgTabQueries++; return query(...args); };
      chrome.runtime.sendMessage = (message, ...args) => {
        if (message.action === 'focusTimerCommand') window.wgFocusCommands.push(message.command);
        return send(message, ...args);
      };
      chrome.storage.local.get = (keys, ...args) => {
        if (keys === key && (location.search.includes('fail-layout-read') || window.wgReadErrors-- > 0)) {
          return Promise.reject(new Error('synthetic read failure'));
        }
        return get(keys, ...args);
      };
      chrome.storage.local.set = (patch, ...args) => {
        if (Object.hasOwn(patch, key) || Object.hasOwn(patch, 'quickNotes')) {
          window.wgWrites.push(Object.keys(patch));
          if (window.wgFailWrite) return Promise.reject(new Error('synthetic write failure'));
        }
        return set(patch, ...args);
      };
    }, layout.key);
    const locator = selector => page.locator(selector);
    const button = name => page.getByRole('button', { name, exact: true });
    const order = () => locator(widgetOrder).evaluateAll(nodes => nodes.map(node => node.dataset.widget));
    const stored = () => page.evaluate(async key => (await chrome.storage.local.get(key))[key], layout.key);
    const paint = () => page.evaluate(async () => {
      await document.fonts.ready;
      for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame);
    });
    const capture = async (name, selector = '#wg-overview-focus a') => {
      await locator(selector).waitFor();
      await paint();
      const visible = await locator(selector).boundingBox();
      assert.ok(visible && visible.width && visible.height, name);
      const png = await page.screenshot();
      if (selector === '#wg-overview-focus a') {
        const geometry = await page.evaluate(`(${readiness})({route: 'overview'})`);
        execFileSync('python3', ['-B', join(__dirname, 'check_settings_pixels.py'),
          JSON.stringify(geometry), '--route'], { input: png });
      }
      await writeFile(join(evidencePath, name + '.png'), png);
    };
    const open = () => button('Customize').click();
    const waitLayout = expected => page.waitForFunction(({ key, expected }) =>
      chrome.storage.local.get(key).then(result => JSON.stringify(result[key]) === JSON.stringify(expected)),
    { key: layout.key, expected });
    const noOverflow = () => page.evaluate(() => {
      const main = document.querySelector('main');
      const drawer = document.querySelector('.wg-customize-body');
      return document.documentElement.scrollWidth === innerWidth && main.scrollWidth === main.clientWidth &&
        (!drawer.getClientRects().length || drawer.scrollWidth === drawer.clientWidth);
    });

    await page.goto(full);
    await page.waitForFunction(() => document.querySelector('#focus-time').dateTime);
    assert.deepEqual(await order(), layout.widgets.map(widget => widget.id));
    assert.equal(await locator('#wg-context-url').inputValue(), '');
    assert.equal(await locator('.wg-media-empty p').first().textContent(), 'No page media connected');
    assert.equal(await locator('#wg-overview-notes-empty').textContent(), 'No notes yet');
    assert.equal(await page.evaluate(() => window.wgTabQueries), 0);
    assert.equal(await stored(), undefined);
    await capture('overview-context-empty-focus-idle-notes-empty');
    console.log('PASS default widgets, unauthorized context, empty notes, media unavailable');

    const field = locator('#wg-context-url');
    for (const invalid of ['', 'example.test', 'chrome://settings', 'file:///tmp/example',
      'javascript:void(0)', 'https://', 'https://user:password@example.test', 'https://example.test/%zz']) {
      await field.fill(invalid);
      await button('QR code').click();
      assert.equal(await field.getAttribute('aria-invalid'), 'true', invalid);
      assert.equal(await locator('#wg-context-code canvas').count(), 0);
    }
    const address = 'https://example.test/guide?view=overview';
    await field.fill(address);
    await button('Copy link').click();
    await page.waitForFunction(() => document.querySelector('#wg-context-status').textContent.startsWith('Link copied'));
    await button('QR code').click();
    await locator('#wg-context-code canvas').waitFor();
    await capture('overview-context-valid-local-qr', '#wg-context-code canvas');
    if (process.env.WG_QR_DECODE === '1') {
      const image = await locator('#wg-context-code canvas').screenshot();
      const qr = join(profile, 'synthetic-qr.png');
      await writeFile(qr, image);
      assert.equal(execFileSync('zbarimg', ['--quiet', '--raw', qr]).toString().trim(), address);
    }
    await field.fill('');
    assert.equal(await locator('#wg-context-code canvas').count(), 0);
    console.log('PASS validation, clipboard, local QR and input-change clearing');

    await button('Customize').focus();
    await page.keyboard.press('Enter');
    await locator('#wg-customize-dialog[open]').waitFor();
    assert.equal(await button('Cancel').evaluate(node => node === document.activeElement), true);
    for (let index = 0; index < 36; index++) {
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement === document.body ||
        Boolean(document.activeElement.closest('#wg-customize-dialog'))), true);
    }
    await page.keyboard.press('Control+k');
    assert.equal(await locator('#wg-command-palette').isVisible(), false);
    await button('Cancel').focus();
    await capture('overview-customize-keyboard-focus', '#wg-customize-close');
    await page.getByRole('checkbox', { name: 'Media', exact: true }).uncheck();
    await page.keyboard.press('Escape');
    assert.equal(await button('Customize').evaluate(node => node === document.activeElement), true);
    assert.deepEqual(await order(), layout.widgets.map(widget => widget.id));
    assert.equal(await stored(), undefined);
    console.log('PASS keyboard modal, containment, Escape, focus restoration and Cancel');

    await open();
    await page.getByRole('checkbox', { name: 'Media', exact: true }).uncheck();
    await page.getByLabel('Quick Notes width').selectOption('full');
    await locator('[data-widget-row=notes] [data-command=up]').click();
    await button('Remove QR Code').click();
    await page.getByLabel('Available shortcuts').selectOption('media');
    await button('Add').click();
    await locator('#wg-customize-tools [data-item=media][data-command=up]').click();
    await capture('overview-customize-tools-and-widget-width', '#wg-customize-apply');
    await page.evaluate(() => { window.wgFailWrite = true; });
    await button('Apply').click();
    await page.waitForFunction(() => document.querySelector('#wg-customize-status').textContent.includes('Could not save'));
    assert.equal(await stored(), undefined);
    await capture('overview-customize-save-error', '#wg-customize-status');
    await page.evaluate(() => { window.wgFailWrite = false; });
    await button('Apply').click();
    await locator('#wg-customize-dialog').waitFor({ state: 'hidden' });
    const custom = layout.defaults();
    custom.widgets.find(widget => widget.id === 'media').visible = false;
    custom.widgets.find(widget => widget.id === 'notes').size = 'full';
    layout.move(custom.widgets, 3, 2);
    custom.tools = ['color', 'password', 'media', 'quicknotes'];
    await waitLayout(custom);
    assert.deepEqual(await order(), ['context', 'focus', 'notes', 'tools']);
    await capture('overview-hidden-media-reordered-resized');
    await page.reload();
    await locator('#wg-quick-tools [data-route=media]').waitFor();
    assert.deepEqual(await order(), ['context', 'focus', 'notes', 'tools']);
    assert.deepEqual(await stored(), custom);
    await open();
    await locator('[data-widget-row=media] .wg-drag-handle').dragTo(locator('[data-widget-row=context]'));
    assert.equal(await locator('#wg-customize-widgets li').first().getAttribute('data-widget-row'), 'media');
    await capture('overview-drag-reorder', '#wg-customize-close');
    await button('Reset to defaults').click();
    await button('Apply').click();
    await waitLayout(layout.defaults());
    await capture('overview-restored-defaults');
    console.log('PASS reorder by button and drag, visibility, width, write failure, Apply, reload and reset');

    assert.equal(await locator('#wg-focus-face').count(), 1);
    await page.getByRole('link', { name: 'Focus settings' }).click();
    await locator('#focus-minutes').fill('1');
    await page.locator('nav [data-route=overview]').click();
    await locator('#wg-focus-primary').click();
    await page.waitForFunction(() => document.querySelector('#wg-focus-primary span').textContent === 'Pause');
    await page.waitForFunction(() => document.querySelector('#focus-progress-ruler progress').value >= .12, null, { timeout: 15_000 });
    await page.mouse.move(0, 0);
    await capture('overview-focus-running');
    await locator('#wg-focus-primary').click();
    await page.waitForFunction(() => document.querySelector('#wg-focus-primary span').textContent === 'Resume');
    const paused = await locator('#focus-time').textContent();
    await capture('overview-focus-paused');
    await page.getByRole('link', { name: 'Focus settings' }).click();
    assert.equal(await locator('#wg-utilities-focus #wg-focus-face').count(), 1);
    assert.equal(await locator('#focus-time').textContent(), paused);
    await page.locator('nav [data-route=overview]').click();
    await locator('#wg-overview-focus #wg-focus-face').waitFor();
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#wg-focus-primary span').textContent === 'Resume');
    assert.equal(await locator('#focus-time').textContent(), paused);
    await locator('#wg-focus-primary').click();
    await page.waitForFunction(() => document.querySelector('#wg-focus-primary span').textContent === 'Pause');
    await locator('#wg-focus-reset').click();
    await page.waitForFunction(() => document.querySelector('#wg-focus-primary span').textContent === 'Start');
    assert.deepEqual((await page.evaluate(() => window.wgFocusCommands)).filter(command => command !== 'getState'),
      ['resume', 'reset']);
    assert.equal(await page.evaluate(async () => (await chrome.alarms.getAll()).some(alarm => alarm.name.startsWith('wg-focus-'))), false);
    console.log('PASS single Focus face, progress, pause, route and reload sync, resume and reset');

    await page.getByRole('link', { name: 'Edit notes' }).click();
    const notes = locator('#quick-notes-textarea');
    assert.equal(await notes.evaluate(node => node === document.activeElement), true);
    const text = '<b>Install notes</b>\nGözden geçir · 日本語\n' + 'Long preview line '.repeat(64);
    for (const value of ['Draft', 'Draft two', text]) await notes.fill(value);
    await page.locator('nav [data-route=overview]').click();
    assert.equal(await locator('#wg-overview-notes-text b').count(), 0);
    assert.ok((await locator('#wg-overview-notes-text').textContent()).startsWith('<b>Install notes</b>\nGözden geçir'));
    await page.waitForFunction(text => chrome.storage.local.get('quickNotes').then(data => data.quickNotes === text), text);
    await capture('overview-notes-populated');
    await page.reload();
    await locator('#wg-overview-notes-text').waitFor();
    await page.getByRole('link', { name: 'Edit notes' }).click();
    assert.equal(await notes.inputValue(), text);
    await page.evaluate(() => { window.wgFailWrite = true; });
    await notes.fill('Recoverable draft');
    await page.getByText('Could not save notes: synthetic write failure').waitFor();
    assert.equal(await notes.inputValue(), 'Recoverable draft');
    assert.equal(await page.evaluate(async () => (await chrome.storage.local.get('quickNotes')).quickNotes), text);
    await page.evaluate(() => { window.wgFailWrite = false; });
    await button('Save').click();
    await page.waitForFunction(() => chrome.storage.local.get('quickNotes').then(data => data.quickNotes === 'Recoverable draft'));
    await page.locator('nav [data-route=overview]').click();
    await page.evaluate(() => chrome.storage.local.set({ quickNotes: 'External synthetic update\nSecond line' }));
    await page.waitForFunction(() => document.querySelector('#wg-overview-notes-text').textContent.includes('External synthetic'));
    console.log('PASS safe multiline Unicode notes, rapid editing, route changes, reload, sync and recoverable failure');

    for (const startingSidebar of ['expanded', 'collapsed']) {
      await page.evaluate(value => chrome.storage.local.set({ 'wg.dashboard.sidebar': value }), startingSidebar);
      await page.reload();
      await locator('#focus-time:not([hidden])').waitFor();
      for (const [width, height] of [[1920, 1080], [1440, 900], [1366, 768], [1280, 800], [1024, 768],
        [900, 700], [768, 1024], [600, 800], [420, 800], [360, 800], [320, 740]]) {
        await page.setViewportSize({ width, height });
        assert.equal(await noOverflow(), true, `${startingSidebar} ${width} × ${height}`);
        if (startingSidebar === 'expanded' && [420, 360].includes(width)) {
          await capture(`overview-${width}-responsive`);
          await open();
          await locator('#wg-customize-dialog[open]').waitFor();
          assert.equal(await noOverflow(), true, `Customize at ${width}`);
          await capture(`overview-${width}-customize`, '#wg-customize-apply');
          await page.keyboard.press('Escape');
        }
      }
    }
    const invalid = { version: 1, widgets: [{ id: 'notes', size: 'huge' }, { id: 'notes', visible: false }],
      tools: ['removed', 'color', 'color'] };
    await page.evaluate(({ key, invalid }) => chrome.storage.local.set({ [key]: invalid }), { key: layout.key, invalid });
    await page.reload();
    await locator('#wg-quick-tools a:only-child').waitFor();
    assert.equal(await locator('[data-widget=notes]').getAttribute('data-size'), 'pair');
    assert.deepEqual(await stored(), invalid);
    await open();
    await button('Reset to defaults').click();
    await button('Apply').click();
    await waitLayout(layout.defaults());
    await page.goto(full + '&fail-layout-read=1');
    await open();
    await locator('#wg-customize-dialog[open]').waitFor();
    assert.equal(await button('Apply').isDisabled(), true);
    assert.match(await locator('#wg-customize-status').textContent(), /Could not load preferences/);
    await page.keyboard.press('Escape');
    await page.goto(full);
    assert.deepEqual(await stored(), layout.defaults());
    assert.deepEqual(requests, []);
    assert.deepEqual(errors, []);
    assert.equal(await page.evaluate(() => window.wgTabQueries), 0);
    console.log('PASS 22 responsive cases, narrow Customize, read failure, no unrelated tab discovery or external requests');
  } finally {
    await context?.close();
    await rm(profile, { recursive: true, force: true });
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
