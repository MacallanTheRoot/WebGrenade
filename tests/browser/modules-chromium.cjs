#!/usr/bin/env node
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtemp, mkdir, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { chromium } = require('playwright');
const { compactRoutes, tools } = require('../../src/shared/dashboard-routes.js');

const [extension, output] = process.argv.slice(2).map(path => resolve(path));
const sizes = {
  dashboard: [[1920, 1080], [1440, 900], [1366, 768], [1280, 800], [1024, 768], [900, 700],
    [768, 1024], [600, 800], [420, 800], [360, 800]],
  compact: [[320, 400], [340, 480], [360, 520], [380, 560], [400, 600], [420, 600], [380, 400], [380, 600]],
};
const active = '.module-content.active';
const note = 'Field notes\nالعربية 日本語\n<em>Literal text</em>\n' + 'Long sentence. '.repeat(100);
const longCookieName = 'synthetic_' + 'scope'.repeat(35);
const syntheticUrl = 'https://example.test/guide?view=module';
const sourceTitle = 'An instrument for quiet work';

function inspectGeometry() {
  const main = document.querySelector('main');
  const panel = document.querySelector('.wg-module.active');
  const controls = [...panel.querySelectorAll('button, input:not([type="checkbox"]), textarea, select, [role="switch"]')];
  const issues = [];
  const min = Math.min;
  for (const control of controls) {
    if (control.type === 'hidden' || !control.getClientRects().length) continue;
    const box = control.getBoundingClientRect();
    const bounds = main.getBoundingClientRect();
    const ref = control.id || control.textContent.trim() || control.getAttribute('aria-label');
    if (control.matches('[role="switch"]')) {
      const track = control.nextElementSibling.getBoundingClientRect();
      if (track.width < 32 || track.height < 18) issues.push([ref, 'collapsed switch', track.width, track.height]);
      continue;
    }
    if (box.width < 24 || box.height < 16) issues.push([ref, 'collapsed control', box.width, box.height]);
    if (box.left < bounds.left - 1 || box.right > min(innerWidth, bounds.right) + 1) {
      issues.push([ref, 'outside horizontal bounds', box.left, box.right]);
    }
    if (!control.matches('button') || control.querySelector('svg')) continue;
    const walk = document.createTreeWalker(control, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      for (const word of node.textContent.matchAll(/\S+/g)) {
        if (word[0].length > 28) continue;
        const range = document.createRange();
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        const boxes = [...range.getClientRects()];
        if (boxes.length > 1 || boxes.some(text => text.left < box.left - 1 || text.right > box.right + 1)) {
          issues.push([ref, 'broken or clipped word', word[0]]);
        }
      }
    }
  }
  if (document.documentElement.scrollWidth > innerWidth + 1 || main.scrollWidth > main.clientWidth + 1) {
    issues.push(['horizontal overflow', document.documentElement.scrollWidth, main.scrollWidth, main.clientWidth]);
  }
  return { width: innerWidth, height: innerHeight, controls: controls.filter(el => el.getClientRects().length).length,
    mainWidth: main.clientWidth, scrollHeight: main.scrollHeight, issues };
}

async function run() {
  const profile = await mkdtemp(join(tmpdir(), 'wg-modules-'));
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium', timezoneId: 'Europe/Istanbul', args: [`--load-extension=${extension}`, `--disable-extensions-except=${extension}`,
      '--proxy-server=http://127.0.0.1:9'],
  });
  const records = [];
  const errors = [];
  const requests = [];
  await mkdir(output, { recursive: true });
  try {
    context.setDefaultTimeout(6000);
    context.on('request', request => { if (/^https?:/.test(request.url())) requests.push(request.url()); });
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const root = new URL('popup.html', worker.url()).href;
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    const locator = selector => page.locator(selector);
    const storage = data => worker.evaluate(data => chrome.storage.local.set(data), data);
    const open = async (route, mode) => {
      if (mode === 'compact') await storage({ lastActiveModule: route });
      await page.goto(root + (mode === 'dashboard' ? '?view=full&module=' + route : ''));
      await locator('#wg-workspace[data-ready]').waitFor();
      assert.equal(await locator(active).getAttribute('data-module'), route);
    };
    const capture = async name => {
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      await page.screenshot({ path: join(output, name + '.png') });
    };
    await storage({ quickNotes: note, colorHistory: ['#ffffff', '#111519', '#ff761b', '#376878'] });
    await worker.evaluate(cache => chrome.storage.session.set({ geniusLyricsCache: cache }), {
      cacheId: 'synthetic', artist: 'Map Room', song: 'Night station', savedAt: Date.now(),
      lyricsText: 'The rail is quiet at the turn.\nBlue windows hold the morning.\n\nWe carry one light home.' });

    // Ordinary route entries, with representative mixed-direction text, saved swatches and cached lyrics.
    for (const [mode, viewports] of Object.entries(sizes)) {
      for (const route of compactRoutes) {
        await open(route.id, mode);
        if (route.id === 'settings') await locator('#permission-capabilities button').first().waitFor();
        if (route.id === 'color') await locator('.color-history-item').first().waitFor();
        assert.equal(await locator(active).locator('h1').count(), 1);
        for (const [width, height] of viewports) {
          await page.setViewportSize({ width, height });
          records.push({ mode, route: route.id, ...await page.evaluate(inspectGeometry) });
        }
      }
    }
    console.log(`Measured ${records.length} route and viewport combinations`);

    await page.setViewportSize({ width: 320, height: 400 });
    await open('settings', 'compact');
    await locator('#permission-capabilities button').first().focus();
    await capture('settings-permissions-320-keyboard');
    await page.emulateMedia({ forcedColors: 'active' });
    await capture('settings-permissions-320-forced-colors');
    await page.emulateMedia({ forcedColors: 'none' });
    await locator('#toggle-advanced-btn').click();
    assert.equal(await locator('#toggle-advanced-btn').getAttribute('aria-expanded'), 'true');
    await locator('#save-settings-btn').click();
    await page.getByRole('status').filter({ hasText: 'Enter a RapidAPI key' }).waitFor();
    await capture('settings-validation-error');
    await locator('#api-key-input').fill('fixture-key-not-sent');
    await locator('#api-host-input').fill('youtube-media-downloader.p.rapidapi.com');
    await locator('#endpoint-path').fill('/v2/video/details');
    await locator('#save-settings-btn').click();
    await locator('#settings-status').filter({ hasText: 'configuration saved' }).waitFor();
    await open('settings', 'dashboard');
    assert.equal(await locator('#api-key-input').getAttribute('type'), 'password');
    await page.waitForFunction(() => document.querySelector('#api-key-input').value.length > 0);
    console.log('PASS permission buttons, keyboard focus, forced colors, advanced disclosure, validation and masked reload');

    await page.setViewportSize({ width: 380, height: 560 });
    await open('link', 'compact');
    assert.equal(await locator('#qr-container canvas').count(), 0);
    for (const value of [syntheticUrl, '文字 café العربية', 'file:///local-synthetic', 'https://example.test/' + 'x'.repeat(450)]) {
      await locator('#current-url').fill(value);
      await locator('#qr-container canvas').waitFor();
    }
    await locator('#current-url').fill(syntheticUrl);
    await locator('#qr-container canvas').scrollIntoViewIfNeeded();
    await capture('links-local-qr');
    if (process.env.WG_QR_DECODE === '1') {
      const path = join(profile, 'qr.png');
      await locator('#qr-container canvas').screenshot({ path });
      assert.equal(execFileSync('zbarimg', ['--quiet', '--raw', path], { encoding: 'utf8' }).trim(), syntheticUrl);
    }
    await locator('#current-url').fill('x'.repeat(15000));
    await locator('#qr-container canvas').waitFor({ state: 'hidden' });
    await locator('#current-url').fill('');
    assert.equal(await locator('#qr-container canvas').count(), 0);
    console.log('PASS local QR, Unicode, arbitrary QR text, long text and empty reset');

    await storage({ linkHistory: [{ shortened: 'https://is.gd/fixture', timestamp: 1780000000000 }] });
    await open('link', 'compact');
    const historyCopy = page.getByRole('button', { name: 'Copy https://is.gd/fixture' });
    await historyCopy.waitFor();
    await page.evaluate(() => {
      navigator.clipboard.writeText = async () => { throw new Error('Synthetic clipboard denial'); };
      document.execCommand = () => false;
    });
    await historyCopy.click();
    await locator('#toast-container').filter({ hasText: 'Clipboard unavailable.' }).waitFor();
    assert.equal(await historyCopy.evaluate(button => button === document.activeElement), true);
    await page.getByRole('button', { name: 'Delete https://is.gd/fixture' }).click();
    await locator('#link-history-list').filter({ hasText: 'No shortened links yet' }).waitFor();
    console.log('PASS existing link history, clipboard denial, focus restoration and row deletion');


    await open('quicknotes', 'compact');
    assert.equal(await locator('#quick-notes-textarea').inputValue(), note);
    await locator('#quick-notes-textarea').fill(note + 'First draft');
    await locator('#quick-notes-textarea').fill(note + 'Final draft');
    await page.waitForFunction(expected => chrome.storage.local.get('quickNotes').then(result => result.quickNotes === expected), note + 'Final draft');
    await capture('notes-multilingual-edit');
    page.once('dialog', dialog => dialog.dismiss());
    await locator('#quick-notes-clear-btn').click();
    assert.ok((await locator('#quick-notes-textarea').inputValue()).endsWith('Final draft'));
    await open('overview', 'dashboard');
    await locator('#wg-overview-notes-text').waitFor();
    assert.match(await locator('#wg-overview-notes-text').textContent(), /Field notes/);
    console.log('PASS notes serialization, literal multiline content, cancellation and Overview continuity');

    await open('utils', 'compact');
    await locator('#focus-start-btn').click();
    await locator('#focus-reset-btn:enabled').waitFor();
    await capture('utilities-running');
    await locator('#focus-reset-btn').click();
    await locator('#view-whitelist-btn').click();
    await locator('#whitelist-modal[open]').waitFor();
    await page.keyboard.press('Escape');
    const whitelist = locator('#whitelist-modal');
    assert.equal(await whitelist.evaluate(dialog => !dialog.open && dialog.inert && !dialog.matches(':modal')), true);
    await whitelist.waitFor({ state: 'hidden', timeout: 700 });
    assert.equal(await locator('#whitelist-modal').isVisible(), false);
    assert.equal(await locator('#view-whitelist-btn').evaluate(button => button === document.activeElement), true);
    console.log('PASS authoritative Focus controls and native dialog keyboard/focus behavior');

    await storage({ lastActiveModule: 'overview' });
    await open('compact-home', 'compact');
    for (const item of tools) {
      await locator('#wg-compact-query').fill(item.label);
      const result = page.getByRole('option', { name: new RegExp(item.label, 'i') }).first();
      await result.click();
      assert.equal(await locator(active).getAttribute('data-module'), item.id);
      assert.equal(await page.evaluate(() => document.activeElement.id), item.target);
      await locator('#wg-compact-back').click();
    }
    await locator('#wg-compact-query').fill('qr');
    await capture('compact-search-qr');
    console.log('PASS every registry subtool and Home return');

    // Synthetic page and cookie results are injected only in this disposable document.
    await page.addInitScript(({ cookieName, articleTitle }) => {
      chrome.tabs.query = async () => [{ id: 1, url: 'https://example.test/guide', title: articleTitle }];
      chrome.permissions.contains = async () => true;
      const send = chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage = async (message, ...args) => {
        if (message.action === 'getCookies') return { cookies: [
          { name: 'first', value: 'fixture-only', domain: 'example.test', path: '/' },
          { name: cookieName, value: 'disposable-example', domain: 'example.test', path: '/', secure: true },
          { name: 'encoded', value: '%7B%22a%22%3A%22b%3Bc%22%7D', domain: 'example.test', path: '/',
            sameSite: 'unspecified', expirationDate: 1893456042 },
        ] };
        if (message.action === 'setCookie') {
          (globalThis.savedCookies ??= []).push(message.cookie);
          return { success: true };
        }
        return send(message, ...args);
      };
    }, { cookieName: longCookieName, articleTitle: sourceTitle });
    await open('cookies', 'compact');
    await locator('#cookie-search').fill('synthetic');
    await locator('.cookie-edit-btn').click();
    assert.equal(await locator('#edit-cookie-name').inputValue(), longCookieName);
    await capture('cookies-filtered-long-name');
    await locator('#cancel-edit-cookie-btn').click();
    await locator('#import-cookies-btn').click();
    await locator('#import-modal[open]').waitFor();
    await capture('cookies-native-import-dialog');
    await page.keyboard.press('Escape');
    assert.equal(await locator('#import-cookies-btn').evaluate(button => button === document.activeElement), true);
    console.log('PASS filtered cookie targets the correct synthetic row and import focus restores');

    // Saving must preserve everything the user did not change.
    const editEncoded = async change => {
      await locator('#cookie-search').fill('encoded');
      await locator('.cookie-edit-btn').click();
      await change?.();
      await locator('#save-cookie-btn').click();
      await locator('#cookie-edit-form').waitFor({ state: 'hidden' });
      return page.evaluate(() => globalThis.savedCookies.at(-1));
    };
    const format = () => locator('#format-cookie-value-btn').click();
    const value = locator('#edit-cookie-value');
    const stored = '%7B%22a%22%3A%22b%3Bc%22%7D';
    const untouched = await editEncoded(async () => {
      assert.equal(await value.inputValue(), stored);
      assert.equal(await locator('#edit-cookie-expiry').inputValue(), '2030-01-01T03:00');
    });
    assert.equal(untouched.value, stored);
    assert.equal(untouched.expirationDate, 1893456042);
    assert.equal(untouched.sameSite, 'unspecified');
    assert.equal((await editEncoded(async () => { await format(); await format(); })).value, stored);
    const edited = await editEncoded(async () => {
      await format();
      await format();
      await value.fill((await value.inputValue()).replace('b;c', 'd;e'));
      await locator('#edit-cookie-expiry').fill('2030-01-01T04:00');
    });
    assert.equal(edited.value, encodeURIComponent('{"a":"d;e"}'));
    assert.equal(edited.expirationDate, 1893459600);
    await locator('#add-cookie-btn').click();
    assert.equal(await locator('#cookie-form-title').textContent(), 'Add Cookie');
    assert.equal(await value.inputValue(), '');
    assert.equal(await locator('#edit-cookie-samesite option[value="unspecified"]').getAttribute('hidden'), '');
    console.log('PASS cookie edits keep encoded values, SameSite and the local expiry');

    // Cookie text comes from the site and must stay one shell word.
    await page.evaluate(() => {
      const send = chrome.runtime.sendMessage;
      chrome.runtime.sendMessage = async (message, ...args) => message.action === 'getCookies'
        ? { cookies: [{ name: 'a', value: "1'$(id)`id`\"" }, { name: 'b', value: '2' }] } : send(message, ...args);
      globalThis.copyToClipboard = async text => { globalThis.copiedText = text; return true; };
    });
    await locator('#export-curl-btn').click();
    await page.waitForFunction(() => globalThis.copiedText);
    const words = execFileSync('sh', ['-c', `curl() { printf '%s\\n' "$@"; }; ${await page.evaluate(() => globalThis.copiedText)}`],
      { encoding: 'utf8' }).trimEnd().split('\n');
    assert.deepEqual(words, ['-H', "Cookie: a=1'$(id)`id`\"; b=2", 'https://example.test']);
    console.log('PASS cURL export quotes site-controlled cookie text');

    await storage({ securityHubRules: { length: 20, includeUppercase: true, includeLowercase: false, includeNumbers: true,
      includeSymbols: false, minUppercase: 0, minLowercase: 0, minNumbers: 18, minSymbols: 5 } });
    await open('password', 'dashboard');
    await page.waitForFunction(() => /^[A-Z0-9]{20}$/.test(document.querySelector('#generated-password').value));
    assert.ok((await locator('#generated-password').inputValue()).replace(/\D/g, '').length >= 18);
    await locator('#rule-min-uppercase').fill('9');
    assert.equal(await locator('#generated-password').inputValue(), '');
    assert.match(await locator('#password-rule-status').textContent(), /27 characters/);
    await capture('password-rules-conflict');
    await locator('#rule-min-uppercase').fill('2');
    assert.equal((await locator('#generated-password').inputValue()).length, 20);
    await page.waitForFunction(() => chrome.storage.local.get('securityHubRules').then(data => data.securityHubRules.minUppercase === 2));
    assert.equal(await locator('#legacy-passwords').isVisible(), false);
    console.log('PASS password minimums restore, validate and persist');

    // Controls without an implementation stay absent, and actions share the product typeface.
    assert.equal(await locator('#security-nuke-btn, .wg-password-unavailable').count(), 0);
    assert.equal(await locator('#focus-blocked-sites').getAttribute('placeholder'), 'facebook.com\nyoutube.com');
    const fonts = await page.evaluate(() => [...new Set([...document.querySelectorAll('.wg-module :is(.btn, .btn-text)')]
      .map(button => getComputedStyle(button).fontFamily))]);
    assert.equal(fonts.length, 1, fonts.join(' | '));
    console.log('PASS unavailable controls are absent and module actions share one typeface');

    assert.deepEqual(errors, []);
    assert.deepEqual(requests, []);
    assert.ok(records.every(record => record.issues.length === 0), JSON.stringify(records.filter(record => record.issues.length)));
  } finally {
    await writeFile(join(output, 'geometry.json'), JSON.stringify({ records, errors, requests }, null, 2) + '\n');
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
