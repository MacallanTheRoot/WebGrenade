// An opt-in local benchmark. Keep browser suites and other loads off the host while it runs.
const assert = require('node:assert/strict');
const { mkdtemp, readFile, writeFile, rm } = require('node:fs/promises');
const { tmpdir, platform, arch, loadavg, freemem } = require('node:os');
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
const headed = process.env.WG_PERF_HEADED === '1';
const alternate = process.env.WG_PERF_ALTERNATE;
const railCount = Number(process.env.WG_PERF_RAIL_COUNT || 3 * rounds);
const railGap = Number(process.env.WG_PERF_RAIL_GAP || 0);
const monitorHost = process.env.WG_PERF_MONITOR_HOST === '1';
const detailedStartup = process.env.WG_PERF_MILESTONES === '1';
const startupOnly = process.env.WG_PERF_STARTUP_ONLY === '1';
const launchArgs = ['--proxy-server=http://127.0.0.1:9'];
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

async function hostSample() {
  const counters = await readFile('/proc/vmstat', 'utf8').catch(() => '');
  const pressure = await readFile('/proc/pressure/cpu', 'utf8').catch(() => '');
  return { at: new Date().toISOString(), load: loadavg(), freeMemory: freemem(), pressure,
    swapPages: Object.fromEntries([...counters.matchAll(/^(pswpin|pswpout) (\d+)$/gm)]
      .map(([, name, value]) => [name, Number(value)])) };
}

async function run(extension, runIndex) {
  const hostBefore = monitorHost ? await hostSample() : undefined;
  const profile = await mkdtemp(join(tmpdir(), 'wg-performance-'));
  let context;
  try {
    const root = resolve(extension);
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium', headless: !headed, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1,
      args: [`--load-extension=${root}`, `--disable-extensions-except=${root}`,
        ...launchArgs],
    });
    const requests = [];
    const errors = [];
    context.on('request', request => {
      if (/^https?:/.test(request.url())) requests.push(new URL(request.url()).hostname);
    });
    const workerStart = performance.now();
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const workerObserved = performance.now() - workerStart;
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(({ auditApis, milestones }) => {
      globalThis.wgPerf = { longTasks: [], shifts: [], api: [] };
      if (location.protocol !== 'chrome-extension:') return;
      new PerformanceObserver(list => {
        wgPerf.longTasks.push(...list.getEntries().map(({ startTime, duration }) => [startTime, duration]));
      }).observe({ type: 'longtask', buffered: true });
      new PerformanceObserver(list => {
        wgPerf.shifts.push(...list.getEntries().filter(entry => !entry.hadRecentInput)
          .map(({ startTime, value }) => [startTime, value]));
      }).observe({ type: 'layout-shift', buffered: true });
      if (milestones) {
        wgPerf.milestones = {};
        const ready = new MutationObserver(() => {
          if (document.getElementById('wg-workspace')?.dataset.ready !== 'true') return;
          wgPerf.milestones.shell = performance.now();
          ready.disconnect();
        });
        ready.observe(document, { subtree: true, attributes: true, attributeFilter: ['data-ready'] });
      }
      if (!auditApis) return;
      const observe = (object, method, key) => {
        const original = object[method];
        object[method] = function (...args) {
          const entry = [key(args[0]), performance.now(), null];
          wgPerf.api.push(entry);
          const finish = () => { entry[2] = performance.now(); };
          const callback = args.at(-1);
          if (typeof callback === 'function') {
            args[args.length - 1] = function (...values) {
              finish();
              return callback.apply(this, values);
            };
          }
          try {
            const result = original.apply(this, args);
            if (result?.then) result.then(finish, finish);
            else if (typeof callback !== 'function') finish();
            return result;
          } catch (error) {
            finish();
            throw error;
          }
        };
      };
      observe(chrome.storage.local, 'get', key => ['get', key ?? null]);
      observe(chrome.storage.local, 'set', values => ['set', Object.keys(values)]);
      observe(chrome.runtime, 'sendMessage', message => ['message', message.action, message.command ?? null]);
      observe(chrome.permissions, 'getAll', () => ['permissions.getAll']);
      observe(chrome.permissions, 'contains', () => ['permissions.contains']);
      observe(chrome.tabs, 'query', () => ['tabs.query']);
    }, { auditApis: audit, milestones: detailedStartup });
    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable');
    const browserCommand = detailedStartup
      ? await cdp.send('Browser.getBrowserCommandLine').catch(error => ({ unavailable: error.message }))
      : {};
    const commandLine = browserCommand.arguments
      ? browserCommand.arguments.slice(1).map(argument =>
        /^(--(?:load-extension|disable-extensions-except|user-data-dir))=/.test(argument)
          ? argument.replace(/=.*/, '=<isolated>') : argument)
      : browserCommand.unavailable;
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
        if (wgPerf.milestones) wgPerf.milestones.fontReadyObserved = performance.now();
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
        const nav = performance.getEntriesByType('navigation')[0];
        return { useful: performance.now(), fcp: performance.getEntriesByName('first-contentful-paint')[0]?.startTime,
          dcl: nav.domContentLoadedEventEnd,
          ...(wgPerf.milestones && { navigationStart: nav.startTime }), ...wgPerf,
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

    const interactions = {};
    const idle = {};
    const result = { browser: context.browser()?.version(), commandLine,
      ...(detailedStartup && { workerObserved }), startup, interactions, idle, requests, errors };
    if (startupOnly) return { ...result, ...(monitorHost && { hostBefore, hostAfter: await hostSample() }) };

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(new URL(routes.overview[0], worker.url()).href);
    await page.locator('#focus-time:not([hidden])').waitFor();
    await page.evaluate(() => document.fonts.ready);
    for (const action of ['rail', 'route']) {
      const before = await metrics(cdp);
      const samples = await page.evaluate(async ({ action, count, gap }) => {
        const result = [];
        const nav = route => document.querySelector(`.sidebar-btn[data-module="${route}"]`).click();
        const sidebar = document.querySelector('#wg-sidebar');
        const main = document.querySelector('#wg-main');
        const destinations = ['media', 'lyrics', 'link', 'color', 'quicknotes', 'password', 'cookies', 'utils', 'rss', 'settings', 'overview'];
        for (let visit = 0; visit < count; visit++) {
          if (visit && gap) await new Promise(done => setTimeout(done, gap));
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
          result.push({ dispatch, route: action === 'route' ? route : null,
            firstFrame: frames[0] - start, twoFrames: frames[1] - start,
            frames: frames.slice(1).map((timestamp, i) => timestamp - frames[i]),
            railWidth: sidebar.getBoundingClientRect().width, mainLeft: main.getBoundingClientRect().left });
        }
        return result;
      }, { action, count: action === 'rail' ? railCount : 3 * rounds, gap: action === 'rail' ? railGap : 0 });
      interactions[action] = { samples, metrics: delta(before, await metrics(cdp)) };
    }
    await page.locator('.sidebar-btn[data-module="overview"]').evaluate(button => button.click());
    await page.waitForTimeout(350);
    for (const state of sampleIdle ? ['ready', 'running', 'paused'] : []) {
      if (state !== 'ready') await page.locator('#wg-focus-primary').click();
      await page.waitForTimeout(300);
      const before = await metrics(cdp);
      await page.waitForTimeout(audit ? 8000 : 3000);
      idle[state] = { metrics: delta(before, await metrics(cdp)),
        activeAnimations: await page.evaluate(() => document.getAnimations().length) };
    }
    return { ...result, ...(monitorHost && { hostBefore, hostAfter: await hostSample() }) };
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
  assert.ok(Number.isInteger(railCount) && railCount > 0);
  assert.ok(Number.isFinite(railGap) && railGap >= 0);
  assert.ok(blocksPerRun === Infinity || (Number.isInteger(blocksPerRun) && blocksPerRun > 0));
  const data = { environment: { platform: platform(), arch: arch(), channel: 'chromium', headed,
    rounds, repeats, cpuRate, audit, sampleIdle, railCount, railGap, monitorHost, detailedStartup, startupOnly,
    launchArgs, compact: [380, 560], full: [1440, 900], deviceScaleFactor: 1 }, blocks: [] };
  const sequence = [['parent', parent], ['candidate', candidate], ['candidate', candidate], ['parent', parent]];
  const permutations = ['ABC', 'BCA', 'CAB', 'CBA', 'ACB', 'BAC'];
  const roots = { A: parent, B: candidate, C: alternate };
  const ordered = alternate ? permutations.join('').split('').map(label => [label, roots[label]]) : sequence;
  const blocks = candidate === '-' ? [['parent', parent]] : Array.from({ length: repeats }, () => ordered).flat();
  if (process.env.WG_PERF_RESUME === '1') {
    const saved = JSON.parse(await readFile(resolve(output), 'utf8'));
    assert.deepEqual({ repeats: 1, sampleIdle: true, railCount: 3 * rounds, railGap: 0,
      monitorHost: false, detailedStartup: false, startupOnly: false, launchArgs, ...saved.environment }, data.environment);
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
    const visitOffset = alternate ? Math.floor(index / 3) : index;
    data.blocks.push({ label, ...await run(root, visitOffset) });
    await writeFile(resolve(output), JSON.stringify(data, null, 2) + '\n');
    assert.deepEqual(data.blocks.at(-1).requests, []);
    assert.deepEqual(data.blocks.at(-1).errors, []);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
