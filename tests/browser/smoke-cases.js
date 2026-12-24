async ({ name, origin }) => {
  const select = selector => document.querySelector(selector);
  const check = (value, label) => {
    if (!value) throw new Error(label);
  };
  const wait = async (condition, label) => {
    const end = performance.now() + 4500;
    do {
      if (await condition()) return;
      await new Promise(resolve => setTimeout(resolve, 40));
    } while (performance.now() < end);
    throw new Error(label);
  };
  const click = selector => {
    const element = select(selector);
    check(element && !element.disabled, 'Control unavailable: ' + selector);
    element.click();
  };
  const route = async module => {
    click('.sidebar-btn[data-module="' + module + '"]');
    await wait(() => select('.module-content.active')?.dataset.module === module, 'Route did not activate: ' + module);
  };
  const value = (selector, text) => {
    const element = select(selector);
    element.value = text;
    element.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const send = (action, details = {}) => chrome.runtime.sendMessage({ action, ...details });
  const focus = (command, payload) => send('focusTimerCommand', { command, payload });

  await wait(() => window.WGAccess && select('#wg-workspace[data-ready="true"]'), 'Popup initialization timed out');
  const waitForSettings = () => wait(() => select('#permission-capabilities li') &&
    select('#permission-ua-state').textContent.trim() && !select('#ua-switcher').disabled,
  'Settings controls did not initialize');
  const cases = {
    async startup() {
      check(chrome.runtime.getManifest().version === '4.3.1', 'Unexpected installed version');
      check(!select('#permission-capabilities li'), 'Hidden Settings inventory initialized on startup');
      const grants = await WGAccess.api.permissions.getAll();
      check(grants.origins.length === 0, 'Unexpected startup host permissions');
      const required = ['activeTab', 'alarms', 'contextMenus', 'declarativeNetRequest', 'scripting', 'storage', 'webNavigation'];
      check(JSON.stringify(grants.permissions.sort()) === JSON.stringify(required), 'Unexpected startup API permissions');
      check((await chrome.scripting.getRegisteredContentScripts()).length === 0, 'Unexpected startup content script');
      check((await focus('getState')).success, 'Background did not answer');
    },
    async password() {
      await route('password');
      value('#password-length', '24');
      click('#generate-password-btn');
      await wait(() => select('#generated-password').value.length === 24, 'Generated password length differs');
    },
    async notes() {
      await route('quicknotes');
      await wait(() => !select('#quick-notes-save-btn').disabled, 'Notes editor did not initialize');
      value('#quick-notes-textarea', 'Synthetic browser note');
      click('#quick-notes-save-btn');
      await wait(async () => (await chrome.storage.local.get('quickNotes')).quickNotes === 'Synthetic browser note',
        'Quick Notes did not persist');
    },
    async 'notes-restored'() {
      await route('quicknotes');
      await wait(() => select('#quick-notes-textarea').value === 'Synthetic browser note', 'Note missing on popup recreation');
    },
    async 'link-offline'() {
      check(!navigator.onLine, 'Browser is not offline');
      await route('link');
      const input = origin + '/page?q=synthetic#qr';
      value('#current-url', input);
      await wait(() => select('#qr-container canvas') && select('#download-qr-btn').style.display !== 'none',
        'Offline QR did not render');
      check(select('#current-url').value === input, 'Link input changed');
    },
    async 'permissions-denied'() {
      for (const [action, details] of [
        ['getCookies', { url: origin + '/page' }],
        ['fetchRSS', { url: origin + '/rss' }],
        ['nukeHistory', { query: 'synthetic-fixture' }],
      ]) {
        check((await send(action, details)).code === 'ACCESS_REQUIRED', 'Unexpected access for ' + action);
      }
    },
    async focus() {
      await route('utils');
      try {
        await wait(() => !select('#focus-save-sites-btn').disabled, 'Focus controls did not initialize');
        value('#focus-blocked-sites', 'localhost');
        click('#focus-save-sites-btn');
        await wait(() => !select('#focus-start-btn').disabled, 'Focus sites did not save');
        value('#focus-minutes', '1');
        value('#break-minutes', '1');
        click('#focus-start-btn');
        await wait(() => !select('#focus-pause-btn').disabled, 'Focus did not start');
        check((await chrome.alarms.getAll()).some(alarm => alarm.name.startsWith('wg-focus-transition:')), 'Focus alarm absent');
        check((await chrome.declarativeNetRequest.getSessionRules()).some(rule => rule.id === 3000), 'Focus rule absent');
        click('#focus-pause-btn');
        await wait(async () => (await chrome.storage.local.get('focusTimerState')).focusTimerState?.status === 'paused',
          'Focus pause did not settle');
        await route('media');
        await route('utils');
        await wait(() => select('#focus-pause-btn').textContent === 'Resume' && !select('#focus-pause-btn').disabled,
          'Focus did not show paused state on route return');
        click('#focus-pause-btn');
        await wait(() => select('#focus-pause-btn').textContent === 'Pause' && !select('#focus-pause-btn').disabled,
          'Focus did not resume');
        check(!(await chrome.permissions.getAll()).permissions.includes('notifications'), 'Unexpected notification permission');
      } finally {
        check((await focus('reset')).success, 'Focus reset failed');
        check(!(await chrome.alarms.getAll()).some(alarm => alarm.name.startsWith('wg-focus-')), 'Focus alarm after reset');
        check(!(await chrome.declarativeNetRequest.getSessionRules()).some(rule => rule.id === 3000), 'Focus rule after reset');
      }
    },
    async 'focus-reopen-break'() {
      await route('utils');
      await wait(() => select('#focus-timer-display').textContent.startsWith('Break '),
        'Reopened Focus display: ' + select('#focus-timer-display').textContent);
    },
    async routes() {
      for (const module of ['media', 'cookies', 'rss', 'settings']) await route(module);
      await waitForSettings();
      check(select('#ua-switcher').value === 'default', 'Default UA preference changed');
      // Only the Firefox build has a media provider.
      const preset = select('#provider-preset');
      check(location.protocol === 'moz-extension:' ? preset?.value : !preset, 'Media provider settings differ from this build');
    },
    async options() {
      check(location.search.includes('module=settings'), 'Options route did not redirect');
      await wait(() => select('.module-content.active')?.dataset.module === 'settings', 'Options did not initialize');
      await waitForSettings();
      check((await chrome.storage.local.get('quickNotes')).quickNotes === 'Synthetic browser note',
        'Options did not share popup storage');
    },
  };
  await cases[name]();
  return true;
}
