"""Native Firefox permission and page-tool cases for temporary development installs."""
from urllib.request import ProxyHandler, build_opener

from selenium.webdriver.common.action_chains import ActionChains
from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import Select

from firefox import ADDON, ORIGIN, click, evaluate, focus, prompt, wait

PAGE = ORIGIN + '/page'
HOST = 'http://127.0.0.1/*'
HISTORY = 'button[aria-label="Enable History Cleaner"]'


def send(driver, action, **details):
    return evaluate(driver, 'request => chrome.runtime.sendMessage(request)', {'action': action, **details})


def active(driver, tab):
    driver.switch_to.window(tab)
    driver.get(PAGE)


def route(driver, name):
    if not evaluate(driver, "() => document.documentElement.classList.contains('wg-fullview')"):
        active_panel = evaluate(driver, "() => document.querySelector('.module-content.active').dataset.module")
        if active_panel == name:
            return
        if active_panel != 'compact-home':
            click(driver, '#wg-compact-back')
        click(driver, '[data-popup-route="compact-tools"]')
    click(driver, f'.sidebar-btn[data-module="{name}"]')


def grant(driver, selector, action='allow'):
    click(driver, selector)
    prompt(driver, action)


def has(driver, **grant):
    return evaluate(driver, 'grant => WGAccess.api.permissions.contains(grant)', grant)


def field(driver, selector, value):
    driver.execute_script('const el=document.querySelector(arguments[0]); el.value=arguments[1];'
                          'el.dispatchEvent(new Event("input",{bubbles:true}));', selector, value)


def scenarios(driver):
    settings = driver.current_window_handle
    handles = set(driver.window_handles)
    tab_id = evaluate(driver, 'url => chrome.tabs.create({url,active:true}).then(tab=>tab.id)', PAGE)
    target = wait(driver, lambda d: next(iter(set(d.window_handles) - handles), False))
    active(driver, target)
    wait(driver, lambda d: d.execute_script('return document.querySelector("video")?.readyState >= 1'))
    driver.switch_to.window(settings)

    def history():
        route(driver, 'settings')
        grant(driver, HISTORY, 'deny')
        wait(driver, lambda d: d.execute_script('return document.querySelector("#permission-status").textContent.includes("could not")'))
        assert not has(driver, permissions=['history'])
        grant(driver, HISTORY)
        wait(driver, lambda d: has(d, permissions=['history']))
        assert send(driver, 'nukeHistory', query='wg-no-matching-fixture')['success']
        with driver.context('chrome'):
            changed = driver.execute_async_script('''
                const done=arguments[arguments.length-1];
                const {ExtensionPermissions}=ChromeUtils.importESModule('resource://gre/modules/ExtensionPermissions.sys.mjs');
                const policy=WebExtensionPolicy.getByID(arguments[0]);
                ExtensionPermissions.remove(policy.id, {permissions:['history'], origins:[]}, policy.extension)
                  .then(()=>done(true),()=>done(false));
            ''', ADDON)
        assert changed
        wait(driver, lambda d: d.find_elements(By.CSS_SELECTOR, HISTORY))
        assert send(driver, 'nukeHistory', query='wg-no-matching-fixture')['code'] == 'ACCESS_REQUIRED'

    def toolbar():
        assert not evaluate(driver, 'id => WGAccess.inject(id)', tab_id)
        active(driver, target)
        with driver.context('chrome'):
            assert driver.execute_script('''
                const {ExtensionParent}=ChromeUtils.importESModule('resource://gre/modules/ExtensionParent.sys.mjs');
                const action=ExtensionParent.apiManager.global.browserActionFor(ExtensionParent.GlobalManager.getExtension(arguments[0]));
                if (!action) return false;
                action.triggerAction(window);
                return true;
            ''', ADDON)
        driver.switch_to.window(settings)
        wait(driver, lambda d: evaluate(d, 'id => chrome.tabs.get(id).then(t => Boolean(t.url))', tab_id))
        assert evaluate(driver, 'id => WGAccess.inject(id)', tab_id)
        assert evaluate(driver, '() => chrome.permissions.getAll().then(g => g.origins)') == []
        # Begin the browser capture after switching to the selected fixture tab.
        driver.execute_script('''
            const id=arguments[0];
            window.colorResult=null;
            chrome.tabs.update(id, {active:true}).then(()=>chrome.runtime.sendMessage({action:'captureTab',tabId:id}))
                .then(result=>window.colorResult=result,()=>window.colorResult={success:false});
        ''', tab_id)
        driver.switch_to.window(target)
        click(driver, '#wg-eyedropper')
        driver.switch_to.window(settings)
        result = wait(driver, lambda d: d.execute_script('return window.colorResult'))
        assert result['success'] and result['color'] == '#226688'
        driver.switch_to.window(target)
        driver.get(PAGE.replace('127.0.0.1', 'localhost'))
        driver.switch_to.window(settings)
        assert not evaluate(driver, 'id => WGAccess.inject(id)', tab_id)

    def feeds():
        route(driver, 'rss')
        field(driver, '#rss-feed-url', ORIGIN + '/rss')
        grant(driver, '#add-feed-btn')
        wait(driver, lambda d: has(d, origins=[HOST]))
        wait(driver, lambda d: 'Synthetic RSS item' in d.find_element(By.ID, 'rss-feed-list').text)
        field(driver, '#rss-feed-url', ORIGIN + '/atom')
        click(driver, '#add-feed-btn')
        wait(driver, lambda d: 'Synthetic Atom item' in d.find_element(By.ID, 'rss-feed-list').text)
        assert not evaluate(driver, '() => chrome.scripting.getRegisteredContentScripts().then(r=>r.length)')
        assert send(driver, 'getCookies', url=PAGE)['code'] == 'ACCESS_REQUIRED'

    def context_menu():
        active(driver, target)
        ActionChains(driver).context_click(driver.find_element(By.CSS_SELECTOR, 'input[name=email]')).perform()
        with driver.context('chrome'):
            wait(driver, lambda d: d.execute_script('''
                const menu = document.querySelector('#contentAreaContextMenu');
                const item = [...menu.querySelectorAll('menuitem')].find(row => row.label.includes('Fill with fake data'));
                if (!item) return false;
                item.doCommand();
                menu.hidePopup();
                return true;
            '''))
        wait(driver, lambda d: d.execute_script('return document.querySelector("input[name=email]").value.includes("@")'))
        driver.switch_to.window(settings)

    def cookies_and_media():
        active(driver, target)
        driver.switch_to.window(settings)
        # Bind the dashboard to the selected fixture using the application's normal tab lookup.
        # This also avoids a WebDriver tab switch changing which tab is active during initial render.
        try:
            fixture_url = evaluate(driver, '''async id => {
                await chrome.tabs.update(id,{active:true});
                await loadCurrentTab();
                return document.querySelector('#current-url').value;
            }''', tab_id)
            assert fixture_url == PAGE, 'Dashboard did not select the fixture'
        finally:
            driver.switch_to.window(settings)
        route(driver, 'cookies')
        click(driver, '#cookie-access-btn')
        if not has(driver, permissions=['cookies']):
            prompt(driver, 'allow')
        wait(driver, lambda d: 'wg_fixture' in d.find_element(By.ID, 'cookie-list').text)
        assert send(driver, 'setCookie', cookie={'url': PAGE, 'name': 'wg_test', 'value': 'synthetic'})['success']
        assert send(driver, 'deleteCookie', url=PAGE, name='wg_test')['success']
        assert evaluate(driver, '() => chrome.permissions.remove({permissions:["cookies"]})')
        wait(driver, lambda d: 'wg_fixture' not in d.find_element(By.ID, 'cookie-list').text)
        assert has(driver, origins=[HOST])
        route(driver, 'media')
        wait(driver, lambda d: d.find_elements(By.CSS_SELECTOR, '#native-video-list a'))
        click(driver, 'label[title="Enable / Disable Volume Booster"]')
        wait(driver, lambda d: evaluate(d, '() => chrome.storage.local.get("volumeBoosterEnabled").then(v=>v.volumeBoosterEnabled)'))
        # Synthetic persisted opt-in. The host was authorized through Firefox's real RSS prompt.
        evaluate(driver, 'host => chrome.storage.local.set({[WGAccess.pagePreference]:[host],darkModeEnabled:true})', HOST)
        wait(driver, lambda d: evaluate(d, '() => chrome.scripting.getRegisteredContentScripts().then(r=>r.length === 1)'))
        active(driver, target)
        wait(driver, lambda d: d.find_elements(By.ID, 'wg-dark-mode'))
        driver.switch_to.window(settings)
        assert evaluate(driver, '() => chrome.permissions.remove({origins:["http://127.0.0.1/*"]})')
        wait(driver, lambda d: evaluate(d, '() => chrome.scripting.getRegisteredContentScripts().then(r=>r.length === 0)'))
        assert send(driver, 'fetchRSS', url=ORIGIN + '/rss')['code'] == 'ACCESS_REQUIRED'
        assert evaluate(driver, '() => chrome.storage.local.get("rssFeeds").then(d=>d.rssFeeds.length)') == 2
        driver.switch_to.window(target)
        wait(driver, lambda d: not d.find_elements(By.ID, 'wg-dark-mode'))
        driver.switch_to.window(settings)

    def user_agent():
        route(driver, 'settings')
        Select(driver.find_element(By.ID, 'ua-switcher')).select_by_value('firefox-mac')
        grant(driver, '#apply-user-agent-btn')
        rules = '() => chrome.declarativeNetRequest.getDynamicRules().then(r=>r.some(x=>x.id===2001))'
        wait(driver, lambda d: evaluate(d, rules))
        active(driver, target)
        with build_opener(ProxyHandler({})).open(ORIGIN + '/observe', timeout=5) as response:
            assert response.read() == b'yes', 'Fixture did not receive the selected User-Agent'
        driver.switch_to.window(settings)
        assert evaluate(driver, '() => chrome.permissions.remove({origins:["https://*/*"]})')
        wait(driver, lambda d: not evaluate(d, rules))
        assert evaluate(driver, '() => chrome.storage.local.get("selectedUA").then(d=>d.selectedUA)') == 'firefox-mac'

    def background():
        try:
            running = focus(driver, 'start')
            focus(driver, 'remove-effects')
            with driver.context('chrome'):
                result = driver.execute_async_script('''
                    const done=arguments[arguments.length-1];
                    const {ExtensionParent}=ChromeUtils.importESModule('resource://gre/modules/ExtensionParent.sys.mjs');
                    const ext=ExtensionParent.GlobalManager.getExtension(arguments[0]);
                    ext.terminateBackground({disableResetIdleForTest:true,ignoreDevToolsAttached:true})
                      .then(()=>done(ext.backgroundState),()=>done(false));
                ''', ADDON)
            assert result == 'stopped'
            restored = send(driver, 'focusTimerCommand', command='getState')
            assert restored['success'] and restored['state'] == running
            observed = focus(driver, 'observe')
            assert observed['focusRule'] and observed['alarm']['scheduledTime'] == running['deadline']
            assert not has(driver, permissions=['history', 'cookies'])
        finally:
            assert focus(driver, 'reset')

    yield 'native-history-deny-grant-and-external-revoke', history
    yield 'native-toolbar-color', toolbar
    yield 'native-context-menu-fixture', context_menu
    yield 'native-rss-and-atom', feeds
    yield 'cookies-media-volume-site-reconciliation', cookies_and_media
    yield 'native-UA-and-partial-revocation', user_agent
    yield 'real-background-recreation', background


def legacy_settings(driver):
    wait(driver, lambda d: d.find_element(By.ID, 'permission-legacy').is_displayed())
    assert evaluate(driver, '() => WGAccess.dataMode()') == 'legacy'
    assert send(driver, 'fetchRSS', url=ORIGIN + '/rss')['code'] == 'ACCESS_REQUIRED'
    click(driver, '#permission-legacy-allow')
    wait(driver, lambda d: 'enabled' in d.find_element(By.ID, 'permission-legacy-status').text)
    route(driver, 'rss')
    field(driver, '#rss-feed-url', ORIGIN + '/rss')
    grant(driver, '#add-feed-btn')
    wait(driver, lambda d: 'Synthetic RSS item' in d.find_element(By.ID, 'rss-feed-list').text)
    route(driver, 'settings')
    click(driver, '#permission-legacy-deny')
    wait(driver, lambda d: 'off' in d.find_element(By.ID, 'permission-legacy-status').text)
    assert has(driver, origins=[HOST])
    assert send(driver, 'fetchRSS', url=ORIGIN + '/rss')['code'] == 'ACCESS_REQUIRED'
