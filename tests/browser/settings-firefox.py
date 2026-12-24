#!/usr/bin/env python3
"""Exercise Settings entry points with independent disposable Firefox profiles."""
import argparse
from importlib import import_module
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile

from selenium.common.exceptions import WebDriverException

from selenium.webdriver.common.keys import Keys


def scenarios(fx, visual, driver, output, edition, index, size):
    full = fx.ROOT + 'popup.html?view=full'
    explicit = full + '&module=settings'

    def capture(name):
        visual.settings_capture(fx, driver, output / f'{edition}-{index}-{name}.png')
        data = visual.metrics(fx, driver)
        assert (data['width'], data['height']) == size, data
        assert data['scrollWidth'] == data['clientWidth'] and data['external'] == 0, data
        assert {'WG Inter', 'WG Space Grotesk'} <= set(data['loaded']), data

    def select(module):
        button = fx.wait(driver, lambda current: current.find_element(
            'css selector', f'#wg-workspace[data-ready="true"] .sidebar-btn[data-module="{module}"]'))
        button.send_keys(Keys.ENTER)
        fx.wait(driver, lambda _: button.get_attribute('aria-current') == 'page')

    def full_link():
        fx.load(driver, explicit)

    def sidebar(source):
        if source != 'media':
            select(source)
        select('settings')

    def options():
        handles = set(driver.window_handles)
        fx.evaluate(driver, '() => chrome.runtime.openOptionsPage()')
        handle = fx.wait(driver, lambda d: next(iter(set(d.window_handles) - handles), False))
        driver.switch_to.window(handle)
        fx.wait(driver, lambda d: d.current_url == explicit)

    def reopen():
        prior = driver.current_window_handle
        fx.wait(driver, lambda d: fx.evaluate(d, """async () =>
          (await chrome.storage.local.get('lastActiveModule')).lastActiveModule === 'settings'"""))
        driver.switch_to.new_window('tab')
        later = driver.current_window_handle
        driver.switch_to.window(prior)
        driver.close()
        driver.switch_to.window(later)
        fx.load(driver, full, settled_url=explicit)

    def recreate_background():
        with driver.context('chrome'):
            result = driver.execute_async_script('''
                const [id, done] = arguments;
                const {ExtensionParent} = ChromeUtils.importESModule('resource://gre/modules/ExtensionParent.sys.mjs');
                const extension = ExtensionParent.GlobalManager.getExtension(id);
                extension.terminateBackground({disableResetIdleForTest: true, ignoreDevToolsAttached: true})
                  .then(() => done(extension.backgroundState), error => done(String(error)));
            ''', fx.ADDON)
        assert result == 'stopped', result
        prior = driver.current_window_handle
        driver.switch_to.new_window('tab')
        later = driver.current_window_handle
        driver.switch_to.window(prior)
        driver.close()
        driver.switch_to.window(later)
        fx.load(driver, explicit)

    def provider():
        fx.click(driver, '#toggle-advanced-btn')
        fx.click(driver, '#save-settings-btn')
        fx.wait(driver, lambda d: 'Enter a RapidAPI key' in d.find_element('id', 'settings-status').text)
        for name, value in (('api-key-input', 'fixture-key-not-sent'), ('endpoint-path', '/v2/video/details'),
                            ('api-host-input', 'youtube-media-downloader.p.rapidapi.com')):
            driver.find_element('id', name).send_keys(value)
        fx.click(driver, '#save-settings-btn')
        fx.wait(driver, lambda d: 'configuration saved' in d.find_element('id', 'settings-status').text)
        driver.refresh()
        key = fx.wait(driver, lambda d: d.find_element('css selector', '#wg-workspace[data-ready="true"] #api-key-input'))
        assert key.get_attribute('type') == 'password'
        fx.wait(driver, lambda _: key.get_attribute('value') == 'fixture-key-not-sent')

    paths = (
        (('fresh-settings', full_link), ('reopened-restored', reopen), ('native-options', options),
         ('provider-validation-and-reload', provider)),
        (('media-to-settings', lambda: sidebar('media')), ('utilities-to-settings', lambda: sidebar('utils')),
         ('reopened-restored', reopen)),
        (('fresh-settings', full_link), ('native-options', options), ('background-recreated', recreate_background)),
        (('media-to-settings', lambda: sidebar('media')), ('utilities-to-settings', lambda: sidebar('utils')),
         ('native-options', options)),
    )
    if index in (2, 4):
        fx.load(driver, full, settled_url=full + '&module=overview')
        select('media')
        fx.wait(driver, lambda d: fx.evaluate(d, """async () =>
          (await chrome.storage.local.get('lastActiveModule')).lastActiveModule === 'media'"""))
        fx.wait(driver, lambda d: d.find_element('css selector', '[aria-current=page]').get_attribute('data-module') == 'media')
    for name, action in paths[index - 1]:
        try:
            action()
            capture(name)
            fx.run_extension_errors(driver)
        except Exception as error:
            try:
                driver.save_screenshot(str(output / f'{edition}-{index}-{name}-FAILED.png'))
            except WebDriverException:
                print('Failed browser context did not provide a screenshot', flush=True)
            print(f'FAIL {edition} profile {index} {name}: {type(error).__name__} {str(error).split("Stacktrace:")[0]}', flush=True)
            yield False
        else:
            print(f'PASS {edition} profile {index} {name} {size[0]}x{size[1]}', flush=True)
            yield True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('package', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--edition', choices=('esr', 'release'), default='esr')
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    os.environ.update(WG_FIXTURE_ORIGIN='http://127.0.0.1:9', WG_FIXTURE_PROXY='http://127.0.0.1:9')
    counts = {'pass': 0, 'fail': 0, 'skip': 0}
    for index, size in enumerate(((1440, 900), (1440, 900), (1024, 768), (690, 760)), 1):
        with tempfile.TemporaryDirectory(prefix='wg-settings-') as scratch:
            xpi = Path(scratch) / 'temporary-addon.xpi'
            shutil.copyfile(args.package, xpi)
            sys.argv[1:] = [str(xpi), scratch, 'smoke', args.edition]
            # Refresh the synthetic Gecko extension URL for each independent profile.
            sys.modules.pop('firefox', None)
            fx = import_module('firefox')
            visual = import_module('design-firefox')
            driver = fx.start(scratch)
            try:
                visual.viewport(driver, *size)
                for result in scenarios(fx, visual, driver, args.output, args.edition, index, size):
                    counts['pass' if result else 'fail'] += 1
            finally:
                driver.quit()
    print(json.dumps(counts), flush=True)
    return int(bool(counts['fail']))


if __name__ == '__main__':
    sys.exit(main())
