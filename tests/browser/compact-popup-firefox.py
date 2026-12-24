#!/usr/bin/env python3
"""Exercise a packaged extension through Firefox's real toolbar on isolated X11."""

import argparse
from datetime import datetime, timezone
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
from time import monotonic

from PIL import ImageGrab
from check_settings_pixels import check_pixels


LONG_TITLE = 'Field Manual <b>literal</b> — العربية 日本語 ' * 12
ROUTES = ('media', 'lyrics', 'link', 'color', 'quicknotes', 'password', 'cookies', 'utils', 'rss', 'settings')
SWITCHES = ('darkModeEnabled', 'popupBlockerEnabled')
HOME = 'compact-home'

# Resolve the attached ViewPopup in this chrome window. The hidden preload
# browser and an extension document loaded in a tab cannot satisfy this check.
LOOKUP = """
const {ExtensionParent} = ChromeUtils.importESModule('resource://gre/modules/ExtensionParent.sys.mjs');
const {ViewPopup} = ChromeUtils.importESModule('resource:///modules/ExtensionPopups.sys.mjs');
const extension = ExtensionParent.GlobalManager.getExtension(arguments[0]);
const popup = ViewPopup.for(extension, window);
"""
READ = """
() => {
  const panel = document.querySelector('.module-content.active');
  const ready = document.querySelector('#wg-workspace')?.dataset.ready;
  if (!panel || ready !== 'true' || document.fonts.status !== 'loaded') return null;
  const main = document.getElementById('wg-main');
  return {
    route: panel.dataset.module, heading: Boolean(panel.querySelector('h1')),
    height: innerHeight, width: innerWidth, bodyWidth: document.body.getBoundingClientRect().width,
    scroll: main.scrollWidth, client: main.clientWidth,
    box: [mozInnerScreenX, mozInnerScreenY, mozInnerScreenX + innerWidth, mozInnerScreenY + innerHeight],
    focused: document.hasFocus(), active: document.activeElement.id,
    external: performance.getEntriesByType('resource').filter(entry => /^https?:/.test(entry.name)).map(entry => entry.name)
  };
}
"""
OPEN = """
return {
  panel: popup?.panel?.state ?? null,
  view: popup?.shown && popup.browser?.browsingContext?.currentWindowGlobal?.innerWindowId,
  selected: gBrowser.selectedBrowser.currentURI.spec,
  focused: Services.focus.activeWindow === window
};
"""
OBSERVE = """
const action = ExtensionParent.apiManager.global.browserActionFor(extension);
CustomizableUI.addWidgetToArea(action.widget.id, CustomizableUI.AREA_NAVBAR);
const log = window.__wgNative = {events: [], console: [], requests: []};
for (const type of ['activate','deactivate','TabSelect','WebExtPopupLoaded','popupshowing',
                    'popupshown','popuphiding','popuphidden','ViewHiding']) {
  window.addEventListener(type, event => log.events.push({
    time: Date.now(), event: type, target: event.target.id ?? null,
    selected: gBrowser.selectedBrowser.currentURI.spec
  }), true);
}
const origin = arguments[1];
log.consoleObserver = {observe(message) {
  if (!(message instanceof Ci.nsIScriptError)) return;
  const {sourceName: source, errorMessage: messageText, lineNumber: line, flags, stack} = message;
  const relevant = source?.startsWith(origin) || /WebExtension context|Extension context/.test(messageText);
  if (relevant && !(flags & (Ci.nsIScriptError.warningFlag | Ci.nsIScriptError.infoFlag))) {
    log.console.push({time: Date.now(), source, message: messageText, line, stack: stack ? String(stack) : null});
  }
}};
Services.console.registerListener(log.consoleObserver);
log.requestObserver = {observe(subject) {
  const channel = subject.QueryInterface(Ci.nsIHttpChannel);
  if (channel.loadInfo.triggeringPrincipal?.URI?.spec.startsWith(origin)) {
    log.requests.push({time: Date.now(), url: channel.URI.spec});
  }
}};
Services.obs.addObserver(log.requestObserver, 'http-on-modify-request');
"""


class Fixture(BaseHTTPRequestHandler):
    def do_GET(self):
        title = LONG_TITLE.strip() if self.path == '/long' else 'Field Manual'
        body = (f'<!doctype html><meta charset=utf-8><title>{title}</title>'
                '<body style="background:#283c46;color:white"><h1>WebGrenade fixture</h1>').encode()
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


def now():
    return datetime.now(timezone.utc).isoformat(timespec='milliseconds')


class NativePopup:
    def __init__(self, fx, driver, output, evidence):
        self.fx = fx
        self.driver = driver
        self.output = output
        self.evidence = evidence
        self.view = None
        self.driver.set_context('chrome')
        self.chrome(OBSERVE, fx.ROOT)

    def chrome(self, script, *args):
        return self.driver.execute_script(LOOKUP + script, self.fx.ADDON, *args)

    def event(self, event, **details):
        self.evidence['timeline'].append({'time': now(), 'event': event, **details})

    def case(self, label, run):
        self.evidence['scenarios'].append(result := {'name': label, 'start': now()})
        try:
            value = run()
        except Exception as error:
            result.update(status='FAIL', error=str(error).strip(), end=now())
            raise
        result.update(status='PASS', end=now())
        print('PASS ' + label, flush=True)
        return value

    def keys(self, *keys, point=None):
        command = [sys.executable, '-B', str(Path(__file__).with_name('x11-keys.py'))]
        if point:
            command.extend(['--click', *map(str, point)])
        subprocess.run([*command, *keys], check=True, timeout=5)

    def state(self):
        return self.chrome(OPEN)

    def load_tab(self, url):
        assert self.view is None and self.state()['panel'] is None
        self.event('tab navigation requested', url=url)
        self.chrome("""
          gBrowser.selectedBrowser.loadURI(Services.io.newURI(arguments[1]),
            {triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal()});
        """, url)
        self.fx.wait(self.driver, lambda _: self.chrome("""
          const browser = gBrowser.selectedBrowser;
          return browser.currentURI.spec === arguments[1] && !browser.webProgress.isLoadingDocument;
        """, url))
        self.event('selected tab loaded', url=url)

    def evaluate(self, script, *args, tab=False):
        if not tab:
            self.require_open()
        result = self.driver.execute_async_script(LOOKUP + """
          const [addon, source, inputs, selectedTab, done] = arguments;
          const browser = selectedTab === 'sidebar'
            ? document.getElementById('sidebar').contentDocument.getElementById('webext-panels-browser')
            : selectedTab ? gBrowser.selectedBrowser : popup.browser;
          const actor = browser.browsingContext.currentWindowGlobal.getActor('MarionetteCommands');
          actor.executeScript(source, inputs, {timeout: 4000, async: true}).then(
            value => done({value}), error => done({error: String(error), stack: error.stack})
          );
        """, self.fx.ADDON, """
          const args = Array.from(arguments);
          const done = args.pop();
          Promise.resolve().then(() => (""" + script + """)(...args)).then(
            value => done({value}), error => done({error: String(error), stack: error.stack})
          );
        """, list(args), tab)
        if not tab:
            self.require_open()
        if 'error' in result:
            raise AssertionError(result)
        reply = result['value']
        if 'error' in reply:
            raise AssertionError(reply)
        return reply.get('value')

    def require_open(self):
        state = self.state()
        if state['panel'] != 'open' or self.view != state['view'] or not state['focused']:
            self.evidence['unexpected_closures'].append({'time': now(), 'expected_view': self.view, **state})
            raise AssertionError(f'Native popup lost, replaced or unfocused: {state}')
        return state

    def read(self):
        return self.evaluate(READ)

    def route(self, route):
        data = self.fx.wait(self.driver, lambda _: (
            data if (data := self.read()) and data['route'] == route else False))
        assert data['heading'], data
        assert data['scroll'] == data['client'] and not data['external'], data
        self.event('route', **data)
        return data

    def open(self, route=HOME, height=560):
        closed = self.state()
        assert self.view is None and closed['panel'] is None and closed['focused'], closed
        point = self.chrome("""
          const node = ExtensionParent.apiManager.global.browserActionFor(extension).widget.forWindow(window).node;
          const r = node.getBoundingClientRect();
          return [Math.round(mozInnerScreenX + r.x + r.width / 2), Math.round(mozInnerScreenY + r.y + r.height / 2)];
        """)
        self.event('physical toolbar click', point=point, selected=closed['selected'])
        started = monotonic()
        self.keys(point=point)
        state = self.fx.wait(self.driver, lambda _: (state if (state := self.state())['panel'] == 'open' else False))
        self.view = state['view']
        assert self.view and state['selected'] == closed['selected'], state
        self.event('native popup shown', **state)
        data = self.route(route)
        assert 376 <= data['width'] <= 380 and data['bodyWidth'] == data['width'], data
        assert abs(data['height'] - height) <= (6 if height == 560 else 0), data
        self.capture(None, data)
        self.evidence['open_to_paint_ms'].append({'route': route, 'ms': (monotonic() - started) * 1000})
        return data

    def finish_closure(self, reason):
        self.fx.wait(self.driver, lambda _: self.state()['panel'] is None)
        self.event('expected destruction observed', reason=reason, view=self.view)
        self.view = None

    def close(self, reason):
        self.require_open()
        self.event('expected closure requested', reason=reason, view=self.view)
        self.keys('Escape')
        self.finish_closure(reason)

    def capture(self, name, data=None):
        data = data or self.read()

        def painted(_):
            image = ImageGrab.grab(xdisplay=os.environ['DISPLAY'], bbox=tuple(map(round, data['box'])))
            low, high = image.convert('L').resize((96, 96)).getextrema()
            return image if high - low > 64 else False

        image = self.fx.wait(self.driver, painted)
        self.require_open()
        if name:
            image.save(self.output / f'native-{name}.png')
        return image

    def activate(self, selector, *, tab=False, closes=False):
        point = self.evaluate("""selector => {
          const node = document.querySelector(selector);
          if (!node || node.disabled || node.getAttribute('aria-disabled') === 'true') return null;
          node.scrollIntoView({block:'nearest'});
          const r = node.getBoundingClientRect();
          const x = r.x + r.width / 2, y = r.y + r.height / 2;
          if (!node.contains(document.elementFromPoint(x, y))) return null;
          return [Math.round(mozInnerScreenX + x), Math.round(mozInnerScreenY + y)];
        }""", selector, tab=tab)
        assert point, f'Native action is unavailable: {selector}'
        self.event('physical click', selector=selector, point=point)
        self.keys(point=point)
        if not tab and not closes:
            self.require_open()

    def stored(self, key, expected):
        self.fx.wait(self.driver, lambda _: self.evaluate("""async (name, expected) => {
          const value = (await chrome.storage.local.get(name))[name];
          return (value?.status ?? value) === expected;
        }""", key, expected))

    def back(self):
        self.activate('#wg-compact-back')
        self.route(HOME)

    def collect(self):
        self.evidence.update(self.chrome("""
          const {events, console, requests} = window.__wgNative;
          return {browser_events: events, console_errors: console, extension_requests: requests};
        """))
        self.fx.run_extension_errors(self.driver)

    def check_console(self):
        hidden = [item['time'] for item in self.evidence['browser_events']
                  if item['event'] == 'SidebarHiding' or item['event'] == 'ViewHiding' and
                  (item['target'] or '').startswith('PanelUI-webext-')]
        unexplained = []
        for entry in self.evidence['console_errors']:
            if (entry['source'] == 'resource://gre/modules/ExtensionParent.sys.mjs' and
                    entry['message'] == 'WebExtension context not found!' and
                    'recvRemoveListener@' in (entry['stack'] or '') and
                    any(0 <= entry['time'] - time <= 500 for time in hidden)):
                entry['classification'] = 'Gecko listener removal after popup or sidebar destruction'
            else:
                unexplained.append(entry)
        assert not unexplained, f'Unclassified popup lifecycle console errors: {unexplained}'


def exercise(test, origin):
    fx, driver = test.fx, test.driver

    def open_restricted():
        test.load_tab('about:blank')
        test.open()
        assert test.evaluate("""() =>
          document.querySelector('#wg-compact-context').disabled &&
          document.querySelector('#wg-compact-context').dataset.contextReady !== 'page' &&
          [...document.querySelectorAll('[data-page-switch]')].every(input => input.disabled)
        """)
        test.capture('home')
        test.capture('restricted')
        test.close('restricted fixture complete')

    test.case('restricted toolbar opening and paint', open_restricted)

    def authorized():
        test.load_tab(origin + '/page')
        test.open()
        assert test.evaluate("""() =>
          document.querySelector('#wg-compact-context').dataset.contextReady === 'page' &&
          document.querySelector('#wg-compact-page-title').textContent === 'Field Manual'
        """)
        test.capture('authorized')
        test.close('switch fixture to long title')
        test.load_tab(origin + '/long')
        test.open()
        assert test.evaluate("""(title, url) => {
          const text = document.querySelector('#wg-compact-page-title');
          return document.querySelector('#wg-compact-context').dataset.contextReady === 'page' &&
            text.textContent === title && !text.children.length && document.querySelector('#current-url').value === url;
        }""", LONG_TITLE.strip(), origin + '/long')
        test.capture('long-title')

    test.case('authorized active tab and literal Unicode title', authorized)

    def toggle(key, value):
        selector = f'[data-page-switch="{key}"]'
        check = """(selector, value) => {
          const input = document.querySelector(selector);
          return !input.disabled && input.getAttribute('aria-disabled') !== 'true' && input.checked === value;
        }"""
        fx.wait(driver, lambda _: test.evaluate(check, selector, not value))
        test.activate(selector)
        test.stored(key, value)
        fx.wait(driver, lambda _: test.evaluate(check, selector, value))
        if key == 'darkModeEnabled':
            assert test.evaluate("value => Boolean(document.querySelector('#wg-dark-mode')) === value",
                                 value, tab=True)

    for key in SWITCHES:
        test.case(key + ' enable and persistence', lambda key=key: toggle(key, True))
    test.capture('switches-on')

    def timer(status):
        fx.wait(driver, lambda _: test.evaluate("""() => {
          const button = document.querySelector('#wg-compact-focus-primary');
          return !button.disabled && button.getAttribute('aria-disabled') !== 'true';
        }"""))
        test.activate('#wg-compact-focus-primary')
        test.stored('focusTimerState', status)
        fx.wait(driver, lambda _: test.evaluate("""status =>
          document.querySelector('#wg-focus-overview-status').textContent.toLowerCase() === status
        """, status))

    test.case('Focus start', lambda: timer('running'))
    test.capture('focus-running')
    test.case('Focus pause', lambda: timer('paused'))
    test.capture('focus-paused')

    def reopen():
        test.close('verify state across destruction')
        test.open()
        for key in SWITCHES:
            test.stored(key, True)
        fx.wait(driver, lambda _: test.evaluate("""() =>
          [...document.querySelectorAll('[data-page-switch]')].every(input => input.checked) &&
          document.querySelector('#wg-focus-overview-status').textContent === 'Paused'
        """))

    test.case('intentional close, reopen, switches and paused Focus persist', reopen)
    for key in SWITCHES:
        test.case(key + ' disable and persistence', lambda key=key: toggle(key, False))
    test.case('Focus resume', lambda: timer('running'))

    def resize():
        for key, height, label in [('Home', 400, 'minimum'), ('End', 600, 'maximum')]:
            test.evaluate("""() => document.querySelector('#wg-resize-handle').focus()""")
            test.keys(key)
            test.stored('dashboardHeight', height)
            fx.wait(driver, lambda _: test.read()['height'] == height)
            test.capture(label + '-height')
        test.close('verify maximum resize persistence')
        test.open('settings', 600)
        test.back()

    def search():
        test.activate('#wg-compact-query')
        test.keys('q', 'r')
        fx.wait(driver, lambda _: test.evaluate("""() =>
          document.activeElement.matches('#wg-compact-query:focus-visible') &&
          document.activeElement.getAttribute('aria-expanded') === 'true' &&
          document.querySelector('#wg-compact-results [aria-selected=true]').textContent === 'QR Code'
        """))
        test.capture('search')
        test.keys('Return')
        result = test.route('link')
        assert result['focused'] and result['active'] == 'current-url', result
        test.capture('qr-destination')
        test.back()

    test.case('physical QR search, visible keyboard focus and Enter destination', search)

    def directory():
        test.activate('[data-popup-route=compact-tools]')
        test.route('compact-tools')

    test.case('All Tools toolbar navigation', directory)
    test.capture('all-tools')
    test.back()

    def module(route):
        directory()
        test.activate(f'#wg-compact-directory button[data-module="{route}"]')
        test.route(route)
        test.back()

    for route in ROUTES:
        test.case('All Tools → ' + route + ' → Home', lambda route=route: module(route))

    def reset():
        test.activate('#wg-compact-focus-settings')
        test.route('utils')
        test.activate('#focus-reset-btn')
        test.stored('focusTimerState', 'idle')
        test.back()

    test.case('Focus reset via Utilities control', reset)

    def settings():
        test.activate('.wg-compact-bottom [data-popup-route=settings]')
        test.route('settings')
        data = test.evaluate("""() => [...document.querySelectorAll('#permission-capabilities button')].map(button => {
          const range = document.createRange();
          range.selectNodeContents(button);
          return { label: button.textContent, name: button.getAttribute('aria-label'), rows: range.getClientRects().length,
            width: button.getBoundingClientRect().width, disabled: button.disabled };
        })""")
        assert [row['name'] for row in data[:3]] == [
            'Enable Cookie Manager', 'Enable History Cleaner', 'Enable Focus notifications'
        ], data
        assert all(row['label'] == 'Enable' and row['rows'] == 1 and row['width'] >= 76 and
                   not row['disabled'] for row in data), data
        test.evidence['settings_geometry'] = data
        geometry = test.evaluate("""() => {
          const boxes = {};
          for (const [key, selector] of Object.entries({
            heading: '.module-content.active h1', permission: '#permission-capabilities button'
          })) {
            const range = document.createRange();
            range.selectNodeContents(document.querySelector(selector));
            const {left, top, right, bottom} = range.getBoundingClientRect();
            boxes[key] = [left, top, right, bottom];
          }
          return {viewport: [innerWidth, innerHeight], textBoxes: boxes};
        }""")
        with BytesIO() as image:
            test.capture('settings').save(image, format='PNG')
            test.evidence['settings_pixels'] = check_pixels(image.getvalue(), geometry)
        assert test.evaluate("""() => {
          const main = document.getElementById('wg-main');
          main.scrollTop = main.scrollHeight;
          return main.scrollTop > 0 && getComputedStyle(main).overflowY === 'auto';
        }""")
        test.back()

    test.case('Compact Settings, unfragmented Enable and usable scroll region', settings)
    test.case('physical resize keys, 400/600 px paint and height persists', resize)

    def notes():
        directory()
        test.activate('#wg-compact-directory button[data-module=quicknotes]')
        test.route('quicknotes')
        selector = '#quick-notes-textarea'
        test.activate(selector)
        test.keys('w', 'g', 'space', 'n', 'o', 't', 'e')
        test.stored('quickNotes', 'wg note')
        test.close('verify Notes and route persistence')
        test.open('quicknotes', 600)
        assert test.evaluate('selector => document.querySelector(selector).value === "wg note"', selector)
        test.back()

    test.case('Notes and route restoration after deliberate close', notes)

    def cycles():
        test.close('prepare restricted recovery')
        test.load_tab('about:blank')
        for index in range(1, 11):
            test.open('quicknotes', 600)
            test.back()
            assert test.evaluate("""() => document.querySelector('#wg-compact-context').disabled &&
              document.querySelector('#wg-compact-context').dataset.contextReady !== 'page'""")
            test.close(f'restricted recovery cycle {index}/10')
        test.load_tab(origin + '/page')
        test.open('quicknotes', 600)
        test.back()
        assert test.evaluate("""() => document.querySelector('#wg-compact-context').dataset.contextReady === 'page'""")

    test.case('ten intentional cycles and restricted-context recovery', cycles)

    def launch():
        tab_count = test.chrome('return gBrowser.tabs.length')
        expected_route = 'quicknotes'
        test.stored('lastActiveModule', expected_route)
        expected_url = fx.ROOT + f'popup.html?view=full&module={expected_route}'
        test.activate('#wg-open-dashboard')
        # The application replaces the launch URL as soon as the dashboard is ready.
        # A polling assertion must target that durable state.
        try:
            fx.wait(driver, lambda _: test.chrome('return gBrowser.selectedBrowser.currentURI.spec') == expected_url)
        except Exception:
            test.event('dashboard launch wait failed', expected=expected_url, selected=test.state()['selected'])
            raise
        assert test.chrome('return gBrowser.tabs.length') == tab_count + 1
        test.close('dismiss the popup after the dashboard tab opens')
        dashboard = fx.wait(driver, lambda _: test.evaluate(READ, tab=True))
        assert dashboard['route'] == expected_route and dashboard['heading'] and not dashboard['external'], dashboard
        test.event('dashboard launch ready', route=dashboard['route'])
        image = ImageGrab.grab(xdisplay=os.environ['DISPLAY'])
        assert image.convert('L').resize((96, 96)).getextrema()[1] > 96
        image.save(test.output / 'dashboard-launch.png')

    test.case('dashboard launcher and deliberate popup dismissal', launch)

    def options():
        test.evaluate('() => chrome.runtime.openOptionsPage()', tab=True)
        fx.wait(driver, lambda _: 'module=settings' in test.chrome('return gBrowser.selectedBrowser.currentURI.spec'))
        data = fx.wait(driver, lambda _: test.evaluate(READ, tab=True))
        assert data['route'] == 'settings' and not data['external'], data

    test.case('native Options entry selects Dashboard Settings', options)

    def permission():
        test.activate('[aria-label="Enable Focus notifications"]', tab=True)
        fx.prompt(driver, 'allow')
        fx.wait(driver, lambda _: test.evaluate("""async () =>
          await chrome.permissions.contains({permissions:['notifications']}) &&
          Boolean(document.querySelector('[aria-label="Revoke Focus notifications"]'))
        """, tab=True))
        test.activate('[aria-label="Revoke Focus notifications"]', tab=True)
        fx.wait(driver, lambda _: test.evaluate("""async () =>
          !await chrome.permissions.contains({permissions:['notifications']}) &&
          Boolean(document.querySelector('[aria-label="Enable Focus notifications"]'))
        """, tab=True))

    test.case('native permission prompt, Settings refresh and revocation', permission)

    def allow_all():
        offered = '() => !document.querySelector("#wg-allow-all").hidden'
        saved = """async () => {
          const {wgAutomaticPageSites = [], wgAllowAllAccepted = false} = await chrome.storage.local.get();
          const granted = await chrome.permissions.contains({permissions: ['cookies', 'history', 'notifications'],
            origins: ['http://*/*', 'https://*/*']});
          return [granted, wgAllowAllAccepted, wgAutomaticPageSites.length];
        }"""

        def answer(action):
            fx.wait(driver, lambda _: test.evaluate(offered))
            point = test.evaluate("""() => {
              const r = document.querySelector('#wg-allow-all-btn').getBoundingClientRect();
              return [Math.round(mozInnerScreenX + r.x + r.width / 2), Math.round(mozInnerScreenY + r.y + r.height / 2)];
            }""")
            test.event('physical click', selector='#wg-allow-all-btn', point=point)
            test.keys(point=point)
            # The browser prompt can take the popup's place.
            fx.prompt(driver, action)
            fx.wait(driver, lambda _: test.chrome('return PopupNotifications.panel.state') == 'closed')
            if test.state()['panel'] == 'open':
                test.keys('Escape')
            test.finish_closure(f'permission prompt answered: {action}')

        # The previous case leaves the Settings dashboard in the selected tab.
        test.evaluate('async route => { await chrome.storage.local.set({lastActiveModule: route}); }', HOME, tab=True)
        test.open(height=600)
        test.capture('allow-all')
        answer('deny')
        assert test.evaluate(saved, tab=True) == [False, False, 0]
        test.open(height=600)
        answer('allow')
        fx.wait(driver, lambda _: test.evaluate(saved, tab=True) == [True, True, 2])
        test.open(height=600)
        assert not test.evaluate(offered)
        test.close('the accepted offer is gone')
        assert test.evaluate('() => chrome.permissions.remove({permissions: ["history"]})', tab=True)
        test.open(height=600)
        assert not test.evaluate(offered)
        test.close('the accepted offer stays away after a permission is revoked')

    test.case('allow all offer stays after a refusal and ends after acceptance', allow_all)

    def in_sidebar(script, *args):
        return test.evaluate(script, *args, tab='sidebar')

    def sidebar_shows(expected):
        def check(_):
            shown = in_sidebar("""() => document.querySelector('#wg-workspace[data-ready=true]') && [
              document.querySelector('#wg-compact-context').dataset.contextReady,
              document.querySelector('#wg-compact-page-title').textContent, document.querySelector('#current-url').value]""")
            return shown == expected
        fx.wait(driver, check)

    def select_tab(url):
        test.chrome("""
          const url = arguments[1];
          gBrowser.selectedTab = gBrowser.tabs.find(tab => tab.linkedBrowser.currentURI.spec === url) ??
            gBrowser.addTrustedTab(url);
        """, url)
        fx.wait(driver, lambda _: test.chrome("""
          const browser = gBrowser.selectedBrowser;
          return browser.currentURI.spec === arguments[1] && !browser.webProgress.isLoadingDocument;
        """, url))

    dark = '() => Boolean(document.querySelector("#wg-dark-mode"))'

    def sidebar():
        assert test.evaluate("""async route => {
          await chrome.storage.local.remove('wgAllowAllAccepted');
          await chrome.storage.local.set({lastActiveModule: route, wgAutomaticPageSites: [], darkModeEnabled: false});
          return chrome.permissions.remove({permissions: ['cookies', 'notifications'], origins: ['http://*/*', 'https://*/*']});
        }""", HOME, tab=True)
        test.load_tab(origin + '/page')
        test.open(height=600)
        test.activate('#wg-open-sidebar', closes=True)
        test.finish_closure('the sidebar replaces the popup')
        fx.wait(driver, lambda _: test.chrome("""
          const browser = document.getElementById('sidebar').contentDocument?.getElementById('webext-panels-browser');
          return SidebarController.isOpen && browser?.currentURI.spec.endsWith('?view=sidebar') &&
            !browser.webProgress.isLoadingDocument;
        """))
        test.chrome("""
          const box = document.getElementById('sidebar-box');
          new MutationObserver(() => {
            if (!SidebarController.isOpen) window.__wgNative.events.push({time: Date.now(), event: 'SidebarHiding'});
          }).observe(box, {attributes: true});
        """)
        # The toolbar click gave access to this page only.
        sidebar_shows(['page', 'Field Manual', origin + '/page'])
        select_tab(origin + '/long')
        sidebar_shows(['missing', 'Allow permissions to use page tools', ''])
        test.activate('#wg-allow-all-btn', tab='sidebar')
        fx.prompt(driver, 'allow')
        sidebar_shows(['page', LONG_TITLE.strip(), origin + '/long'])
        fx.wait(driver, lambda _: in_sidebar('() => document.querySelector("#wg-allow-all").hidden'))
        fx.wait(driver, lambda _: in_sidebar('() => !document.querySelector("[data-page-switch=darkModeEnabled]").disabled'))
        test.activate('[data-page-switch=darkModeEnabled]', tab='sidebar')
        fx.wait(driver, lambda _: test.evaluate(dark, tab=True))
        ImageGrab.grab(xdisplay=os.environ['DISPLAY']).save(test.output / 'sidebar.png')
        select_tab(origin + '/page')
        sidebar_shows(['page', 'Field Manual', origin + '/page'])
        fx.wait(driver, lambda _: in_sidebar(
            '() => !document.querySelector("[data-page-switch=darkModeEnabled]").checked') != test.evaluate(dark, tab=True))
        # The picker needs the all-site access here because the sidebar gives no temporary access.
        test.activate('[data-popup-target=eyedropper-btn]', tab='sidebar')
        test.activate('#eyedropper-btn', tab='sidebar')
        fx.wait(driver, lambda _: test.evaluate('() => Boolean(document.querySelector("#wg-eyedropper"))', tab=True))
        test.keys(point=test.evaluate('() => [Math.round(mozInnerScreenX + 300), Math.round(mozInnerScreenY + 300)]', tab=True))
        fx.wait(driver, lambda _: in_sidebar('() => document.querySelector("#color-hex").value') == '#283c46')
        in_sidebar('async () => { showModule("quicknotes"); await chrome.storage.local.set({quickNotes: "from the popup"}); }')
        fx.wait(driver, lambda _: in_sidebar('() => document.querySelector("#quick-notes-textarea").value') == 'from the popup')
        sizes = lambda: in_sidebar("""() => {
          const wide = [];
          for (const entry of [WGRoutes.compactHome, WGRoutes.compactTools, ...WGRoutes.compactRoutes]) {
            showModule(entry.id);
            const main = document.getElementById('wg-main');
            const panel = document.querySelector('.module-content.active');
            const edge = panel.getBoundingClientRect().right - parseFloat(getComputedStyle(panel).paddingInlineEnd);
            const over = [...panel.children].some(child => child.getBoundingClientRect().right > edge + 1);
            if (over || main.scrollWidth > main.clientWidth || document.documentElement.scrollWidth > innerWidth) wide.push(entry.id);
          }
          showModule('compact-home');
          return [innerWidth, innerHeight, document.body.offsetWidth, document.body.offsetHeight, wide];
        }""")
        # The window can still be resizing after the prompt closes.
        fx.wait(driver, lambda _: (size := sizes())[0] == size[2] and size[1] == size[3])
        assert not sizes()[4], sizes()

    test.case('sidebar opens from the popup, follows tabs and asks for access', sidebar)

    def shortcuts():
        def press(key):
            test.keys('Alt_L+Shift_L+' + key)

        def focus(expected):
            fx.wait(driver, lambda _: in_sidebar(
                'async () => (await chrome.storage.local.get("focusTimerState")).focusTimerState?.status') == expected)

        select_tab(origin + '/long')
        test.keys(point=test.evaluate('() => [Math.round(mozInnerScreenX + 300), Math.round(mozInnerScreenY + 300)]', tab=True))
        for expected in ('running', 'paused', 'running'):
            press('j')
            focus(expected)
        fx.wait(driver, lambda _: in_sidebar('() => chrome.action.getBadgeText({})') == '')
        in_sidebar('() => chrome.runtime.sendMessage({action: "focusTimerCommand", command: "reset"})')
        before = test.evaluate(dark, tab=True)
        for expected in (not before, before):
            press('l')
            fx.wait(driver, lambda _: test.evaluate(dark, tab=True) == expected)
        press('k')
        fx.wait(driver, lambda _: test.evaluate('() => Boolean(document.querySelector("#wg-eyedropper"))', tab=True))
        test.keys(point=test.evaluate('() => [Math.round(mozInnerScreenX + 300), Math.round(mozInnerScreenY + 300)]', tab=True))
        fx.wait(driver, lambda _: test.evaluate('() => document.body.parentElement.textContent.includes("#283c46 copied")', tab=True))
        in_sidebar('() => { showModule("settings"); }')
        fx.wait(driver, lambda _: in_sidebar('() => document.querySelectorAll("#shortcut-list kbd").length') == 5)
        press('u')
        fx.wait(driver, lambda _: not test.chrome('return SidebarController.isOpen'))
        press('o')
        fx.wait(driver, lambda _: test.state()['panel'] == 'open')
        test.view = test.state()['view']
        test.close('the popup opened from the keyboard')

    test.case('keyboard shortcuts run Focus, Dark Mode, the picker, the sidebar and the popup', shortcuts)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('package', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--edition', choices=('release', 'esr'), required=True)
    parser.add_argument('--attempt', type=int, default=1)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    evidence = {
        'edition': args.edition, 'attempt': args.attempt, 'start': now(),
        'revision': os.environ.get('WG_TESTED_REVISION') or subprocess.check_output(
            ['git', 'rev-parse', 'HEAD'], text=True).strip(),
        'harness_revision': sha256(Path(__file__).read_bytes()).hexdigest(),
        'package_sha256': sha256(args.package.read_bytes()).hexdigest(),
        'scenarios': [], 'timeline': [], 'unexpected_closures': [],
        'console_errors': [], 'open_to_paint_ms': [], 'first_failure': None, 'disposition': 'FAIL',
    }
    try:
        with tempfile.TemporaryDirectory(prefix='wg-native-firefox-') as scratch, \
                ThreadingHTTPServer(('127.0.0.1', 0), Fixture) as server:
            origin = f'http://127.0.0.1:{server.server_port}'
            threading.Thread(target=server.serve_forever, daemon=True).start()
            package = Path(scratch) / 'temporary-addon.xpi'
            shutil.copyfile(args.package, package)
            sys.argv[1:] = (str(package), scratch, 'smoke', args.edition)
            os.environ.update(WG_FIXTURE_ORIGIN=origin, WG_FIXTURE_PROXY='http://127.0.0.1:9')
            import firefox as fx

            driver = fx.start(scratch, headed=True)
            profile = Path(driver.capabilities['moz:profile'])
            evidence.update(version=driver.capabilities['browserVersion'], profile=profile.name,
                            display=os.environ['DISPLAY'])
            test = None
            try:
                test = NativePopup(fx, driver, args.output.resolve(), evidence)
                test.event('fresh disposable profile and temporary installation', profile=profile.name)
                exercise(test, origin)
                test.collect()
                test.check_console()
                assert not evidence['extension_requests'], evidence['extension_requests']
            except Exception as error:
                if test:
                    try:
                        test.collect()
                    except Exception as diagnostic_error:
                        error.add_note(f'Collecting diagnostics also failed: {diagnostic_error}')
                raise
            finally:
                driver.quit()
                server.shutdown()
                evidence['timeline'].append({'time': now(), 'event': 'browser quit',
                                             'profile_removed': not profile.exists()})
            assert not profile.exists(), 'GeckoDriver left the disposable browser profile behind'
            evidence['disposition'] = 'PASS'
    except Exception as error:
        failed = next((case for case in evidence['scenarios'] if case['status'] == 'FAIL'), None)
        evidence['first_failure'] = failed or {'error': f'{type(error).__name__}: {error}'}
        raise
    finally:
        evidence['end'] = now()
        (args.output / 'result.json').write_text(json.dumps(evidence, indent=2) + '\n')


if __name__ == '__main__':
    main()
