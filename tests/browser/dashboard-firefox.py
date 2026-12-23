#!/usr/bin/env python3
"""Run dashboard-specific checks on a generated XPI and capture settled paint."""
import argparse
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile

from check_settings_pixels import check_pixels
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.support.ui import Select


READINESS = Path(__file__).with_name('dashboard-readiness.js').read_text()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('package', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--edition', choices=('release', 'esr'), required=True)
    args = parser.parse_args()
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='wg-gecko-dashboard-') as scratch:
        xpi = Path(scratch) / 'temporary-addon.xpi'
        shutil.copyfile(args.package, xpi)
        sys.argv[1:] = [str(xpi), scratch, 'smoke', args.edition]
        os.environ.update(WG_FIXTURE_ORIGIN='http://127.0.0.1:9', WG_FIXTURE_PROXY='http://127.0.0.1:9')
        import firefox as fx
        from importlib import import_module
        visual = import_module('design-firefox')

        driver = fx.start(scratch)
        full = fx.ROOT + 'popup.html?view=full'

        def wait_css(selector):
            return fx.wait(driver, lambda current: current.find_element('css selector', selector))

        def select(route):
            nav = wait_css(f'.sidebar-btn[data-module="{route}"]')
            nav.send_keys(Keys.ENTER)
            wait_css(f'.module-content.active[data-module="{route}"]')
            assert nav.get_attribute('aria-current') == 'page'

        def ready(route, name=None):
            data = fx.evaluate(driver, READINESS, {'route': route})
            if name is not None:
                png = driver.get_screenshot_as_png()
                assert fx.evaluate(driver, READINESS, {'route': route}) == data
                check_pixels(png, data, ('heading', 'content'))
                (output / name).write_bytes(png)

        def no_overflow():
            bounds = fx.evaluate(driver, '''() => {
              const main = document.querySelector('main');
              return [innerWidth, document.documentElement.scrollWidth, main.clientWidth, main.scrollWidth];
            }''')
            assert bounds[0] == bounds[1] and bounds[2] == bounds[3], bounds

        try:
            visual.viewport(driver, 1440, 900)
            fx.load(driver, full + '&module=overview')
            wait_css('#focus-time:not([hidden])')
            ready('overview', '29-firefox-esr-dashboard.png' if args.edition == 'esr' else '27-firefox-dashboard.png')
            wait_css('#wg-sidebar-toggle').send_keys(Keys.SPACE)
            assert wait_css('#wg-sidebar-toggle').get_attribute('aria-expanded') == 'false'
            fx.wait(driver, lambda current: fx.evaluate(current, """async () =>
              (await chrome.storage.local.get('wg.dashboard.sidebar'))['wg.dashboard.sidebar'] === 'collapsed'"""))
            driver.refresh()
            wait_css('#wg-workspace[data-ready="true"]')
            assert wait_css('#wg-sidebar-toggle').get_attribute('aria-expanded') == 'false'
            wait_css('#wg-sidebar-toggle').send_keys(Keys.SPACE)
            assert wait_css('#wg-sidebar-toggle').get_attribute('aria-expanded') == 'true'
            print('PASS sidebar keyboard activation, reload and persistence')

            key = 'wg.dashboard.layout.v1'
            switch = '#wg-customize-widgets [data-widget-row=media] input'
            wait_css('#wg-customize').send_keys(Keys.ENTER)
            assert driver.switch_to.active_element.get_attribute('id') == 'wg-customize-close'
            wait_css(switch).send_keys(Keys.SPACE)
            wait_css('#wg-customize-close').send_keys(Keys.ESCAPE)
            assert driver.switch_to.active_element.get_attribute('id') == 'wg-customize'
            assert wait_css('[data-widget=media]').is_displayed()
            wait_css('#wg-customize').send_keys(Keys.ENTER)
            wait_css(switch).send_keys(Keys.SPACE)
            Select(wait_css('select[aria-label="Quick Notes width"]')).select_by_value('full')
            wait_css('[data-widget-row=notes] [data-command=up]').send_keys(Keys.ENTER)
            wait_css('#wg-customize-tools [aria-label="Remove QR Code"]').send_keys(Keys.ENTER)
            Select(wait_css('#wg-customize-tool-option')).select_by_value('media')
            wait_css('#wg-customize-add-tool').send_keys(Keys.ENTER)
            wait_css('#wg-customize-apply').send_keys(Keys.ENTER)
            fx.wait(driver, lambda current: not wait_css('#wg-customize-dialog').is_displayed())
            assert not wait_css('[data-widget=media]').is_displayed()
            assert wait_css('[data-widget=notes]').get_attribute('data-size') == 'full'
            prefs = fx.evaluate(driver, '(key) => chrome.storage.local.get(key).then(result => result[key])', key)
            assert [item['id'] for item in prefs['widgets']] == ['context', 'focus', 'notes', 'tools', 'media']
            assert prefs['tools'] == ['color', 'password', 'quicknotes', 'media']
            driver.refresh()
            fx.wait(driver, lambda current: not wait_css('[data-widget=media]').is_displayed())
            assert wait_css('#wg-quick-tools [data-route=media]').is_displayed()
            wait_css('#wg-customize').send_keys(Keys.ENTER)
            wait_css('#wg-customize-reset').send_keys(Keys.ENTER)
            wait_css('#wg-customize-apply').send_keys(Keys.ENTER)
            fx.wait(driver, lambda current: wait_css('[data-widget=media]').is_displayed())
            print('PASS Customize keyboard, Escape, width, ordering, shortcuts, reload and defaults')

            wait_css('#wg-context-url').send_keys('https://example.test/gecko')
            wait_css('#wg-context-qr').send_keys(Keys.ENTER)
            assert wait_css('#wg-context-code canvas').is_displayed()
            wait_css('#wg-context-url').clear()
            wait_css('#wg-context-url').send_keys('file:///not-a-web-page')
            wait_css('#wg-context-qr').send_keys(Keys.ENTER)
            assert wait_css('#wg-context-url').get_attribute('aria-invalid') == 'true'
            wait_css('#wg-context-url').clear()
            wait_css('#wg-focus-primary').send_keys(Keys.ENTER)
            fx.wait(driver, lambda current: wait_css('#wg-focus-primary').text == 'Pause')
            wait_css('#wg-focus-primary').send_keys(Keys.ENTER)
            fx.wait(driver, lambda current: wait_css('#wg-focus-primary').text == 'Resume')
            select('utils')
            assert wait_css('#focus-pause-btn').text == 'Resume'
            select('overview')
            assert wait_css('#wg-focus-primary').text == 'Resume'
            wait_css('#wg-focus-reset').send_keys(Keys.ENTER)
            fx.wait(driver, lambda current: wait_css('#wg-focus-primary').text == 'Start')
            wait_css('[data-widget=notes] a').send_keys(Keys.ENTER)
            wait_css('#quick-notes-textarea').send_keys('Synthetic Gecko note', Keys.ENTER, 'Second line')
            select('overview')
            fx.wait(driver, lambda current: 'Second line' in wait_css('#wg-overview-notes-text').text)
            assert 'No page media connected' in wait_css('[data-widget=media]').text
            assert visual.metrics(fx, driver)['external'] == 0
            ready('overview', f'overview-firefox-{args.edition}-notes.png')
            visual.viewport(driver, 420, 800)
            wait_css('#wg-customize').send_keys(Keys.ENTER)
            no_overflow()
            fx.evaluate(driver, 'async () => { await document.fonts.ready; await new Promise(requestAnimationFrame); }')
            (output / f'overview-firefox-{args.edition}-customize-420.png').write_bytes(driver.get_screenshot_as_png())
            wait_css('#wg-customize-close').send_keys(Keys.ESCAPE)
            visual.viewport(driver, 1440, 900)
            print('PASS Overview URL validation and local QR, Focus synchronization, notes and narrow Customize')

            for route in ('overview', 'media', 'lyrics', 'link', 'color', 'quicknotes', 'password',
                          'cookies', 'utils', 'rss', 'settings'):
                select(route)
                ready(route)
                no_overflow()
            print('PASS all eleven routes by keyboard, unique current route and meaningful content')

            visual.viewport(driver, 600, 800)
            fx.wait(driver, lambda current: current.find_element('id', 'wg-sidebar').get_attribute('data-collapsed') == 'true')
            no_overflow()
            wait_css('#wg-tool-search').send_keys(Keys.ENTER)
            field = wait_css('#wg-command-input')
            field.send_keys('timer')
            wait_css('[role="option"][aria-selected="true"]')
            assert wait_css('[role="option"][aria-selected="true"]').text.startswith('Focus Timer')
            field.send_keys(Keys.ENTER)
            assert driver.switch_to.active_element.get_attribute('id') == 'focus-heading'
            wait_css('#wg-tool-search').send_keys(Keys.ENTER)
            wait_css('#wg-command-input').send_keys('no matching tools', Keys.ESCAPE)
            assert driver.switch_to.active_element.get_attribute('id') == 'wg-tool-search'
            no_overflow()
            print('PASS narrow rail, local search, subtool focus and Escape restoration')

            visual.viewport(driver, 1440, 900)
            handles = set(driver.window_handles)
            fx.evaluate(driver, '() => chrome.runtime.openOptionsPage()')
            options = fx.wait(driver, lambda browser: next(iter(set(browser.window_handles) - handles), False))
            driver.switch_to.window(options)
            fx.wait(driver, lambda browser: browser.current_url == full + '&module=settings')
            visual.settings_capture(fx, driver, output / ('30-firefox-esr-settings.png' if args.edition == 'esr'
                                                          else '28-firefox-settings.png'))
            fx.run_extension_errors(driver)
            assert visual.metrics(fx, driver)['external'] == 0
            print('PASS native Options and settled Settings, no page network requests or extension errors')

            fx.load(driver, fx.ROOT + 'popup.html')
            wait_css('#wg-workspace[data-ready="true"]')
            assert not wait_css('#wg-tool-search').is_displayed()
            handles = set(driver.window_handles)
            wait_css('#wg-open-dashboard').send_keys(Keys.ENTER)
            opened = fx.wait(driver, lambda browser: next(iter(set(browser.window_handles) - handles), False))
            driver.switch_to.window(opened)
            fx.wait(driver, lambda browser: browser.current_url == full + '&module=settings')
            ready('settings')
            print('PASS compact extension document and keyboard dashboard opening')
            with driver.context('chrome'):
                assert driver.execute_script('''
                    const {ExtensionParent} = ChromeUtils.importESModule('resource://gre/modules/ExtensionParent.sys.mjs');
                    const action = ExtensionParent.apiManager.global.browserActionFor(
                      ExtensionParent.GlobalManager.getExtension(arguments[0]));
                    if (!action) return false;
                    action.triggerAction(window);
                    return true;
                ''', fx.ADDON)
            native = fx.wait(driver, lambda current: fx.evaluate(current, '''() => {
              const view = chrome.extension.getViews({type: 'popup'})[0];
              if (!view?.document.querySelector('#wg-workspace[data-ready]')) return null;
              const bodyWidth = view.document.body.getBoundingClientRect().width;
              if (view.innerWidth > 390 || bodyWidth > 390) return null;
              return {width: view.innerWidth, full: view.document.documentElement.classList.contains('wg-fullview'),
                      button: view.document.getElementById('wg-open-dashboard').getAttribute('aria-label')};
            }'''))
            assert 376 <= native.pop('width') <= 380, native
            assert native == {'full': False, 'button': 'Open dashboard'}, native
            handles = set(driver.window_handles)
            fx.evaluate(driver, '''() => chrome.extension.getViews({type: 'popup'})[0].document
              .getElementById('wg-open-dashboard').click()''')
            native_tab = fx.wait(driver, lambda browser: next(iter(set(browser.window_handles) - handles), False))
            driver.switch_to.window(native_tab)
            fx.wait(driver, lambda browser: browser.current_url == full + '&module=settings')
            wait_css('#wg-workspace[data-ready="true"]')
            ready('settings')
            print('PASS real Firefox toolbar popup and dashboard opening from its own document')
        finally:
            driver.quit()


if __name__ == '__main__':
    main()
