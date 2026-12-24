let permissionDataMode = 'unavailable';
let permissionSettingsRefresh;
let permissionAccessReady = false;

async function requestFeatureAccess(feature, value) {
  return permissionAccessReady && WGAccess.request(feature, value, permissionDataMode);
}

async function checkPermissionAccess() {
  try {
    const result = await WGAccess.api.runtime.sendMessage({ action: 'getAccessState' });
    permissionAccessReady = result?.success === true;
  } catch {
    permissionAccessReady = false;
  }
}

// Offered on the popup's home view until the user accepts it once.
async function initializeAllowAll(access) {
  const card = document.getElementById('wg-allow-all');
  const button = document.getElementById('wg-allow-all-btn');
  const { api, allowAllRequested, allowAllAccepted } = WGAccess;
  const refresh = async () => {
    const saved = await api.storage.local.get(allowAllAccepted);
    card.hidden = saved[allowAllAccepted] === true || await WGAccess.contains('everything');
  };
  button.addEventListener('click', async () => {
    button.disabled = true;
    // The request must start in the click itself, so this write is not awaited first.
    const noted = api.storage.local.set({ [allowAllRequested]: Date.now() });
    const allowed = await requestFeatureAccess('everything');
    await noted;
    // The background sees the new permissions and saves the acceptance.
    if (!allowed) await api.storage.local.remove(allowAllRequested);
    await refresh();
    button.disabled = false;
    showToast(allowed ? 'All permissions allowed. Review them in Settings.' : 'Permissions were not changed.',
      allowed ? 'success' : 'info');
  });
  const stop = WGAccess.onChange(() => refresh().catch(() => {}));
  window.addEventListener('pagehide', stop, { once: true });
  await access;
  await refresh();
}

async function initializePermissionSettings(access, initiallyVisible) {
  const panel = document.getElementById('permission-settings');
  const capabilityList = document.getElementById('permission-capabilities');
  const scopeList = document.getElementById('permission-origins');
  const status = document.getElementById('permission-status');
  const legacyPanel = document.getElementById('permission-legacy');
  const addSite = document.getElementById('permission-current-site');
  const allPages = document.getElementById('permission-all-pages');
  const stopPages = document.getElementById('permission-stop-pages');
  let revision = 0;
  let capabilitySignature;
  let scopeSignature;

  const capabilities = [
    ['cookies', 'Cookie Manager', 'Read or change cookies on sites you allow.'],
    ['history', 'History Cleaner', 'Find and delete matching browsing history locally.'],
    ['notifications', 'Focus notifications', 'Show a browser notification at a phase change. The timer still runs without this.']
  ];
  const dataLabels = [
    'Visited page or feed URLs',
    'Page content such as image URLs, titles and video IDs',
    'Lyrics search terms',
    // wg:only firefox
    'The RapidAPI key you enter'
    // wg:end
  ];

  function row(list, label, description, granted, act) {
    const item = document.createElement('li');
    const text = document.createElement('div');
    const name = document.createElement('bdi');
    name.className = 'wg-permission-name';
    name.textContent = label;
    const detail = document.createElement('span');
    detail.className = 'wg-permission-detail';
    detail.textContent = `${granted ? 'Granted' : 'Off'} · ${description}`;
    text.append(name, detail);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-secondary btn-sm';
    button.textContent = granted ? 'Revoke' : 'Enable';
    button.setAttribute('aria-label', `${button.textContent} ${label}`);
    button.addEventListener('click', () => execute(act, button, label));
    item.append(text, button);
    list.append(item);
  }

  async function execute(action, button, label) {
    const restoreFocus = document.activeElement === button;
    button.disabled = true;
    try {
      status.textContent = await action() ? `${label} updated.` :
        `${label} could not be changed. Check access in your browser’s extension settings.`;
      if (state.activeModule !== 'settings') return;
      await refresh();
      // Rows are regenerated from browser state. Return focus to their replacement.
      if (restoreFocus && !button.isConnected && state.activeModule === 'settings' &&
          document.activeElement === document.body) {
        const replacement = [...panel.querySelectorAll('button[aria-label]')]
          .find(control => ['Enable', 'Revoke'].some(verb => control.getAttribute('aria-label') === `${verb} ${label}`));
        (replacement ?? status).focus();
      }
    } catch {
      status.textContent = `Could not update ${label}.`;
    } finally {
      button.disabled = false;
    }
  }

  function updateDataMode(granted, legacyAllowed) {
    const mode = !WGAccess.firefox ? 'none' :
      !granted ? 'unavailable' : Array.isArray(granted.data_collection) ? 'native' : 'legacy';
    permissionDataMode = mode === 'legacy' && legacyAllowed ? 'legacy-allowed' : mode;
    return mode;
  }

  const getGrants = () => WGAccess.api.permissions?.getAll?.().catch(() => null);

  async function refreshDataMode() {
    if (!WGAccess.firefox) return;
    const current = ++revision;
    const granted = await getGrants();
    const stored = granted && !Array.isArray(granted.data_collection)
      ? await WGAccess.api.storage.local.get(WGAccess.legacyPreference) : {};
    if (current === revision) updateDataMode(granted, stored[WGAccess.legacyPreference] === true);
  }

  async function refresh() {
    const current = ++revision;
    const pageUrl = state.currentUrl;
    const selectedSite = WGAccess.sitePattern(pageUrl);
    const { api } = WGAccess;
    const [stored, granted] = await Promise.all([
      api.storage.local.get([WGAccess.pagePreference, WGAccess.legacyPreference, 'wgUAEnabled']),
      getGrants()
    ]);
    if (current !== revision) return;
    const legacyAllowed = stored[WGAccess.legacyPreference] === true;
    const mode = updateDataMode(granted, legacyAllowed);
    legacyPanel.hidden = mode !== 'legacy';
    document.getElementById('permission-legacy-status').textContent = legacyAllowed ?
      'External data sharing is enabled.' : 'External data sharing is off.';
    document.getElementById('permission-image-help').hidden = mode !== 'native';

    const names = granted?.permissions ?? [];
    const origins = granted?.origins ?? [];
    const consent = granted?.data_collection ?? [];
    const capabilitiesKey = JSON.stringify([pageUrl, mode, capabilities.map(([name]) => names.includes(name)),
      WGAccess.dataTypes.map(name => consent.includes(name))]);
    if (capabilitiesKey !== capabilitySignature) {
      capabilitySignature = capabilitiesKey;
      capabilityList.replaceChildren();
      for (const [feature, label, description] of capabilities) {
        const has = names.includes(feature);
        const change = has ? () => WGAccess.remove(feature) :
          () => feature === 'cookies'
            ? selectedSite && state.currentUrl === pageUrl && requestFeatureAccess(feature, pageUrl)
            : requestFeatureAccess(feature);
        row(capabilityList, label, description, has, change);
      }
      if (mode === 'native') {
        WGAccess.dataTypes.forEach((name, index) => {
          const has = consent.includes(name);
          row(capabilityList, dataLabels[index], 'Firefox external service consent.', has,
            () => has ? WGAccess.remove('data', name) : requestFeatureAccess('data', name));
        });
      }
    }

    const supported = typeof api.scripting?.registerContentScripts === 'function';
    const selected = Array.isArray(stored[WGAccess.pagePreference]) ? stored[WGAccess.pagePreference] : [];
    const scope = origins.filter(pattern => pattern === '<all_urls>' ||
      WGAccess.webSites.includes(pattern) || WGAccess.isSiteGrant(pattern));
    const scopeKey = JSON.stringify(scope.map(pattern => [pattern, selected.includes(pattern)]));
    if (scopeKey !== scopeSignature) {
      scopeSignature = scopeKey;
      scopeList.replaceChildren();
      for (const pattern of new Set(scope)) {
        const broad = WGAccess.webSites.includes(pattern) || pattern === '<all_urls>';
        const label = broad ? pattern : pattern.slice(0, -2);
        const feature = pattern === '<all_urls>' ? 'legacyAll' : broad ? 'webScope' : 'hostGrant';
        row(scopeList, label, selected.includes(pattern) ? 'Automatic page tools selected.' : 'Browser site access.',
          true, () => WGAccess.remove(feature, pattern));
      }
    }
    allPages.disabled = !supported;
    addSite.disabled = !supported || !selectedSite;
    addSite.textContent = selectedSite ? `Enable automatic tools on ${new URL(pageUrl).host}` :
      'Enable automatic tools on this site';
    stopPages.disabled = !selected.length;
    const uaGranted = stored.wgUAEnabled && await WGAccess.contains('ua');
    if (current !== revision) return;
    document.getElementById('permission-ua-state').textContent = uaGranted ?
      'User-Agent override active. Choose Default or revoke all-site access to stop it.' :
      'User-Agent override inactive. Selecting a custom profile can request access to all HTTP(S) websites.';
    if (!supported) status.textContent = 'Automatic page tools are unavailable in this browser. Try the toolbar action for a single tab.';
  }

  async function enablePages(all) {
    const pageUrl = state.currentUrl;
    const selectedSite = WGAccess.sitePattern(pageUrl);
    if (!all && !selectedSite) return false;
    const desired = all ? WGAccess.webSites : [selectedSite];
    if (!await requestFeatureAccess(all ? 'allPages' : 'site', pageUrl)) return false;
    const stored = await WGAccess.api.storage.local.get(WGAccess.pagePreference);
    const prior = Array.isArray(stored[WGAccess.pagePreference]) ? stored[WGAccess.pagePreference] : [];
    const next = [...new Set([...prior, ...desired])];
    await WGAccess.api.storage.local.set({ [WGAccess.pagePreference]: next });
    return true;
  }

  addSite.addEventListener('click', () => execute(() => enablePages(false), addSite, 'Current site'));
  allPages.addEventListener('click', () => execute(() => enablePages(true), allPages, 'All HTTP(S) sites'));
  stopPages.addEventListener('click', () => execute(async () => {
    await WGAccess.api.storage.local.set({ [WGAccess.pagePreference]: [] });
    return true;
  }, stopPages, 'Automatic page tools'));
  for (const value of [true, false]) {
    const button = document.getElementById(value ? 'permission-legacy-allow' : 'permission-legacy-deny');
    button.addEventListener('click', () => execute(async () => {
      await WGAccess.api.storage.local.set({ [WGAccess.legacyPreference]: value });
      return true;
    }, button, 'External data sharing'));
  }

  const update = () => {
    (state.activeModule === 'settings' ? refresh() : refreshDataMode()).catch(() => {});
    if (state.activeModule === 'cookies') loadCookies();
  };
  const stop = WGAccess.onChange(update);
  const onStorage = (changes, area) => {
    if (area === 'local' && [WGAccess.pagePreference, WGAccess.legacyPreference, 'wgUAEnabled'].some(key =>
        Object.hasOwn(changes, key))) update();
  };
  WGAccess.api.storage.onChanged?.addListener(onStorage);
  window.addEventListener('pagehide', () => {
    stop();
    WGAccess.api.storage.onChanged?.removeListener(onStorage);
  }, { once: true });
  permissionSettingsRefresh = update;
  await access;
  await (initiallyVisible ? refresh() : refreshDataMode());
  if (!permissionAccessReady) status.textContent = 'Could not check optional access. Reopen the dashboard to retry.';
}
