const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { routes } = require('../../src/shared/dashboard-routes.js');

const [parent, candidate, output] = process.argv.slice(2);
async function inspect(extension) {
  const profile = await mkdtemp(join(tmpdir(), 'wg-lifecycle-'));
  let context;
  try {
    const root = resolve(extension);
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium', headless: !process.env.DISPLAY, viewport: { width: 1280, height: 800 },
      args: [`--load-extension=${root}`, `--disable-extensions-except=${root}`, '--proxy-server=http://127.0.0.1:9'],
    });
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const page = context.pages()[0];
    const errors = [];
    const requests = [];
    page.on('pageerror', error => errors.push(error.message));
    context.on('request', request => { if (/^https?:/.test(request.url())) requests.push(new URL(request.url()).hostname); });
    await page.addInitScript(() => {
      const timeouts = new Set();
      const intervals = new Set();
      const frames = new Set();
      const observedMutations = new WeakSet();
      let observingMutations = 0;
      const observe = MutationObserver.prototype.observe;
      const disconnect = MutationObserver.prototype.disconnect;
      MutationObserver.prototype.observe = function (...args) {
        observe.apply(this, args);
        if (!observedMutations.has(this)) {
          observedMutations.add(this);
          observingMutations++;
        }
      };
      MutationObserver.prototype.disconnect = function () {
        disconnect.call(this);
        if (observedMutations.delete(this)) observingMutations--;
      };
      const counts = { timeoutCallbacks: 0, intervalCallbacks: 0, frameCallbacks: 0, visibility: [] };
      for (const [start, cancel, active, counter] of [
        ['setTimeout', 'clearTimeout', timeouts, 'timeoutCallbacks'],
        ['setInterval', 'clearInterval', intervals, 'intervalCallbacks'],
        ['requestAnimationFrame', 'cancelAnimationFrame', frames, 'frameCallbacks'],
      ]) {
        const create = window[start].bind(window);
        const clear = window[cancel].bind(window);
        window[start] = (callback, ...args) => {
          const id = create(function (...values) {
            counts[counter]++;
            if (start !== 'setInterval') active.delete(id);
            return callback.apply(this, values);
          }, ...args);
          active.add(id);
          return id;
        };
        window[cancel] = id => {
          active.delete(id);
          clear(id);
        };
      }
      document.addEventListener('visibilitychange', () => counts.visibility.push(document.visibilityState));
      globalThis.inspectWork = () => ({ ...counts, timeouts: timeouts.size, frames: frames.size,
        intervals: intervals.size, nodes: document.querySelectorAll('*').length,
        observingMutations,
        childFrames: window.frames.length, retainedAnimations: document.getAnimations().length,
        activeAnimations: document.getAnimations().filter(a => ['running', 'pending'].includes(a.playState)).length,
        visibilityState: document.visibilityState });
    });
    const navigate = suffix => page.goto(new URL('popup.html' + suffix, worker.url()).href);
    await navigate('?view=full&module=overview');
    await page.locator('#wg-workspace[data-ready="true"]').waitFor();
    await page.locator('#focus-time:not([hidden])').waitFor();
    const cdp = await context.newCDPSession(page);
    await cdp.send('HeapProfiler.enable');
    await cdp.send('DOM.enable');
    await cdp.send('Performance.enable');
    async function census() {
      await page.waitForTimeout(300);
      await cdp.send('HeapProfiler.collectGarbage');
      await cdp.send('HeapProfiler.collectGarbage');
      const dom = await cdp.send('Memory.getDOMCounters');
      const heap = await cdp.send('Runtime.getHeapUsage');
      let detached;
      try {
        detached = (await cdp.send('DOM.getDetachedDomNodes')).detachedNodes.length;
      } catch (error) {
        detached = { unavailable: error.message };
      }
      return { dom, heap, detached, work: await page.evaluate(() => inspectWork()) };
    }
    async function cycles(count) {
      return page.evaluate(async ({ ids, count }) => {
        const nav = route => document.querySelector(`.sidebar-btn[data-module="${route}"]`).click();
        const click = id => document.getElementById(id).click();
        const close = id => document.getElementById(id)
          .dispatchEvent(new Event('cancel', { cancelable: true }));
        async function waitForModal(id, open) {
          const dialog = document.getElementById(id);
          const deadline = performance.now() + 5000;
          while (dialog.open !== open || dialog.matches(':modal') !== open) {
            if (performance.now() > deadline) throw new Error(id + ' modal state did not become ' + open);
            await frame();
          }
        }
        const frame = () => new Promise(requestAnimationFrame);
        for (let index = 0; index < count * ids.length; index++) {
          const route = ids[index % ids.length];
          nav(route);
          await frame();
          if (route !== document.querySelector('.module-content.active').dataset.module) throw new Error('Stale route');
        }
        nav('overview');
        for (let i = 0; i < count * 3; i++) {
          click('wg-sidebar-toggle'); click('wg-sidebar-toggle');
          click('wg-tool-search');
          await waitForModal('wg-command-palette', true);
          close('wg-command-palette');
          await waitForModal('wg-command-palette', false);
          click('wg-customize');
          await waitForModal('wg-customize-dialog', true);
          const order = document.querySelector('#wg-customize-widgets button:not(:disabled)');
          if (!order) throw new Error('Customize has no widget movement button');
          const list = document.getElementById('wg-customize-widgets');
          const before = Array.from(list.children, item => item.dataset.widgetRow).join();
          order.click();
          if (Array.from(list.children, item => item.dataset.widgetRow).join() === before) {
            throw new Error('Customize did not move the selected widget');
          }
          click('wg-customize-close');
          await waitForModal('wg-customize-dialog', false);
          await frame();
        }
      }, { ids: routes.map(route => route.id), count });
    }
    await cycles(1);
    const snapshots = [await census()];
    for (let batch = 0; batch < 3; batch++) {
      await cycles(5);
      snapshots.push(await census());
    }
    assert.equal(await page.locator('dialog:modal').count(), 0);
    for (const snapshot of snapshots) {
      assert.equal(snapshot.work.activeAnimations, 0);
      assert.equal(snapshot.work.intervals, 0);
      assert.equal(snapshot.work.timeouts, 0);
      assert.equal(snapshot.work.frames, 0);
      assert.equal(snapshot.work.observingMutations, snapshots[0].work.observingMutations);
    }
    async function idle(label) {
      const before = await page.evaluate(() => inspectWork());
      await page.waitForTimeout(6500);
      const after = await page.evaluate(() => inspectWork());
      return { label, before, after };
    }
    const states = [await idle('ready-dashboard')];
    const idleWithMetrics = async label => {
      const start = await cdp.send('Performance.getMetrics');
      const state = await idle(label);
      const end = await cdp.send('Performance.getMetrics');
      state.metrics = Object.fromEntries(['LayoutCount', 'LayoutDuration', 'RecalcStyleCount',
        'RecalcStyleDuration', 'TaskDuration'].map(name =>
        [name, end.metrics.find(metric => metric.name === name).value -
          start.metrics.find(metric => metric.name === name).value]));
      return state;
    };
    for (let i = 0; i < 3; i++) {
      await page.locator('#wg-focus-primary').click();
      await page.locator('#wg-focus-overview-status').filter({ hasText: 'Running' }).waitFor();
      if (!i) states.push(await idleWithMetrics('visible-running-dashboard'));
      await page.locator('#wg-focus-primary').click();
      await page.locator('#wg-focus-overview-status').filter({ hasText: 'Paused' }).waitFor();
    }
    states.push(await idleWithMetrics('paused-dashboard'));
    await page.locator('#wg-focus-primary').click();
    await page.locator('#wg-focus-overview-status').filter({ hasText: 'Running' }).waitFor();
    const cover = await context.newPage();
    await cover.bringToFront();
    states.push(await idle('other-browser-tab-active'));
    await cover.close();
    await page.bringToFront();
    await page.locator('#wg-focus-reset').click();
    await page.locator('#wg-focus-overview-status').filter({ hasText: 'Ready' }).waitFor();
    await page.locator('.sidebar-btn[data-module="utils"]').click();
    await page.locator('.module-content.active[data-module="utils"]').waitFor();
    states.push(await idleWithMetrics('ready-utilities'));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.locator('.sidebar-btn[data-module="overview"]').click();
    await page.locator('#wg-focus-primary').click();
    await page.locator('#wg-focus-overview-status').filter({ hasText: 'Running' }).waitFor();
    states.push(await idleWithMetrics('reduced-motion-running-dashboard'));
    await page.locator('#wg-focus-primary').click();
    await page.locator('#wg-focus-overview-status').filter({ hasText: 'Paused' }).waitFor();
    await page.locator('#wg-focus-reset').click();
    const compactURL = new URL('popup.html', worker.url()).href;
    await worker.evaluate(() => chrome.storage.local.set({ lastActiveModule: 'overview' }));
    for (let attempt = 0; attempt < 3; attempt++) {
      const popupDocument = await context.newPage();
      try {
        await popupDocument.goto(compactURL);
        await popupDocument.locator('#wg-workspace[data-ready="true"]').waitFor();
      } finally {
        await popupDocument.close();
      }
    }
    await navigate('');
    await page.locator('#focus-time:not([hidden])').waitFor();
    states.push(await idle('ready-compact'));
    assert.deepEqual(errors, []);
    assert.deepEqual(requests, []);
    return { browser: context.browser()?.version(), headed: !!process.env.DISPLAY,
      measuredStress: { routes: 165, rail: 90, palette: 45, customize: 45, widgetMoves: 45,
        compactDocumentOpens: 3 }, snapshots, states, errors, requests };
  } finally {
    try {
      await context?.close();
    } finally {
      await rm(profile, { recursive: true, force: true });
    }
  }
}

(async () => {
  const data = {};
  for (const [label, path] of [['parent', parent], ['candidate', candidate]]) {
    data[label] = await inspect(path);
    await writeFile(resolve(output), JSON.stringify(data, null, 2) + '\n');
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
