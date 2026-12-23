#!/usr/bin/env python3
"""Run packaged WebExtension cases in Firefox Release or ESR via geckodriver."""
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import time
import traceback
from urllib.parse import urlsplit
from uuid import uuid4

try:
    from selenium import webdriver
    from selenium.webdriver.common.by import By
    from selenium.webdriver.firefox.service import Service
    from selenium.webdriver.support.ui import WebDriverWait
except ModuleNotFoundError as error:
    sys.exit(f'Firefox Python dependency missing: {error.name}. Install tests/browser/requirements.txt in a virtual environment.')


HERE = Path(__file__).resolve().parent
CASE_SOURCE = (HERE / 'smoke-cases.js').read_text()
FOCUS_SOURCE = (HERE / 'focus-lifecycle.js').read_text()
CASES = json.loads((HERE / 'smoke-cases.json').read_text())
PACKAGE, SCRATCH, TIER, EDITION = sys.argv[1:]
SCRATCH = Path(SCRATCH)
ORIGIN = os.environ['WG_FIXTURE_ORIGIN']
PROXY = urlsplit(os.environ['WG_FIXTURE_PROXY'])
ADDON = 'WebBomb@macallan.dev'
EXTENSION = str(uuid4())
ROOT = f'moz-extension://{EXTENSION}/'


def required(program, setting):
    binary = shutil.which(os.environ.get(setting, program))
    if not binary:
        raise RuntimeError(f'{program} is missing. Install it or set {setting}.')
    return binary


def start(downloads, *, legacy=False, headed=False):
    executable = required('firefox-esr' if EDITION == 'esr' else 'firefox',
                          'WG_FIREFOX_ESR_BINARY' if EDITION == 'esr' else 'WG_FIREFOX_BINARY')
    version = subprocess.check_output([executable, '--version'], text=True).strip()
    if ('esr' in version.lower()) != (EDITION == 'esr'):
        raise RuntimeError(f'{EDITION} requires a matching Firefox binary, found {version}')
    options = webdriver.FirefoxOptions()
    options.binary_location = executable
    options.page_load_strategy = 'eager'
    if not headed:
        options.add_argument('-headless')
    for key, value in {
        'extensions.webextensions.uuids': json.dumps({ADDON: EXTENSION}),
        'network.proxy.type': 1, 'network.proxy.http': PROXY.hostname, 'network.proxy.http_port': PROXY.port,
        'network.proxy.ssl': PROXY.hostname, 'network.proxy.ssl_port': PROXY.port,
        'network.proxy.no_proxies_on': 'localhost,127.0.0.1', 'network.trr.mode': 5,
        'network.disable-localhost-when-offline': True, 'media.autoplay.default': 0,
        'browser.download.folderList': 2, 'browser.download.dir': str(downloads),
        'browser.helperApps.neverAsk.saveToDisk': 'image/png',
    }.items():
        options.set_preference(key, value)
    if legacy:
        options.set_preference('extensions.dataCollectionPermissions.enabled', False)
    gecko = required('geckodriver', 'WG_GECKODRIVER')
    gecko_help = subprocess.check_output([gecko, '--help'], text=True, timeout=5)
    service_flags = ['--allow-system-access'] if '--allow-system-access' in gecko_help else []
    service_env = os.environ.copy()
    if not service_flags:
        # Current Firefox accepts the environment flag, including when driven
        # by an older geckodriver without the corresponding service flag.
        service_env['MOZ_REMOTE_ALLOW_SYSTEM_ACCESS'] = '1'
        options.add_argument('-remote-allow-system-access')
    driver = webdriver.Firefox(
        service=Service(gecko, service_args=service_flags, env=service_env), options=options
    )
    try:
        driver.set_window_size(1100, 950)
        driver.set_script_timeout(10)
        driver.set_page_load_timeout(12)
        if driver.install_addon(PACKAGE, temporary=True) != ADDON:
            raise RuntimeError('Wrong Firefox add-on identity')
        print(f'{version}, temporary XPI installation', flush=True)
        return driver
    except BaseException:
        driver.quit()
        raise


def wait(driver, check):
    return WebDriverWait(driver, 8, poll_frequency=0.08).until(check)


def evaluate(driver, script, *args):
    result = driver.execute_async_script(
        '''const inputs = Array.from(arguments); const done = inputs.pop();
        Promise.resolve().then(() => ('''+script+''')(...inputs)).then(
          value => done({value}), error => done({error: String(error.message || error)}));''', *args)
    if 'error' in result:
        raise AssertionError(result['error'])
    return result.get('value')


def load(driver, url, *, settled_url=None):
    with driver.context('chrome'):
        driver.execute_script(
            'gBrowser.selectedBrowser.loadURI(Services.io.newURI(arguments[0]), '
            '{triggeringPrincipal:Services.scriptSecurityManager.getSystemPrincipal()})', url)
    wait(driver, lambda d: d.current_url == (settled_url or url))


def offline(driver, enabled):
    with driver.context('chrome'):
        driver.execute_script('Services.io.manageOfflineStatus=false; Services.io.offline=arguments[0]', enabled)


def prompt(driver, action):
    with driver.context('chrome'):
        wait(driver, lambda d: d.execute_script('''
            const node = PopupNotifications.panel.firstElementChild;
            if (node?.id !== 'addon-webext-permissions-notification' ||
                PopupNotifications.panel.state !== 'open') return false;
            (arguments[0] === 'allow' ? node.button : node.secondaryButton).click();
            return true;
        ''', action))


def click(driver, selector):
    def ready(d):
        elements = d.find_elements(By.CSS_SELECTOR, selector)
        return next((element for element in elements if element.is_displayed() and element.is_enabled()), False)
    wait(driver, ready).click()


def run_smoke(driver, downloads, name):
    if name == 'notes-restored':
        driver.refresh()
    if name == 'options':
        handles = set(driver.window_handles)
        evaluate(driver, '() => chrome.runtime.openOptionsPage()')
        handle = wait(driver, lambda d: next(iter(set(d.window_handles) - handles), False))
        driver.switch_to.window(handle)
        # The browser opens options.html, which asynchronously redirects to the dashboard.
        wait(driver, lambda d: 'module=settings' in d.current_url)
    if name == 'link-offline':
        offline(driver, True)
    try:
        assert evaluate(driver, CASE_SOURCE, {'name': name, 'origin': ORIGIN})
        if name == 'link-offline':
            click(driver, '#download-qr-btn')
            image = wait(driver, lambda _: next((file for file in downloads.glob('qrcode*.png')
                                                 if file.stat().st_size > 24), False))
            data = image.read_bytes()
            assert data.startswith(b'\x89PNG\r\n\x1a\n') and min(struct.unpack('>II', data[16:24])) >= 100
            if os.environ.get('WG_QR_DECODE') == '1':
                decoded = subprocess.check_output(['zbarimg', '--quiet', '--raw', str(image)], text=True, timeout=5)
                assert decoded.strip() == ORIGIN + '/page?q=synthetic#qr'
                print('  Independent QR payload decode verified', flush=True)
    finally:
        if name == 'link-offline':
            offline(driver, False)


def run_extension_errors(driver):
    with driver.context('chrome'):
        errors = driver.execute_script('''
            return Services.console.getMessageArray().filter(message =>
                message instanceof Ci.nsIScriptError && !(message.flags & (Ci.nsIScriptError.warningFlag | Ci.nsIScriptError.infoFlag)) &&
                message.sourceName?.startsWith(arguments[0])).map(message =>
                    [message.sourceName, message.lineNumber, message.errorMessage]);
        ''', ROOT)
    assert not errors, f'Extension-origin script errors: {errors}'


def focus(driver, step, value=None):
    return evaluate(driver, FOCUS_SOURCE, step, value)


def focus_blocked_navigation(driver, url):
    # Firefox may leave WebDriver waiting when DNR cancels a top-level request.
    with driver.context('chrome'):
        result = driver.execute_async_script('''
            const [url, done] = arguments;
            const browser = gBrowser.selectedBrowser;
            const progress = browser.webProgress;
            const listener = {
                QueryInterface: ChromeUtils.generateQI(['nsIWebProgressListener', 'nsISupportsWeakReference']),
                onStateChange(_progress, request, flags, status) {
                    if (flags & Ci.nsIWebProgressListener.STATE_STOP && request?.name === url) finish(status);
                }
            };
            function finish(status) {
                clearTimeout(timeout);
                progress.removeProgressListener(listener);
                done({status, uri: browser.browsingContext.currentWindowGlobal?.documentURI.spec});
            }
            const timeout = setTimeout(() => finish(null), 1800);
            progress.addProgressListener(listener, Ci.nsIWebProgress.NOTIFY_STATE_REQUEST);
            browser.loadURI(Services.io.newURI(url), {
                triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal()
            });
        ''', url)
    assert result['status'] != 0 and result['uri'] != url, 'Firefox loaded the Focus-blocked fixture'


def run_focus_expiry(driver):
    observer = driver.current_window_handle
    focus(driver, 'start')
    focus(driver, 'sentinel')
    target_origin = ORIGIN.replace('127.0.0.1', 'localhost')
    driver.switch_to.new_window('tab')
    target = driver.current_window_handle
    try:
        focus_blocked_navigation(driver, target_origin + '/focus-blocked')
        driver.switch_to.window(observer)
        deadline = focus(driver, 'shorten', 5000)
        for handle in driver.window_handles:
            if handle != target:
                driver.switch_to.window(handle)
                if driver.current_url.startswith(ROOT + 'popup.html'):
                    driver.close()
        driver.switch_to.window(target)
        time.sleep(max(0, deadline / 1000 - time.time() + 1))
        driver.switch_to.new_window('tab')
        load(driver, ROOT + 'popup.html?view=full&module=settings')

        def finished(d):
            data = focus(d, 'observe')
            if data['state']['phase'] == 'break' and not data['focusRule'] and data.get('alarm'):
                return data
            return False

        data = WebDriverWait(driver, 40, poll_frequency=0.2).until(finished)
        assert data['state']['deadline'] == deadline + 120_000, 'Break lost its anchored deadline'
        assert data['alarm']['scheduledTime'] == data['state']['deadline'], 'Break alarm not scheduled'
        assert data['unrelatedRule'] and not data['permission'] and data['sites'] == ['localhost']
        observer = driver.current_window_handle
        driver.switch_to.window(target)
        load(driver, target_origin + '/focus-released')
        wait(driver, lambda d: d.title == 'WebGrenade fixture'
             and d.find_elements(By.CSS_SELECTOR, 'input[name=email]'))
        driver.switch_to.window(observer)
        # Marionette can select a script context while its tab is still backgrounded.
        evaluate(driver, 'async () => chrome.tabs.update((await chrome.tabs.getCurrent()).id, {active: true})')
        wait(driver, lambda d: d.execute_script('return !document.hidden'))
        assert evaluate(driver, CASE_SOURCE, {'name': 'focus-reopen-break', 'origin': ORIGIN})
    finally:
        if target in driver.window_handles:
            driver.switch_to.window(target)
            driver.close()
        if observer in driver.window_handles:
            driver.switch_to.window(observer)
        else:
            driver.switch_to.new_window('tab')
            load(driver, ROOT + 'popup.html?view=full&module=settings')
        assert focus(driver, 'reset'), 'Could not clean up test timer'


def main():
    downloads = SCRATCH / 'firefox-downloads'
    downloads.mkdir()
    counts = {'pass': 0, 'fail': 0, 'skip': 0}

    def scenario(name, run):
        try:
            run()
        except Exception as error:
            counts['fail'] += 1
            detail = str(error).split('Stacktrace:')[0].replace(str(SCRATCH), '[temporary browser workspace]')
            locations = [f'{Path(frame.filename).name}:{frame.lineno}' for frame in traceback.extract_tb(error.__traceback__)
                         if Path(frame.filename).parent == HERE]
            print(f'FAIL {name}: {detail.strip() or type(error).__name__} ({", ".join(locations)})', flush=True)
        else:
            counts['pass'] += 1
            print(f'PASS {name}', flush=True)

    try:
        driver = start(downloads)
        try:
            load(driver, ROOT + 'popup.html')
            for case in CASES:
                scenario(case, lambda: run_smoke(driver, downloads, case))
            if TIER == 'full':
                from firefox_extended import scenarios
                for name, test in scenarios(driver):
                    scenario(name, test)
                scenario('focus-real-alarm-with-popup-closed', lambda: run_focus_expiry(driver))
                counts['skip'] += 1
                print('SKIP signed persistent Firefox restart requires a signed test package', flush=True)
            scenario('extension-errors', lambda: run_extension_errors(driver))
        finally:
            driver.quit()
        if TIER == 'full':
            def legacy_consent():
                from firefox_extended import legacy_settings

                legacy = start(downloads, legacy=True)
                try:
                    load(legacy, ROOT + 'popup.html?view=full&module=settings')
                    legacy_settings(legacy)
                finally:
                    legacy.quit()
            scenario('legacy-consent-on-current-engine', legacy_consent)
    except Exception as error:
        counts['fail'] += 1
        message = str(error).split('Stacktrace:')[0].replace(str(SCRATCH), '[temporary browser workspace]')
        print(f'FAIL browser setup or cleanup: {message.strip() or type(error).__name__}', flush=True)
    print(f'SUMMARY Firefox {EDITION} ' + ' '.join(f'{key}={count}' for key, count in counts.items()), flush=True)
    return int(counts['fail'] > 0)


if __name__ == '__main__':
    # The extended suite imports the helpers without re-running this entry point.
    sys.modules['firefox'] = sys.modules[__name__]
    sys.exit(main())
