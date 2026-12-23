// Background-only reconciliation for optional persistence on websites.
globalThis.WGPageAccess = (() => {
  const { api, webSites, pagePreference, pageState } = WGAccess;
  const registrationId = 'wg-automatic-pages';
  let pending = Promise.resolve();
  let legacyGrantChecked = false;

  async function reconcile(applyUA) {
    if (!legacyGrantChecked) {
      try {
        const grants = await api.permissions?.getAll();
        if (grants?.origins?.includes('<all_urls>')) await WGAccess.remove('legacyAll');
        legacyGrantChecked = true;
      } catch {
        // A browser settings restriction can prevent migration. Permission settings still list the grant.
      }
    }
    const data = await api.storage.local.get([pagePreference, pageState, 'customUA', 'wgUAEnabled']);
    const configured = Array.isArray(data[pagePreference]) ? data[pagePreference] : [];
    const patterns = [...new Set(configured)].filter(pattern =>
      webSites.includes(pattern) || (typeof pattern === 'string' && WGAccess.sitePattern(pattern) === pattern)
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
