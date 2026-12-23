#!/usr/bin/env node
// Page tools against a local page. A copied manifest grants site access in place of the toolbar gesture.
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { cp, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { chromium } = require('playwright');

const feed = `<rss><channel><title>Feed</title>
  <item><title>Markup</title><link>https://example.test/a</link><description>&lt;p&gt;First &lt;b&gt;bo&lt;/b&gt;ld&lt;/p&gt;&lt;p&gt;Second&lt;/p&gt;&lt;script&gt;bad()&lt;/script&gt;</description></item>
  <item><title>Image</title><link>https://example.test/b</link><description>&lt;img src="x.png" title="Image text"&gt;</description></item>
  <item><title>Plain</title><link>https://example.test/c</link><description>2 plus 2</description></item></channel></rss>`;

async function main() {
  const work = await mkdtemp(join(tmpdir(), 'wg-page-tools-'));
  const extension = join(work, 'extension');
  await cp(resolve(process.argv[2]), extension, { recursive: true });
  const manifest = JSON.parse(await readFile(join(extension, 'manifest.json'), 'utf8'));
  manifest.host_permissions = manifest.optional_host_permissions;
  manifest.permissions.push(...manifest.optional_permissions);
  delete manifest.optional_host_permissions;
  delete manifest.optional_permissions;
  await writeFile(join(extension, 'manifest.json'), JSON.stringify(manifest));
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', request.url === '/feed' ? 'application/rss+xml' : 'text/html');
    response.end(request.url === '/feed' ? feed : `<!doctype html><title>Page</title>
      <body style="user-select:none" oncontextmenu="return false"><p id="text">Text</p><audio></audio>
      <div class="thread-list">Kept</div><div class="box ad-slot">Ad</div></body>`);
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${server.address().port}`;
  let context;
  try {
    context = await chromium.launchPersistentContext(join(work, 'profile'), { channel: 'chromium',
      args: [`--load-extension=${extension}`, `--disable-extensions-except=${extension}`] });
    context.setDefaultTimeout(5000);
    const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
    const root = new URL('popup.html', worker.url()).href;
    const site = await context.newPage();
    await site.goto(origin);
    const tab = await worker.evaluate(async url => (await chrome.tabs.query({})).find(tab => tab.url?.startsWith(url)).id, origin);
    // A saved preference must not claim that a page without the tool runs it.
    await worker.evaluate(host => chrome.storage.local.set({ darkModeEnabled: true, popupBlockerEnabled: true,
      volumeBoosterEnabled: true, blockedCounts: { [host]: 7 } }), '127.0.0.1');

    async function dashboard(source, route) {
      const page = await context.newPage();
      await page.goto(`${root}?view=full&module=${route}${source}`);
      await page.locator('#wg-workspace[data-ready]').waitFor();
      return page;
    }
    const click = (page, id) => page.locator('#' + id).evaluate(element => element.click());
    const checked = (page, id, value) => page.waitForFunction(([id, value]) => {
      const input = document.getElementById(id);
      return !input.disabled && input.checked === value;
    }, [id, value]);
    const display = selector => site.locator(selector).evaluate(element => getComputedStyle(element).display);
    const blocksMenu = () => site.locator('#text').evaluate(element =>
      !element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));

    const page = await dashboard(`#tab=${tab}`, 'utils');
    for (const id of ['toggle-dark-mode', 'toggle-popup-killer', 'toggle-right-click', 'toggle-page-cleaner']) await checked(page, id, false);
    assert.equal(await page.locator('#blocked-count-badge').textContent(), '7');
    assert.equal(await page.locator('[data-page-note]').isVisible(), false);
    console.log('PASS switches show what runs on the source page');

    await click(page, 'toggle-dark-mode');
    await site.locator('#wg-dark-mode').waitFor({ state: 'attached' });
    await checked(page, 'toggle-dark-mode', true);
    await click(page, 'toggle-page-cleaner');
    await site.waitForFunction(() => getComputedStyle(document.querySelector('.ad-slot')).display === 'none');
    assert.equal(await display('.thread-list'), 'block');
    assert.equal(await blocksMenu(), true);
    await click(page, 'toggle-right-click');
    await page.getByText('Right Click Unlocker on for this page').waitFor();
    assert.equal(await blocksMenu(), false);
    await page.reload();
    for (const id of ['toggle-dark-mode', 'toggle-page-cleaner', 'toggle-right-click']) await checked(page, id, true);
    await click(page, 'toggle-page-cleaner');
    await click(page, 'toggle-right-click');
    await page.getByText('Right Click Unlocker off for this page').waitFor();
    assert.equal(await blocksMenu(), true);
    assert.equal(await display('.ad-slot'), 'block');
    console.log('PASS page tools turn on and off and survive a dashboard reload');

    await click(page, 'pip-mode-btn');
    await page.getByText('No video found on this page').waitFor();
    await page.locator('[data-route="media"]').first().evaluate(element => element.click());
    await checked(page, 'toggle-volume-booster', false);
    await click(page, 'toggle-volume-booster');
    await checked(page, 'toggle-volume-booster', true);
    assert.match(await page.locator('#volume-booster-status').textContent(), /^Playing at 100% on this page$/);
    await site.reload();
    await checked(page, 'toggle-volume-booster', false);
    console.log('PASS volume follows the page and Picture-in-Picture reports its result');

    const detached = await dashboard('', 'utils');
    for (const id of ['toggle-right-click', 'toggle-page-cleaner', 'copy-markdown-btn', 'fill-forms-btn', 'whitelist-site-btn', 'pip-mode-btn']) {
      assert.equal(await detached.locator('#' + id).isDisabled(), true, id);
    }
    assert.equal(await detached.locator('[data-page-note]').isVisible(), true);
    console.log('PASS page tools without a page are off and say why');

    const reader = await dashboard('', 'rss');
    await reader.locator('#rss-feed-url').fill(origin + '/feed');
    await reader.locator('#add-feed-btn').click();
    await reader.locator('.rss-item').nth(2).waitFor();
    assert.deepEqual(await reader.locator('.rss-item-description').allTextContents(), ['First bold Second', 'Image text', '2 plus 2']);
    console.log('PASS feed descriptions show text instead of markup');
  } finally {
    await context?.close();
    server.close();
    await rm(work, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
