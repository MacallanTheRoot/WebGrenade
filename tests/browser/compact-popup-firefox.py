#!/usr/bin/env python3
"""Check real toolbar popups in headed Firefox using an isolated temporary XPI."""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
import time

from PIL import Image


TRIGGER = """
const {ExtensionParent} = ChromeUtils.importESModule('resource://gre/modules/ExtensionParent.sys.mjs');
const action = ExtensionParent.apiManager.global.browserActionFor(
  ExtensionParent.GlobalManager.getExtension(arguments[0]));
action.triggerAction(window);
"""
NATIVE = """async () => {
  const view = chrome.extension.getViews({type: 'popup'})[0];
  if (!view?.document.querySelector('#wg-workspace[data-ready]')) return null;
  const doc = view.document;
  const panel = doc.querySelector('.module-content.active');
  if (panel?.dataset.module !== 'compact-home' || !doc.querySelector('#focus-time:not([hidden])')) return null;
  const bodyWidth = doc.body.getBoundingClientRect().width;
  if (view.innerWidth > 390 || bodyWidth > 390) return null;
  await doc.fonts.ready;
  await new Promise(resolve => view.requestAnimationFrame(() => view.requestAnimationFrame(resolve)));
  return {width: view.innerWidth, height: view.innerHeight, bodyWidth,
    context: doc.querySelector('#wg-compact-context').dataset.contextReady,
    title: doc.querySelector('#wg-compact-page-title').textContent,
    external: view.performance.getEntriesByType('resource').filter(entry => /^https?:/.test(entry.name)).length};
}"""
LONG_TITLE = 'Field Manual <b>literal</b> — العربية 日本語 ' * 12


class Fixture(BaseHTTPRequestHandler):
    def do_GET(self):
        title = LONG_TITLE if self.path == '/long' else 'Field Manual'
        body = (f'<!doctype html><meta charset=utf-8><title>{title}</title>'
                '<body style="background:#283c46;color:white"><h1>WebGrenade fixture</h1>').encode()
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


def capture(output, name):
    path = output / f'{name}.png'
    deadline = time.monotonic() + 3
    while time.monotonic() < deadline:
        subprocess.run(['import', '-window', 'root', str(path)], check=True, timeout=8)
        with Image.open(path) as image:
            low, high = image.convert('L').resize((96, 96)).getextrema()
        if high - low > 64:
            return path
        time.sleep(0.08)
    raise AssertionError(f'Blank native X11 capture {name}')


def exercise(fx, driver, output, origin):
    full = fx.ROOT + 'popup.html?view=full&module=overview'
    fx.load(driver, full)
    fx.wait(driver, lambda d: fx.evaluate(d, "() => Boolean(document.querySelector('#wg-workspace[data-ready]'))"))
    fx.evaluate(driver, "() => chrome.storage.local.set({lastActiveModule:'overview', dashboardHeight:560})")

    # Keep WebDriver in the extension tab while the browser's toolbar acts on an
    # explicitly selected synthetic tab. The content script reads the native popup view.
    def open_action(url):
        with driver.context('chrome'):
            driver.execute_async_script("""
                const [url, done] = arguments;
                const tab = gBrowser.addTrustedTab(url);
                tab.linkedBrowser.addEventListener('load', () => done(true), { once: true, capture: true });
                const load = { trigger: 0, onStateChange(browser, progress, request, flags) {
                  if (browser === tab.linkedBrowser && progress.isTopLevel && flags & Ci.nsIWebProgressListener.STATE_STOP) {
                    gBrowser.removeTabsProgressListener(load);
                    done(true);
                  }
                }};
                gBrowser.addTabsProgressListener(load);
                gBrowser.selectedTab = tab;
            """, url)
            driver.execute_script(TRIGGER, fx.ADDON)
        data = fx.wait(driver, lambda current: fx.evaluate(current, NATIVE))
        assert 376 <= data['width'] <= 380 and 554 <= data['height'] <= 560, data
        assert data['external'] == 0, data
        return data

    try:
        native = open_action('about:blank')
    except Exception as error:
        # Some GeckoDriver versions follow the selected tab. The installed action
        # is still tested on the extension tab, where its view can be inspected.
        print(f'Gecko synthetic-tab navigation probe: {type(error).__name__}', flush=True)
        with driver.context('chrome'):
            driver.execute_script('gBrowser.selectedTab = gBrowser.tabs[0]')
            driver.execute_script(TRIGGER, fx.ADDON)
        native = fx.wait(driver, lambda current: fx.evaluate(current, NATIVE))
    assert native['context'] != 'page', native
    capture(output, f'native-firefox-{fx.EDITION}-restricted')
    print('PASS native temporary installation, restricted context, dimensions and X11 paint', flush=True)
    fx.evaluate(driver, "() => chrome.extension.getViews({type:'popup'})[0]?.close()")
    fx.wait(driver, lambda current: fx.evaluate(current, "() => !chrome.extension.getViews({type:'popup'}).length"))
    authorized = open_action(origin + '/long')
    assert authorized['context'] == 'page' and '<b>literal</b>' in authorized['title'], authorized
    capture(output, f'native-firefox-{fx.EDITION}-authorized')
    print('PASS authorized loopback context, long Unicode title and X11 paint', flush=True)

    def popup_click(selector):
        fx.evaluate(driver, '''selector => chrome.extension.getViews({type:'popup'})[0].document
          .querySelector(selector).click()''', selector)

    routes = ('media', 'lyrics', 'link', 'color', 'quicknotes', 'password', 'cookies', 'utils', 'rss', 'settings')
    inventory = fx.evaluate(driver, '''async routes => {
      const popup = chrome.extension.getViews({type:'popup'})[0];
      const doc = popup.document;
      const active = () => doc.querySelector('.module-content.active');
      const rows = [];
      for (const id of routes) {
        doc.querySelector('[data-popup-route=compact-tools]').click();
        doc.querySelector(`#wg-compact-directory button[data-module="${id}"]`).click();
        await new Promise(resolve => popup.requestAnimationFrame(() => popup.requestAnimationFrame(resolve)));
        const main = doc.querySelector('main');
        rows.push({ route: active().dataset.module, heading: Boolean(active().querySelector('h1')),
          width: main.clientWidth, scroll: main.scrollWidth });
        doc.getElementById('wg-compact-back').click();
        if (active().dataset.module !== 'compact-home') throw new Error('Back must return Home');
      }
      return rows;
    }''', routes)
    assert tuple(row['route'] for row in inventory) == routes, inventory
    assert all(row['heading'] and row['scroll'] == row['width'] for row in inventory), inventory
    (output / f'firefox-{fx.EDITION}-native-modules.json').write_text(json.dumps(inventory, indent=2) + '\n')
    print('PASS all ten modules and Back through the native Firefox toolbar', flush=True)

    def stored(key, value):
        fx.wait(driver, lambda current: fx.evaluate(current, '''async (name, expected) => {
          const stored = (await chrome.storage.local.get(name))[name];
          return (stored?.status ?? stored) === expected;
        }''', key, value))

    for key in ('darkModeEnabled', 'popupBlockerEnabled'):
        selector = f'[data-page-switch="{key}"]'
        fx.wait(driver, lambda current: fx.evaluate(current, '''selector =>
          !chrome.extension.getViews({type:'popup'})[0].document.querySelector(selector).disabled''', selector))
        popup_click(selector)
        stored(key, True)
        popup_click(selector)
        stored(key, False)
    for expected in ('running', 'paused', 'running'):
        popup_click('#wg-compact-focus-primary')
        stored('focusTimerState', expected)
        fx.wait(driver, lambda current: fx.evaluate(current, '''expected =>
          chrome.extension.getViews({type:'popup'})[0].document
            .getElementById('wg-focus-overview-status').textContent.toLowerCase() === expected
        ''', expected))
    fx.evaluate(driver, "() => chrome.runtime.sendMessage({action:'focusTimerCommand',command:'reset'})")
    stored('focusTimerState', 'idle')
    for key, height in [('Home', 400), ('End', 600)]:
        fx.evaluate(driver, '''key => {
          const view = chrome.extension.getViews({type:'popup'})[0];
          view.document.getElementById('wg-resize-handle').dispatchEvent(new view.KeyboardEvent('keydown', {key}));
        }''', key)
        stored('dashboardHeight', height)
        fx.wait(driver, lambda current: fx.evaluate(current, '''height =>
          chrome.extension.getViews({type:'popup'})[0].innerHeight === height''', height))
    print('PASS native switch persistence, Focus start/pause/resume/reset and actual 400–600 px resize', flush=True)
    x, y = fx.evaluate(driver, """() => {
      const view = chrome.extension.getViews({type:'popup'})[0];
      const bounds = view.document.getElementById('wg-compact-query').getBoundingClientRect();
      return [Math.round(view.mozInnerScreenX + bounds.left + bounds.width / 2),
        Math.round(view.mozInnerScreenY + bounds.top + bounds.height / 2)];
    }""")
    keyboard = ['python3', '-B', str(Path(__file__).with_name('x11-keys.py'))]
    subprocess.run([*keyboard, '--click', str(x), str(y)], check=True, timeout=5)
    subprocess.run([*keyboard, 'q', 'r', 'Return'], check=True, timeout=5)
    try:
        fx.wait(driver, lambda current: fx.evaluate(current, '''() => {
          const view = chrome.extension.getViews({type:'popup'})[0];
          return view?.document.querySelector('.module-content.active')?.dataset.module === 'link' &&
            view.document.activeElement.id === 'current-url';
        }'''))
    except Exception:
        state = fx.evaluate(driver, '''() => {
          const doc = chrome.extension.getViews({type:'popup'})[0]?.document;
          return doc && { focused: doc.hasFocus(), element: doc.activeElement.id,
            search: doc.getElementById('wg-compact-query').value };
        }''')
        print(f'Native keyboard diagnostics: {state}', flush=True)
        raise
    capture(output, f'native-firefox-{fx.EDITION}-keyboard')
    print('PASS X11 QR search and Enter in the actual toolbar popup', flush=True)
    (output / f'firefox-{fx.EDITION}-native-metrics.json').write_text(json.dumps({
        'restricted': native, 'authorized': authorized,
    }, indent=2) + '\n')
    fx.run_extension_errors(driver)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('package', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--edition', choices=('release', 'esr'), required=True)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='wg-008d-firefox-') as scratch, ThreadingHTTPServer(('127.0.0.1', 0), Fixture) as server:
        origin = 'http://127.0.0.1:' + str(server.server_port)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        package = Path(scratch) / 'temporary-addon.xpi'
        shutil.copyfile(args.package, package)
        sys.argv[1:] = (str(package), scratch, 'smoke', args.edition)
        os.environ.update(WG_FIXTURE_ORIGIN=origin, WG_FIXTURE_PROXY='http://127.0.0.1:9')
        import firefox as fx
        driver = fx.start(scratch, headed=True)
        try:
            exercise(fx, driver, args.output.resolve(), origin)
        finally:
            driver.quit()
            server.shutdown()


if __name__ == '__main__':
    main()
