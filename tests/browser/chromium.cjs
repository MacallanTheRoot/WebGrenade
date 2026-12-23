const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require('playwright');

const cases = require('./smoke-cases.json');
const [extension, scratch, tier] = process.argv.slice(2);
const { WG_FIXTURE_ORIGIN: origin, WG_FIXTURE_PROXY: proxy } = process.env;
const errors = [];
let failed = 0;
let passed = 0;

async function scenario(name, run) {
  try {
    await run();
    passed++;
    console.log('PASS ' + name);
  } catch (error) {
    failed++;
    console.error('FAIL ' + name + ': ' + error.message.replaceAll(scratch, '[temporary browser workspace]'));
  }
}

async function open() {
  const context = await chromium.launchPersistentContext(join(scratch, 'chromium-profile'), {
    ...(process.env.WG_CHROMIUM_BINARY ? { executablePath: process.env.WG_CHROMIUM_BINARY } : { channel: 'chromium' }),
    headless: tier !== 'full',
    timeout: 15000,
    downloadsPath: scratch,
    args: [
      '--enable-unsafe-extension-debugging',
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
      `--proxy-server=${proxy}`,
    ],
  });
  context.setDefaultTimeout(7000);
  context.on('weberror', event => {
    if (event.page()?.url().startsWith('chrome-extension:')) errors.push('uncaught extension exception');
  });
  context.on('console', message => {
    if (message.type() === 'error' && message.location().url.startsWith('chrome-extension:')) {
      errors.push('extension console error');
    }
  });
  return context;
}

async function workerRoot(context) {
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const { protocol, host } = new URL(worker.url());
  return protocol + '//' + host;
}

async function png(download, path) {
  await download.saveAs(path);
  const data = await readFile(path);
  assert.equal(data.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.ok(data.readUInt32BE(16) >= 100 && data.readUInt32BE(20) >= 100, 'QR PNG dimensions');
  if (process.env.WG_QR_DECODE === '1') {
    const decoded = execFileSync('zbarimg', ['--quiet', '--raw', path], { encoding: 'utf8', timeout: 5000 });
    assert.equal(decoded.trim(), origin + '/page?q=synthetic#qr');
    console.log('  Independent QR payload decode verified');
  }
}

async function toolbar(context, root, dashboard) {
  const target = await context.newPage();
  await target.goto(origin + '/page');
  const tabId = await dashboard.evaluate(async () => {
    const tabs = await chrome.tabs.query({ active: true });
    return tabs[0].id;
  });
  assert.equal(await dashboard.evaluate(id => WGAccess.inject(id), tabId), false);
  await target.bringToFront();
  const session = await context.browser().newBrowserCDPSession();
  const { targetInfos } = await session.send('Target.getTargets', { filter: [{ type: 'tab' }] });
  const tab = targetInfos.find(item => item.url === target.url());
  assert.ok(tab, 'Chromium did not expose the synthetic fixture tab target');
  // DevTools invokes Chromium's real extension action, providing a browser-owned activeTab grant.
  await session.send('Extensions.triggerAction', { id: new URL(root).hostname, targetId: tab.targetId });
  await dashboard.waitForFunction(async id => Boolean((await chrome.tabs.get(id)).url), tabId);
  assert.equal(await dashboard.evaluate(id => WGAccess.inject(id), tabId), true);
  assert.deepEqual(await dashboard.evaluate(async () => (await chrome.permissions.getAll()).origins), []);
  await target.bringToFront();
  const color = dashboard.evaluate(id => chrome.runtime.sendMessage({ action: 'captureTab', tabId: id }), tabId);
  try {
    const picker = target.locator('#wg-eyedropper');
    await picker.click({ position: { x: 100, y: 120 } });
    assert.equal((await color).color, '#226688');
  } finally {
    await color.catch(() => {});
  }
  await target.goto(origin.replace('127.0.0.1', 'localhost') + '/page');
  assert.equal(await dashboard.evaluate(id => WGAccess.inject(id), tabId), false);
  await target.close();
}

async function recreateWorker(context, root, dashboard) {
  const session = await context.newCDPSession(dashboard);
  const browser = await context.browser().newBrowserCDPSession();
  const worker = async () => {
    const { targetInfos } = await browser.send('Target.getTargets');
    return targetInfos.find(target => target.url === root + '/background.js');
  };
  const access = () => dashboard.evaluate(() => chrome.runtime.sendMessage({ action: 'getAccessState' }));
  assert.equal((await access()).success, true);
  assert.ok(await worker(), 'Initial extension worker missing');
  await session.send('ServiceWorker.enable');
  await session.send('ServiceWorker.stopAllWorkers');
  const deadline = Date.now() + 5000;
  while (await worker() && Date.now() < deadline) await delay(50);
  assert.equal(await worker(), undefined, 'Extension worker did not stop');
  assert.equal((await access()).success, true);
  const recoveryDeadline = Date.now() + 5000;
  while (!await worker() && Date.now() < recoveryDeadline) await delay(50);
  assert.ok(await worker(), 'Extension worker did not recreate');
  assert.deepEqual(await dashboard.evaluate(async () => (await chrome.permissions.getAll()).origins), []);
}

async function focusExpiry(context, root, popup, focus) {
  const fixture = origin.replace('127.0.0.1', 'localhost');
  const target = await context.newPage();
  let observer;
  try {
    await focus(popup, 'start');
    await focus(popup, 'sentinel');
    await assert.rejects(target.goto(fixture + '/focus-blocked'), /ERR_BLOCKED_BY_CLIENT/);
    const deadline = await focus(popup, 'shorten', 5000);
    for (const page of context.pages()) {
      if (page.url().startsWith(root + '/popup.html')) await page.close();
    }
    await delay(Math.max(0, deadline - Date.now() + 1000));
    observer = await context.newPage();
    await observer.goto(root + '/popup.html?view=full&module=settings');
    const stop = Date.now() + 40_000;
    let data;
    do {
      data = await focus(observer, 'observe');
      if (data.state.phase === 'break' && !data.focusRule && data.alarm) break;
      await delay(200);
    } while (Date.now() < stop);
    assert.equal(data.state.phase, 'break', 'Real alarm did not transition while Focus UI was closed');
    assert.equal(data.state.deadline, deadline + 120_000);
    assert.equal(data.alarm?.scheduledTime, data.state.deadline);
    assert.equal(data.focusRule, false);
    assert.equal(data.unrelatedRule, true);
    assert.equal(data.permission, false);
    assert.deepEqual(data.sites, ['localhost']);
    await target.goto(fixture + '/focus-released');
    assert.equal(await target.title(), 'WebGrenade fixture');
    await observer.locator('.sidebar-btn[data-module=utils]').click();
    await observer.waitForFunction(() => document.querySelector('#focus-timer-display').textContent.startsWith('Break ·'));
    return observer;
  } finally {
    await target.close();
    if (observer) assert.equal(await focus(observer, 'reset'), true);
  }
}

async function main() {
  const source = await readFile(join(__dirname, 'smoke-cases.js'), 'utf8');
  const focusSource = await readFile(join(__dirname, 'focus-lifecycle.js'), 'utf8');
  const focus = (page, step, value) => page.evaluate(`(${focusSource})(${JSON.stringify(step)},${JSON.stringify(value)})`);
  let context = await open();
  try {
    const root = await workerRoot(context);
    console.log('Chromium ' + await context.browser().version() + ', committed unpacked package');
    let popup = context.pages()[0];
    await popup.goto(root + '/popup.html');
    for (const name of cases) {
      await scenario(name, async () => {
        if (name === 'notes-restored') await popup.reload();
        if (name === 'options') {
          const page = context.waitForEvent('page');
          await popup.evaluate(() => chrome.runtime.openOptionsPage());
          popup = await page;
          await popup.waitForURL('**/popup.html?view=full&module=settings');
        }
        if (name === 'link-offline') await context.setOffline(true);
        try {
          assert.equal(await popup.evaluate(`(${source})(${JSON.stringify({ name, origin })})`), true);
          if (name === 'link-offline') {
            const downloaded = popup.waitForEvent('download');
            await popup.locator('#download-qr-btn').click();
            await png(await downloaded, join(scratch, 'chromium-qr.png'));
          }
        } finally {
          if (name === 'link-offline') await context.setOffline(false);
        }
      });
    }
    if (tier === 'full') {
      await scenario('native-toolbar-color', () => toolbar(context, root, popup));
      await scenario('real-background-recreation', async () => {
        try {
          const state = await focus(popup, 'start');
          await focus(popup, 'remove-effects');
          await recreateWorker(context, root, popup);
          const recovered = await popup.evaluate(() =>
            chrome.runtime.sendMessage({ action: 'focusTimerCommand', command: 'getState' }));
          assert.deepEqual(recovered.state, state);
          const observed = await focus(popup, 'observe');
          assert.equal(observed.alarm?.scheduledTime, state.deadline);
          assert.equal(observed.focusRule, true);
        } finally {
          assert.equal(await focus(popup, 'reset'), true);
        }
      });
      await scenario('restart', async () => {
        const running = await focus(popup, 'start');
        await context.close();
        context = await open();
        popup = context.pages()[0];
        await popup.goto(await workerRoot(context) + '/popup.html?view=full&module=settings');
        assert.equal(await popup.evaluate(`(${source})(${JSON.stringify({ name: 'notes-restored', origin })})`), true);
        await popup.waitForFunction(async () => (await chrome.declarativeNetRequest.getSessionRules()).some(rule => rule.id === 3000));
        const recovered = await focus(popup, 'observe');
        assert.deepEqual(recovered.state, running);
        assert.equal(recovered.alarm?.scheduledTime, running.deadline);
        const deadline = await focus(popup, 'shorten', 4000);
        await context.close();
        await delay(Math.max(0, deadline - Date.now() + 500));
        context = await open();
        popup = context.pages()[0];
        await popup.goto(await workerRoot(context) + '/popup.html?view=full&module=settings');
        await popup.waitForFunction(async () => (await chrome.storage.local.get('focusTimerState')).focusTimerState.phase === 'break');
        const advanced = await focus(popup, 'observe');
        assert.equal(advanced.state.deadline, deadline + 120_000);
        assert.equal(advanced.focusRule, false);
        assert.deepEqual(advanced.sites, ['localhost']);
        assert.equal(await focus(popup, 'reset'), true);
      });
      await scenario('focus-real-alarm-with-popup-closed', async () => {
        popup = await focusExpiry(context, root, popup, focus);
      });
    }
    await scenario('extension-errors', () => assert.deepEqual(errors, []));
  } finally {
    await context.close();
  }
}

main().catch(error => {
  failed++;
  console.error('FAIL browser setup or cleanup: ' + error.message.replaceAll(scratch, '[temporary browser workspace]'));
}).finally(() => {
  console.log(`SUMMARY Chromium pass=${passed} fail=${failed} skip=0`);
  process.exitCode = Number(failed > 0);
});
