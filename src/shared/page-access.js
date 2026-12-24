// Background-only reconciliation for optional persistence on websites.
globalThis.WGPageAccess = (() => {
  const { api, webSites, pagePreference, pageState } = WGAccess;
  const registrationId = 'wg-automatic-pages';
  let pending = Promise.resolve();
  const modelKey = 'wgPermissionModel';
  let legacyGrantChecked = false;

  async function removeInheritedAccess() {
    if (legacyGrantChecked) return;
    const saved = await api.storage.local.get([modelKey]);
    if (saved[modelKey] !== 1 && api.permissions?.getAll) {
      const { origins = [] } = await api.permissions.getAll();
      // Firefox can retain the old pattern, while Chromium can express it as the
      // newly optional HTTP and HTTPS wildcards. No WG-004 UI grant precedes this check.
      if (origins.includes('<all_urls>')) await WGAccess.remove('legacyAll');
      for (const pattern of webSites) {
        if (origins.includes(pattern)) await WGAccess.remove('webScope', pattern);
      }
      await api.storage.local.set({ [modelKey]: 1 });
    }
    legacyGrantChecked = true;
  }

  async function reconcile(applyUA) {
    await removeInheritedAccess();
    const { allowAllRequested, allowAllAccepted } = WGAccess;
    const data = await api.storage.local.get([pagePreference, pageState, 'customUA', 'wgUAEnabled', allowAllRequested]);
    let configured = Array.isArray(data[pagePreference]) ? data[pagePreference] : [];
    // The popup can close while the browser asks, so a recent "Allow all" is completed here.
    if (Date.now() - data[allowAllRequested] < 5 * 60_000 && await WGAccess.contains('everything')) {
      configured = [...new Set([...configured, ...webSites])];
      await api.storage.local.set({ [pagePreference]: configured, [allowAllAccepted]: true });
      await api.storage.local.remove(allowAllRequested);
    }
    const patterns = [...new Set(configured)].filter(pattern =>
      webSites.includes(pattern) || WGAccess.isSiteGrant(pattern)
    );
    const granted = await Promise.all(patterns.map(async pattern => {
      try {
        return await api.permissions.contains({ origins: [pattern] }) ? pattern : null;
      } catch {
        return null;
      }
    }));
    const ua = data.wgUAEnabled === true && typeof data.customUA === 'string' && data.customUA && data.customUA !== 'default' &&
      data.customUA.length <= 512 && !/[\r\n]/.test(data.customUA) && await WGAccess.contains('ua')
      ? data.customUA : '';
    // Retire the network rule independently of dynamic script API availability.
    await applyUA(ua || 'default');
    const pages = granted.filter(Boolean).sort();
    const next = { pages, ua };
    const previous = data[pageState] ?? { pages: [], ua: '' };
    if (JSON.stringify(previous) !== JSON.stringify(next)) {
      await api.storage.local.set({ [pageState]: next });
    }

    const scripting = api.scripting;
    if (scripting?.getRegisteredContentScripts && scripting.registerContentScripts && scripting.unregisterContentScripts) {
      const current = (await scripting.getRegisteredContentScripts({ ids: [registrationId] }))[0];
      const matches = ua ? [...webSites].sort() : pages;
      if (JSON.stringify(current?.matches?.slice().sort() ?? []) !== JSON.stringify(matches)) {
        if (current) await scripting.unregisterContentScripts({ ids: [registrationId] });
        if (matches.length) await scripting.registerContentScripts([{
          id: registrationId, matches, js: [...WGAccess.contentFiles],
          runAt: 'document_start', allFrames: true, persistAcrossSessions: true
        }]);
      }
    }
  }

  function refresh(applyUA) {
    const job = pending.then(() => reconcile(applyUA));
    pending = job.catch(() => {});
    return job;
  }

  return Object.freeze({ refresh });
})();
