#!/usr/bin/env node
const assert = require('node:assert/strict');
const { mkdtemp, mkdir, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { chromium } = require('playwright');

const [extension, output] = process.argv.slice(2).map(path => resolve(path));

async function run() {
  await mkdir(output, { recursive: true });
  const profile = await mkdtemp(join(tmpdir(), 'wg-motion-'));
  let context;
  const results = [];
  const errors = [];
  const external = [];
  const pass = value => { results.push(value); console.log('PASS ' + value); };
  try {
    context = await chromium.launchPersistentContext(profile, {
      channel: 'chromium',
      viewport: { width: 1440, height: 900 },
      args: [`--load-extension=${extension}`, `--disable-extensions-except=${extension}`,
        '--proxy-server=http://127.0.0.1:9'],
    });
    context.on('request', request => { if (/^https?:/.test(request.url())) external.push(request.url()); });
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    const origin = new URL(worker.url());
    const shot = name => page.screenshot({ path: join(output, name + '.png') });
    const waitSettled = () => page.waitForFunction(() => document.getAnimations().every(animation =>
      animation.playState === 'finished' || animation.playState === 'idle'));
    const open = async search => {
      await page.goto(new URL('popup.html' + search, origin).href);
      await page.locator('#wg-workspace[data-ready="true"]').waitFor();
      await page.evaluate(() => document.fonts.ready);
    };
    const timer = state => page.waitForFunction(name =>
      document.querySelector('#wg-focus-overview-status').textContent.endsWith(name), state);
    await open('?view=full&module=overview');
    await timer('Ready');
    const tokens = await page.evaluate(() => {
      const css = getComputedStyle(document.body);
      return ['instant', 'micro', 'fast', 'standard', 'emphasis', 'maximum']
        .map(name => css.getPropertyValue('--wg-motion-' + name).trim());
    });
    assert.deepEqual(tokens, ['0ms', '90ms', '140ms', '170ms', '220ms', '280ms']);
    assert.equal(await page.locator('.module-content.active').evaluate(panel => panel.getAnimations().length), 0);

    const rulerPosition = await page.locator('#focus-progress-ruler').evaluate(ruler => {
      WGDesign.setRulerProgress(ruler, .5);
      const pointer = getComputedStyle(ruler, '::after');
      const pointerWidth = parseFloat(pointer.width) + parseFloat(pointer.borderLeftWidth) +
        parseFloat(pointer.borderRightWidth);
      const offset = new DOMMatrixReadOnly(pointer.transform).m41 + pointerWidth / 2;
      const expected = ruler.clientWidth / 2;
      WGDesign.setRulerProgress(ruler, 0);
      return { offset, expected };
    });
    assert.ok(Math.abs(rulerPosition.offset - rulerPosition.expected) < 1, JSON.stringify(rulerPosition));

    const slider = await page.evaluate(async () => {
      const rail = document.querySelector('#wg-sidebar');
      const toggle = document.querySelector('#wg-sidebar-toggle');
      const start = rail.getBoundingClientRect().width;
      toggle.focus();
      toggle.click();
      const animation = rail.getAnimations().find(effect => ['width', 'inline-size'].includes(effect.transitionProperty));
      animation?.pause();
      if (animation) animation.currentTime = 65;
      await new Promise(requestAnimationFrame);
      return { start, middle: rail.getBoundingClientRect().width, expanded: toggle.getAttribute('aria-expanded') };
    });
    assert.equal(slider.expanded, 'false');
    assert.ok(slider.middle < slider.start && slider.middle > 72, JSON.stringify(slider));
    await shot('sidebar-065ms');
    await page.evaluate(() => {
      const rail = document.querySelector('#wg-sidebar');
      rail.getAnimations().forEach(animation => animation.play());
      const toggle = document.querySelector('#wg-sidebar-toggle');
      toggle.click(); toggle.click(); toggle.click();
    });
    await waitSettled();
    const settledRail = await page.locator('#wg-sidebar-toggle').evaluate(async control => [
      control.getAttribute('aria-expanded'), control === document.activeElement,
      (await chrome.storage.local.get('wg.dashboard.sidebar'))['wg.dashboard.sidebar'],
    ]);
    assert.deepEqual(settledRail, ['true', true, 'expanded']);
    pass('Shared token scale, static startup, and interruptible manual rail');

    const route = await page.evaluate(() => {
      const nav = id => document.querySelector(`.sidebar-btn[data-module="${id}"]`);
      nav('color').click();
      const former = document.querySelector('.module-content.active');
      const departure = former.getAnimations()[0];
      nav('settings').click(); nav('link').click();
      return {
        active: [...document.querySelectorAll('.module-content.active')].map(panel => panel.dataset.module),
        focused: document.activeElement.closest('.module-content')?.dataset.module,
        firstCancelled: !!departure && departure.playState === 'idle',
        route: new URLSearchParams(location.search).get('module'),
      };
    });
    assert.deepEqual(route, { active: ['link'], focused: 'link', firstCancelled: true, route: 'link' });
    await page.keyboard.press('Control+k');
    await page.locator('#wg-command-input').fill('Color Studio');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('.module-content.active').getAttribute('data-module'), 'color');
    await waitSettled();
    await page.keyboard.press('Control+k');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#wg-command-palette').evaluate(dialog => !dialog.open && dialog.inert), true);
    pass('Latest route wins, hidden route effect cancels, search keyboard input and native Escape');

    await page.locator('.sidebar-btn[data-module="overview"]').click();
    await waitSettled();
    const drawer = page.locator('#wg-customize-dialog');
    await page.locator('#wg-customize').click();
    await page.evaluate(() => {
      for (const animation of document.querySelector('#wg-customize-dialog').getAnimations()) {
        animation.pause();
        animation.currentTime = 55;
      }
    });
    await shot('drawer-055ms');
    await page.keyboard.press('Escape');
    assert.equal(await drawer.evaluate(dialog => !dialog.open && dialog.inert), true);
    await page.locator('#wg-customize').evaluate(button => button.click());
    await page.locator('#wg-customize-widgets').getByRole('button', { name: 'Move Quick Notes up', exact: true }).click();
    const rowSequence = await page.locator('#wg-customize-widgets').evaluate(list => {
      const row = list.querySelector('[data-widget-row="notes"]');
      const old = row.getAnimations()[0];
      list.querySelector('[aria-label="Move Quick Notes up"]').click();
      return { replacement: row !== list.querySelector('[data-widget-row="notes"]'),
        cancelled: !old || old.playState === 'idle' };
    });
    assert.deepEqual(rowSequence, { replacement: true, cancelled: true });
    await page.evaluate(() => {
      for (const animation of document.querySelector('#wg-customize-widgets').getAnimations({ subtree: true })) {
        animation.pause();
        animation.currentTime = 75;
      }
    });
    await shot('widget-reorder-075ms');
    await page.locator('#wg-customize-apply').evaluate(button => button.click());
    await page.waitForFunction(() => !document.querySelector('#wg-customize-dialog').open);
    await waitSettled();
    assert.equal(await page.locator('#wg-customize').evaluate(button => button === document.activeElement), true);
    assert.equal(await drawer.evaluate(dialog => dialog.inert && !dialog.matches(':modal')), true);
    await shot('widget-reorder-settled');
    pass('Drawer closes natively and reopens mid-exit, overlapping keyboard reorder and Apply preserve final order');

    await page.locator('#wg-focus-primary').evaluate(button => { button.click(); button.click(); });
    await timer('Running');
    const focusSweep = await page.locator('#wg-focus-material').evaluate(element => {
      const animation = element.getAnimations()[0];
      if (!animation) return false;
      animation.pause();
      animation.currentTime = 95;
      return true;
    });
    assert.equal(focusSweep, true);
    await shot('focus-start-095ms');
    assert.equal(await page.locator('#wg-focus-face').count(), 1);
    await page.locator('#wg-focus-primary').click();
    await timer('Paused');
    const progress = () => page.locator('#focus-progress-ruler progress').evaluate(node => node.value);
    const paused = await progress();
    assert.ok(paused > 0 && paused < .025);
    assert.equal(await page.locator('#wg-focus-material').evaluate(node => node.getAnimations().length), 0);
    await shot('focus-paused');
    await page.locator('#wg-focus-primary').click();
    await timer('Running');
    assert.ok(await progress() >= paused);
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    assert.equal(await page.locator('body').getAttribute('data-motion-hidden'), '');
    assert.equal(await page.locator('#wg-focus-material').evaluate(node => node.getAnimations().length), 0);
    await page.evaluate(() => {
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForFunction(previous => document.querySelector('#focus-progress-ruler progress').value > previous, paused);
    await page.locator('#wg-focus-reset').click();
    await timer('Ready');
    assert.equal(await progress(), 0);
    pass('Rapid Focus activation, single face, pause/resume, simulated visibility reconcile, and reset');

    await page.emulateMedia({ reducedMotion: 'reduce', forcedColors: 'active' });
    await page.locator('#wg-focus-primary').click();
    await timer('Running');
    await page.waitForFunction(() => document.querySelector('#focus-progress-ruler progress').value > 0);
    assert.equal(await page.evaluate(() => document.getAnimations().length), 0);
    assert.equal(await page.locator('#wg-focus-material').evaluate(node => getComputedStyle(node).display), 'none');
    await page.locator('#wg-tool-search').focus();
    await page.keyboard.press('Control+k');
    assert.equal(await page.locator('#wg-command-input').evaluate(input => input === document.activeElement), true);
    await shot('reduced-forced-colors-keyboard');
    await page.keyboard.press('Escape');
    await page.locator('#wg-focus-reset').click();
    await timer('Ready');
    await page.emulateMedia({ reducedMotion: 'reduce', forcedColors: 'none' });
    await shot('reduced-overview');
    pass('Live reduced motion, running progress, forced colors, and keyboard focus');

    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.setViewportSize({ width: 380, height: 560 });
    await open('');
    const height = await page.locator('body').evaluate(body => body.getBoundingClientRect().height);
    await page.locator('#wg-compact-query').fill('Color Studio');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    assert.equal(await page.locator('.module-content.active').getAttribute('data-module'), 'color');
    assert.equal(await page.locator('body').evaluate(body => body.getBoundingClientRect().height), height);
    await page.locator('#wg-compact-back').evaluate(control => control.click());
    await page.close();
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    pass('Compact keyboard navigation, fixed outer dimensions, closure during motion, no errors or external requests');
    await writeFile(join(output, 'motion-results.json'), JSON.stringify({ results, tokens, slider, errors, external }, null, 2));
  } finally {
    await context?.close();
    await rm(profile, { recursive: true, force: true });
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
