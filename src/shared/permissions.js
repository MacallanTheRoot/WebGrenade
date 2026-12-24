// Browser grants are authoritative. Only known feature requirements reach this API.
globalThis.WGAccess = (() => {
  const api = globalThis.browser ?? globalThis.chrome;
  const permissions = api.permissions;
  const firefox = Boolean(api.runtime?.getManifest?.().browser_specific_settings?.gecko);
  const webSites = Object.freeze(['http://*/*', 'https://*/*']);
  const pagePreference = 'wgAutomaticPageSites';
  const pageState = 'wgGrantedPageSites';
  const legacyPreference = 'wgLegacyDataConsent';
  const allowAllRequested = 'wgAllowAllRequested';
  const allowAllAccepted = 'wgAllowAllAccepted';
  const contentFiles = Object.freeze(['url-policy.js', 'messaging.js', 'content.js']);
  const dataTypes = Object.freeze(['browsingActivity', 'websiteContent', 'searchTerms', 'authenticationInfo']);
  const optional = Object.freeze({ history: 'history', notifications: 'notifications' });

  function sitePattern(value) {
    // Firefox match patterns cannot include a port. The operation URL always retains it.
    return WGUrls.sitePattern(value, !firefox);
  }

  function isSiteGrant(value) {
    return typeof value === 'string' &&
      (value === sitePattern(value) || value === WGUrls.sitePattern(value, false));
  }

  function requirement(feature, value) {
    if (Object.hasOwn(optional, feature)) return { permissions: [optional[feature]] };
    if (feature === 'allPages' || feature === 'ua') return { origins: [...webSites] };
    if (feature === 'everything') {
      return { permissions: ['cookies', ...Object.values(optional)], origins: [...webSites], data_collection: [...dataTypes] };
    }
    if (feature === 'webScope') return webSites.includes(value) ? { origins: [value] } : null;
    if (feature === 'hostGrant') return isSiteGrant(value) ? { origins: [value] } : null;
    if (feature === 'legacyAll') return { origins: ['<all_urls>'] };
    if (feature === 'data') return firefox && dataTypes.includes(value) ? { data_collection: [value] } : null;

    let target;
    let data;
    switch (feature) {
      case 'site':
      case 'cookies':
        target = WGUrls.feed(value);
        break;
      case 'rss':
        target = WGUrls.feed(value);
        data = ['browsingActivity'];
        break;
      case 'shorten':
        if (!Object.hasOwn(WGUrls.shortenerOrigins, value)) return null;
        target = new URL(WGUrls.shortenerOrigins[value]);
        data = ['browsingActivity'];
        break;
      case 'lyrics':
        target = new URL(WGUrls.geniusOrigin);
        data = ['websiteContent', 'searchTerms'];
        break;
      // wg:only firefox
      case 'media': {
        const config = WGUrls.rapidConfig(value);
        if (!config) return null;
        target = new URL(config.origin);
        data = ['browsingActivity', 'websiteContent', 'authenticationInfo'];
        break;
      }
      case 'thumbnail':
        target = WGUrls.thumbnail(value);
        data = ['websiteContent'];
        break;
      // wg:end
      case 'imageSearch':
        return { data_collection: ['websiteContent', 'browsingActivity'] };
      default:
        return null;
    }
    // A browser cookie's scope has no port. Chromium's cookie enumeration checks
    // host access against that cookie scope, not the selected tab's explicit port.
    const pattern = target && (feature === 'cookies' ? WGUrls.sitePattern(target.href, false) : sitePattern(target.href));
    if (!pattern) return null;
    const result = { origins: [pattern] };
    if (feature === 'cookies') result.permissions = ['cookies'];
    if (data) result.data_collection = data;
    return result;
  }

  async function dataMode() {
    if (!firefox) return 'none';
    try {
      const granted = await permissions.getAll();
      return Array.isArray(granted.data_collection) ? 'native' : 'legacy';
    } catch {
      return 'unavailable';
    }
  }

  async function contains(feature, value) {
    const rule = requirement(feature, value);
    if (!rule) return false;
    const { data_collection, ...browserRule } = rule;
    try {
      if (data_collection && firefox) {
        const mode = await dataMode();
        if (mode === 'unavailable') return false;
        if (mode === 'legacy') {
          const state = await api.storage.local.get(legacyPreference);
          // Older Firefox versions ask for external data sharing separately, in Settings.
          if (state[legacyPreference] !== true && feature !== 'everything') return false;
        } else {
          browserRule.data_collection = data_collection;
        }
      }
      return !Object.keys(browserRule).length || await permissions.contains(browserRule);
    } catch {
      return false;
    }
  }

  // Call directly in the initiating UI handler. Already granted requests resolve without a prompt.
  async function request(feature, value, mode) {
    const rule = requirement(feature, value);
    if (!rule || ['legacyAll', 'webScope', 'hostGrant'].includes(feature)) return false;
    const { data_collection, ...browserRule } = rule;
    try {
      if (data_collection && firefox) {
        if (mode === 'native') browserRule.data_collection = data_collection;
        else if (mode !== 'legacy-allowed' && feature !== 'everything') return false;
      }
      if (Object.keys(browserRule).length && !await permissions.request(browserRule)) return false;
      return await contains(feature, value);
    } catch {
      return false;
    }
  }

  async function remove(feature, value) {
    if (!['webScope', 'legacyAll', 'hostGrant', 'site', 'cookies', 'history', 'notifications', 'data'].includes(feature)) return false;
    // Revoking the cookies API is independent of site grants used by other tools.
    const browserRule = feature === 'cookies' ? { permissions: ['cookies'] } : requirement(feature, value);
    if (!browserRule) return false;
    try {
      return await permissions.remove(browserRule);
    } catch {
      return false;
    }
  }

  function onChange(listener) {
    permissions?.onAdded?.addListener(listener);
    permissions?.onRemoved?.addListener(listener);
    return () => {
      permissions?.onAdded?.removeListener(listener);
      permissions?.onRemoved?.removeListener(listener);
    };
  }

  async function inject(tabId, frameId = 0) {
    if (!Number.isInteger(tabId) || !api.scripting?.executeScript) return false;
    try {
      await api.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, files: contentFiles });
      return true;
    } catch {
      return false;
    }
  }

  return Object.freeze({ api, firefox, optional, webSites, contentFiles, dataTypes, pagePreference, pageState,
    legacyPreference, allowAllRequested, allowAllAccepted, requirement, sitePattern, isSiteGrant, contains, request, remove, onChange, dataMode, inject });
})();
