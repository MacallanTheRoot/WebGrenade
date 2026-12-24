const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtemp, mkdir, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

const evidence = process.env.WG_VISUAL_OUTPUT && resolve(process.env.WG_VISUAL_OUTPUT);
const extension = process.env.WG_VISUAL_CHROME && resolve(process.env.WG_VISUAL_CHROME);
const stage = process.env.WG_VISUAL_STAGE || 'after';
const settingsReadiness = readFile(join(__dirname, 'settings-readiness.js'), 'utf8');

async function settingsCapture(page, name) {
  const ready = await settingsReadiness;
  const geometry = await page.evaluate('(' + ready + ')()');
  const png = await page.screenshot();
  assert.deepEqual(await page.evaluate('(' + ready + ')()'), geometry, 'Settings changed during capture');
  const pixels = execFileSync('python3', ['-B', join(__dirname, 'check_settings_pixels.py'), JSON.stringify(geometry)], {
    input: png, encoding: 'utf8',
  });
  if (evidence) await writeFile(join(evidence, name + '.png'), png);
  console.log('PASS Settings screenshot', JSON.stringify({ geometry, pixels: JSON.parse(pixels) }));
}

async function rejectEmptySettings(browser) {
  const fixture = await browser.newPage();
  try {
    await fixture.setContent(`
      <button class="sidebar-btn" aria-current="page" data-module="settings">Settings</button>
      <main><section class="module-content active" data-module="settings" style="height: 300px"></section></main>
    `);
    assert.equal(await fixture.locator('.module-content.active').isVisible(), true);
    const source = await settingsReadiness;
    const probe = '(' + source + ')(0)';
    if (process.env.WG_VISUAL_NEGATIVE === '1') await fixture.evaluate(probe);
    await assert.rejects(fixture.evaluate(probe), /Missing Settings heading/);
    console.log('PASS empty active Settings fixture rejected');
  } finally {
    await fixture.close();
  }
}

async function screenshot(target, name, fullPage = false) {
  if (evidence) await target.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled', fullPage });
}

function checkPage(page) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('request', request => {
    if (/^https?:/.test(request.url())) errors.push('Unexpected page network request: ' + request.url());
  });
  return errors;
}

async function metrics(page) {
  return page.evaluate(async () => {
    await document.fonts.ready;
    const navigation = performance.getEntriesByType('navigation')[0];
    return {
      width: innerWidth,
      height: innerHeight,
      scrollWidth: document.documentElement.scrollWidth,
      font: getComputedStyle(document.body).fontFamily,
      loaded: [...document.fonts].filter(face => face.status === 'loaded').map(face => face.family),
      fontsRequested: performance.getEntriesByType('resource').filter(r => r.name.endsWith('.woff2')).length,
      domReadyMs: Math.round(navigation.domContentLoadedEventEnd),
      uiMs: Math.round(performance.now()),
    };
  });
}

async function showcase(work) {
  const folder = join(work, 'showcase');
  execFileSync('python3', ['-B', 'scripts/design-showcase.py', '--export', folder]);
  const browser = await chromium.launch({ channel: 'chromium' });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = checkPage(page);
    const fontRequests = [];
    page.on('request', request => {
      if (request.resourceType() === 'font') fontRequests.push(request.url());
    });
    await page.goto(pathToFileURL(join(folder, 'index.html')).href);
    const desktop = await metrics(page);
    assert.deepEqual(new Set(desktop.loaded), new Set(['WG Inter', 'WG Space Grotesk', 'WG JetBrains Mono']));
    assert.equal(new Set(fontRequests).size, 3);
    assert.ok(fontRequests.every(url => url.startsWith(pathToFileURL(folder).href + '/assets/fonts/')));
    assert.equal(await page.locator('#icons li').count(), 42);
    assert.equal(await page.locator('#icons li use[href="#sliders"]').count(), 1);
    assert.equal(await page.locator('.ruler-sample progress').evaluateAll(nodes => nodes.map(el => el.value).join(',')),
                 '0,0.01,0.25,0.5,0.75,0.99,1');
    for (const name of ['brand', 'colors', 'type', 'icons', 'artwork', 'ruler', 'controls', 'forms', 'layouts']) {
      await screenshot(page.locator('#' + name), 'showcase-' + name);
    }
    for (const [width, height] of [[1440, 900], [1280, 800], [1024, 768], [480, 800], [460, 800], [420, 800], [320, 700]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => window.scrollTo(0, 0));
      assert.equal((await metrics(page)).scrollWidth, width, 'Unexpected showcase overflow at ' + width);
      if (width !== 320) await screenshot(page, 'showcase-' + width, width > 1000);
      const timerGeometry = await page.locator('.wg-timer').evaluateAll(nodes => nodes.map(node => {
        const previous = node.textContent;
        const range = document.createRange();
        const readout = node.getBoundingClientRect();
        const measurements = ['00:00', '00:01', '09:59', '18:42', '25:00', '59:59', '120:00'].map(value => {
          node.textContent = value;
          range.selectNodeContents(node);
          const ink = range.getBoundingClientRect();
          return { width: ink.width, fits: ink.right <= readout.right && ink.left >= readout.left
            && node.getBoundingClientRect().height === readout.height };
        });
        node.textContent = previous;
        return measurements;
      }));
      for (const measurements of timerGeometry) {
        assert.ok(measurements.every(data => data.fits), 'Timer clips or changes height at ' + width);
        assert.equal(new Set(measurements.slice(0, 6).map(data => data.width)).size, 1);
      }
    }
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.locator('#progress-value').focus();
    await page.keyboard.press('End');
    assert.equal(await page.locator('#input-ruler progress').evaluate(el => el.value), 1);
    await page.keyboard.press('Home');
    assert.equal(await page.locator('#input-ruler progress').evaluate(el => el.value), 0);

    await page.locator('#open-dialog').focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('dialog').evaluate(el => el.open), true);
    assert.equal(await page.evaluate(() => document.activeElement.value), 'cancel');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('dialog').evaluate(el => el.open), false);
    assert.equal(await page.evaluate(() => document.activeElement.id), 'open-dialog');
    const toggle = page.getByRole('switch', { name: 'Dark mode' });
    await toggle.focus();
    await page.keyboard.press('Space');
    assert.equal(await toggle.isChecked(), false);
    assert.equal(await toggle.evaluate(el => getComputedStyle(el.nextElementSibling).outlineStyle), 'solid');
    await screenshot(page, 'keyboard-focus');
    await page.locator('#copy-sample').focus();
    assert.equal(await page.getByRole('tooltip').isVisible(), true);
    await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('tooltip').isVisible(), false);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await toggle.evaluate(el => getComputedStyle(el.nextElementSibling).transitionDuration), '0s');
    await screenshot(page, 'reduced-motion');
    await page.emulateMedia({ forcedColors: 'active' });
    assert.equal(await page.evaluate(() => matchMedia('(forced-colors: active)').matches), true);
    assert.equal(await page.locator('.wg-ruler').first().evaluate(el => getComputedStyle(el).forcedColorAdjust), 'none');
    await screenshot(page, 'forced-colors');
    assert.deepEqual(errors, []);
    await rejectEmptySettings(browser);
    console.log('PASS Chromium offline showcase: layout, semantics, interaction, fonts, media modes', JSON.stringify(desktop));
  } finally {
    await browser.close();
  }
}

async function installed(work) {
  const context = await chromium.launchPersistentContext(join(work, 'profile'), {
    channel: 'chromium',
    headless: true,
    args: [`--load-extension=${extension}`, `--disable-extensions-except=${extension}`,
      '--proxy-server=http://127.0.0.1:9'],
  });
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
    const url = worker.url().replace(/background\.js$/, 'popup.html');
    const page = context.pages()[0];
    const errors = checkPage(page);
    for (const [label, route, module, width, height] of [
      ['popup', '', 'compact-home', 380, 560], ['dashboard', '?view=full&module=media', 'media', 1440, 900],
      ['settings', '?view=full&module=settings', 'settings', 1440, 900],
      ['utilities', '?view=full', 'utils', 1440, 900], ['dense', '?view=full', 'password', 1280, 800],
      ['dashboard-1024', '?view=full', 'media', 1024, 768],
    ]) {
      await page.setViewportSize({ width, height });
      await page.goto(url + route);
      await page.locator('.module-content.active').waitFor();
      if (label !== 'popup' && (module !== 'media' || label === 'dashboard-1024')) {
        await page.locator(`.sidebar-btn[data-module="${module}"]`).click();
      }
      if (module === 'utils') {
        await page.locator('#focus-timer-display').evaluate(el => el.scrollIntoView({ block: 'center' }));
      }
      const data = await metrics(page);
      assert.equal(data.scrollWidth, width);
      if (stage === 'after') {
        assert.ok(data.loaded.includes('WG Inter') && data.loaded.includes('WG Space Grotesk'));
        if (label === 'popup') {
          await page.getByRole('combobox', { name: 'Find a tool' }).waitFor();
          await page.locator('#focus-time').waitFor();
          assert.equal(await page.locator('.module-content.active').getAttribute('data-module'), module);
        } else {
          assert.equal(await page.locator('.sidebar-btn[aria-current=page]').getAttribute('data-module'), module);
        }
        if (module === 'utils') {
          const ruler = page.locator('#focus-progress-ruler');
          await ruler.waitFor({ state: 'visible' });
          assert.equal(await ruler.locator('progress').evaluate(el => el.value), 0);
          assert.equal(await page.locator('#focus-start-btn').isEnabled(), true);
        }
      }
      if (module === 'settings' && stage === 'after') {
        await settingsCapture(page, stage + '-' + label + '-chromium');
      } else {
        await screenshot(page, stage + '-' + label + '-chromium');
      }
      if (module === 'utils' && stage === 'after') await screenshot(page.locator('.wg-focus-face'), 'after-focus-chromium');
      console.log(stage, label, context.browser().version(), JSON.stringify(data));
    }
    if (stage === 'after') {
      await page.evaluate(async () => {
        const tab = await chrome.tabs.getCurrent();
        await chrome.tabs.setZoom(tab.id, 2);
      });
      const zoomed = await metrics(page);
      assert.ok(zoomed.width <= 512);
      assert.equal(zoomed.width, zoomed.scrollWidth);
      await screenshot(page, 'dashboard-chromium-zoom-200');
      await page.evaluate(async () => chrome.tabs.setZoom((await chrome.tabs.getCurrent()).id, 1));
      await page.waitForFunction(() => innerWidth === 1024);

      for (const source of ['media', 'utils']) {
        await page.locator(`.sidebar-btn[data-module="${source}"]`).click();
        await page.locator('.sidebar-btn[data-module=settings]').click();
        await settingsCapture(page, 'settings-from-' + source + '-chromium');
      }
      await page.waitForFunction(async () =>
        (await chrome.storage.local.get('lastActiveModule')).lastActiveModule === 'settings');
      const reopened = await context.newPage();
      const reopenedErrors = checkPage(reopened);
      await reopened.setViewportSize({ width: 690, height: 760 });
      await reopened.goto(url + '?view=full');
      await settingsCapture(reopened, 'settings-reopened-chromium');
      await reopened.close();
      assert.deepEqual(reopenedErrors, []);

      const [options] = await Promise.all([
        context.waitForEvent('page'),
        page.evaluate(() => chrome.runtime.openOptionsPage()),
      ]);
      const optionErrors = checkPage(options);
      await options.waitForURL(url + '?view=full&module=settings');
      await settingsCapture(options, 'settings-options-chromium');
      assert.deepEqual(optionErrors, []);
      await options.close();
    }
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

async function main() {
  const work = await mkdtemp(join(tmpdir(), 'wg-visual-'));
  try {
    if (evidence) await mkdir(evidence, { recursive: true });
    if (stage !== 'before') await showcase(work);
    if (extension) await installed(work);
  } finally {
    await rm(work, { recursive: true, force: true, maxRetries: 5 });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
