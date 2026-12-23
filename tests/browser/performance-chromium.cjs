// An opt-in local benchmark. Keep browser suites and other loads off the host while it runs.
const assert = require('node:assert/strict');
const { mkdtemp, readFile, writeFile, rm } = require('node:fs/promises');
const { tmpdir, platform, arch } = require('node:os');
const { join, resolve } = require('node:path');
const { performance } = require('node:perf_hooks');
const { chromium } = require('playwright');

const [parent, candidate, output] = process.argv.slice(2);
const rounds = Number(process.env.WG_PERF_ROUNDS || 10);
const repeats = Number(process.env.WG_PERF_REPEATS || 1);
const blocksPerRun = Number(process.env.WG_PERF_MAX_BLOCKS || Infinity);
const cpuRate = Number(process.env.WG_PERF_CPU || 1);
const audit = process.env.WG_PERF_AUDIT === '1';
const sampleIdle = process.env.WG_PERF_IDLE !== '0';
const routes = {
  compact: ['popup.html', 'compact-home', true],
  overview: ['popup.html?view=full&module=overview', 'overview', true],
  restoredMedia: ['popup.html', 'media', false, 'media'],
  settings: ['popup.html?view=full&module=settings', 'settings'],
  options: ['options.html', 'settings'],
  restoredNotes: ['popup.html', 'quicknotes', false, 'quicknotes'],
};
const metrics = async cdp => Object.fromEntries(
  (await cdp.send('Performance.getMetrics')).metrics.map(metric => [metric.name, metric.value]));
const delta = (before, after) => Object.fromEntries(['LayoutCount', 'LayoutDuration',
  'RecalcStyleCount', 'RecalcStyleDuration', 'TaskDuration', 'ScriptDuration']
  .map(key => [key, after[key] - before[key]]));

async function run(extension, runIndex) {
  const profile = await mkdtemp(join(tmpdir(), 'wg-performance-'));
  let context;
  try {
    const root = resolve(extension);
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium', viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1,
      args: [`--load-extension=${root}`, `--disable-extensions-except=${root}`,
        '--proxy-server=http://127.0.0.1:9'],
    });
    const requests = [];
    const errors = [];
    context.on('request', request => {
      if (/^https?:/.test(request.url())) requests.push(new URL(request.url()).hostname);
    });
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(auditApis => {
      globalThis.wgPerf = { longTasks: [], shifts: [], api: [] };
      if (location.protocol !== 'chrome-extension:') return;
      new PerformanceObserver(list => {
        wgPerf.longTasks.push(...list.getEntries().map(({ startTime, duration }) => [startTime, duration]));
      }).observe({ type: 'longtask', buffered: true });
      new PerformanceObserver(list => {
        wgPerf.shifts.push(...list.getEntries().filter(entry => !entry.hadRecentInput)
          .map(({ startTime, value }) => [startTime, value]));
      }).observe({ type: 'layout-shift', buffered: true });
      if (!auditApis) return;
      const observe = (object, method, key) => {
        const original = object[method];
        object[method] = async function (...args) {
          const entry = [key(args[0]), performance.now(), null];
          wgPerf.api.push(entry);
          try {
            return await original.apply(this, args);
          } finally {
            entry[2] = performance.now();
          }
        };
      };
      observe(chrome.storage.local, 'get', key => ['get', key ?? null]);
      observe(chrome.storage.local, 'set', values => ['set', Object.keys(values)]);
      observe(chrome.runtime, 'sendMessage', message => ['message', message.action, message.command ?? null]);
      observe(chrome.permissions, 'getAll', () => ['permissions.getAll']);
      observe(chrome.permissions, 'contains', () => ['permissions.contains']);
      observe(chrome.tabs, 'query', () => ['tabs.query']);
    }, audit);
    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable');
    if (cpuRate !== 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: cpuRate });
    const startup = [];
    const entries = Object.entries(routes);
    async function visit(name, [path, route, focus, restored], phase, visitIndex) {
      await page.setViewportSize(path === 'popup.html' ? { width: 380, height: 560 } : { width: 1440, height: 900 });
      await worker.evaluate(saved => chrome.storage.local.set({ lastActiveModule: saved }), restored || 'overview');
      const began = performance.now();
      await page.goto(new URL(path, worker.url()).href, { waitUntil: 'commit' });
      await page.locator('#wg-workspace[data-ready="true"]').waitFor();
      assert.equal(await page.locator('.module-content.active').getAttribute('data-module'), route);
      if (focus) await page.locator('#focus-time:not([hidden])').waitFor();
      if (route === 'settings') await page.locator('#permission-ua-state').filter({ hasText: /User-Agent override/ }).waitFor();
      if (route === 'quicknotes') await page.locator('#quick-notes-save-btn:enabled').waitFor();
      if (route === 'media') await page.locator('#volume-heading').waitFor();
      const row = await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
        const nav = performance.getEntriesByType('navigation')[0];
        return { useful: performance.now(), fcp: performance.getEntriesByName('first-contentful-paint')[0]?.startTime,
          dcl: nav.domContentLoadedEventEnd, ...wgPerf,
          assets: performance.getEntriesByType('resource').map(({ name, startTime, duration }) =>
            [new URL(name).pathname.split('/').pop(), startTime, duration]) };
      });
      startup.push({ name, phase, visitIndex, wall: performance.now() - began, ...row });
    }
    // Rotate the first route between fresh profiles. Warm runs revisit all six routes.
    const first = runIndex % entries.length;
    await visit(...entries[first], 'first-in-profile', 0);
    for (let cycle = 0; cycle < rounds; cycle++) {
      for (let offset = 0; offset < entries.length; offset++) {
        await visit(...entries[(offset + first + cycle) % entries.length], 'warm-profile', cycle);
      }
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(new URL(routes.overview[0], worker.url()).href);
    await page.locator('#focus-time:not([hidden])').waitFor();
    await page.evaluate(() => document.fonts.ready);
    const interactions = {};
    for (const action of ['rail', 'route']) {
      const before = await metrics(cdp);
      const samples = await page.evaluate(async ({ action, count }) => {
        const result = [];
        const nav = route => document.querySelector(`.sidebar-btn[data-module="${route}"]`).click();
        const sidebar = document.querySelector('#wg-sidebar');
        const main = document.querySelector('#wg-main');
        const destinations = ['media', 'lyrics', 'link', 'color', 'quicknotes', 'password', 'cookies', 'utils', 'rss', 'settings', 'overview'];
        for (let visit = 0; visit < count; visit++) {
          const frames = [];
          await new Promise(requestAnimationFrame);
          const start = performance.now();
          const route = destinations[visit % destinations.length];
          if (action === 'rail') document.querySelector('#wg-sidebar-toggle').click();
          else nav(route);
          const dispatch = performance.now() - start;
          await new Promise(done => {
            function sample(timestamp) {
              frames.push(timestamp);
              if (frames.length === 18) done();
              else requestAnimationFrame(sample);
            }
            requestAnimationFrame(sample);
          });
          result.push({ dispatch, route: action === 'route' ? route : null, twoFrames: frames[1] - start,
            frames: frames.slice(1).map((timestamp, i) => timestamp - frames[i]),
            railWidth: sidebar.getBoundingClientRect().width, mainLeft: main.getBoundingClientRect().left });
        }
        return result;
      }, { action, count: 3 * rounds });
      interactions[action] = { samples, metrics: delta(before, await metrics(cdp)) };
    }
    await page.locator('.sidebar-btn[data-module="overview"]').evaluate(button => button.click());
    await page.waitForTimeout(350);
    const idle = {};
    for (const state of sampleIdle ? ['ready', 'running', 'paused'] : []) {
      if (state !== 'ready') await page.locator('#wg-focus-primary').click();
      await page.waitForTimeout(300);
      const before = await metrics(cdp);
      await page.waitForTimeout(audit ? 8000 : 3000);
      idle[state] = { metrics: delta(before, await metrics(cdp)),
        activeAnimations: await page.evaluate(() => document.getAnimations().length) };
    }
    return { browser: context.browser()?.version(), startup, interactions, idle, requests, errors };
  } finally {
    try {
      await context?.close();
    } catch (error) {
      if (context?.browser()?.isConnected()) throw error;
    } finally {
      await rm(profile, { recursive: true, force: true });
    }
  }
}

(async () => {
  assert.ok(parent && output, 'Usage: node tests/browser/performance-chromium.cjs PARENT CANDIDATE-or-dash OUTPUT');
  assert.ok(Number.isInteger(rounds) && rounds > 0);
  assert.ok(Number.isInteger(repeats) && repeats > 0);
  assert.ok(blocksPerRun === Infinity || (Number.isInteger(blocksPerRun) && blocksPerRun > 0));
  const data = { environment: { platform: platform(), arch: arch(), channel: 'chromium', headed: false,
    rounds, repeats, cpuRate, audit, sampleIdle, compact: [380, 560], full: [1440, 900], deviceScaleFactor: 1 }, blocks: [] };
  const sequence = [['parent', parent], ['candidate', candidate], ['candidate', candidate], ['parent', parent]];
  const blocks = candidate === '-' ? [['parent', parent]] : Array.from({ length: repeats }, () => sequence).flat();
  if (process.env.WG_PERF_RESUME === '1') {
    const saved = JSON.parse(await readFile(resolve(output), 'utf8'));
    assert.deepEqual({ repeats: 1, sampleIdle: true, ...saved.environment }, data.environment);
    for (const [index, block] of saved.blocks.entries()) {
      assert.equal(block.label, blocks[index]?.[0]);
      assert.deepEqual(block.requests, []);
      assert.deepEqual(block.errors, []);
      data.blocks.push(block);
    }
  }
  const startBlock = data.blocks.length;
  for (const [offset, [label, root]] of blocks.slice(startBlock, startBlock + blocksPerRun).entries()) {
    const index = startBlock + offset;
    console.log(`Block ${index + 1}: ${label}`);
    data.blocks.push({ label, ...await run(root, index) });
    await writeFile(resolve(output), JSON.stringify(data, null, 2) + '\n');
    assert.deepEqual(data.blocks.at(-1).requests, []);
    assert.deepEqual(data.blocks.at(-1).errors, []);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
