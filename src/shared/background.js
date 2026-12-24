
/* Context menus */

const imageSearch = Object.freeze({
  google: ['Google Lens', 'https://lens.google.com/uploadbyurl', 'url'],
  bing: ['Bing', 'https://www.bing.com/images/searchbyimage?cbir=sbi', 'imgurl'],
  yandex: ['Yandex', 'https://yandex.com/images/search?rpt=imageview', 'url'],
  tineye: ['TinEye', 'https://tineye.com/search', 'url'],
  baidu: ['Baidu', 'https://graph.baidu.com/details?isfromtusoupc=1&tn=pc&carousel=0&promotion_name=pc_image_shituindex', 'image']
});

chrome.runtime.onInstalled.addListener((details) => {
  reconcileAccess();
  if (WGAccess.firefox) showLegacyConsent(details?.reason).catch(() => {});
  // Remove any stale menus first
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "fake-filler-menu",
      title: "Fill with fake data",
      contexts: ["editable"]
    });

    chrome.contextMenus.create({
      id: "search-image-parent",
      title: "Search image with",
      contexts: ["image"]
    });

    Object.entries(imageSearch).forEach(([id, [name]]) => {
      chrome.contextMenus.create({
        parentId: "search-image-parent",
        id,
        title: `Send image URL to ${name}`,
        contexts: ["image"]
      });
    });
  });
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === "fake-filler-menu") {
    const frameId = info.frameId ?? 0;
    if (WGAccess.sitePattern(info.frameUrl || info.pageUrl || tab?.url) && await WGAccess.inject(tab?.id, frameId)) {
      await chrome.tabs.sendMessage(tab.id, { action: "fillFakeData" }, { frameId }).catch(() => {});
    }
    return;
  }

  if (!Object.hasOwn(imageSearch, info.menuItemId)) return;
  const image = WGUrls.extracted(info.srcUrl);
  if (!image || image.href.length > 2048) return;
  if (!await WGAccess.contains('imageSearch')) {
    await chrome.runtime.openOptionsPage().catch(() => {});
    return;
  }
  image.hash = '';
  const [, base, parameter] = imageSearch[info.menuItemId];
  const target = new URL(base);
  target.searchParams.set(parameter, image.href);
  const destination = WGUrls.exact(target.href, new URL(base).origin, 8192);
  if (destination) chrome.tabs.create({ url: destination.href }).catch(() => {});
});

const { api, toBackground, validate, failure, webUrl, color, temporaryPopupMs } = WGMessages;
const UA_RULE_ID = 2001;
const TRUSTED_RULE_ID = 2002;
const maxPopupEntries = 200;
const maxStatDomains = 1000;
let popupApprovalPending = false;
let blockedCountPending = false;
let pickerPending = false;

const activeRequests = new Map();
const rssOptions = {
  timeout: 10_000, maxBytes: 1024 * 1024,
  headers: { Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, text/html;q=0.8, */*;q=0.5' }
};
const geniusPageOptions = { timeout: 10_000, maxBytes: 2 * 1024 * 1024, headers: { Accept: 'text/html' } };

function providerRequestGroup(action) {
  return action === 'fetchRSS' || action === 'fetchHTML' ? 'rss' : 'lyrics';
}

function requestKey(group, context) {
  return `${context.owner}:${group}`;
}

async function withProviderRequest(request, context) {
  const key = requestKey(providerRequestGroup(request.action), context);
  activeRequests.get(key)?.abort();
  const controller = new AbortController();
  activeRequests.set(key, controller);
  try {
    return await handlers[request.action](request, controller.signal);
  } finally {
    if (activeRequests.get(key) === controller) activeRequests.delete(key);
  }
}

function cancelExternalRequest({ group }, context) {
  activeRequests.get(requestKey(group, context))?.abort();
  return { success: true };
}

function setCookie({ cookie }) {
  const { url, name, value, domain, path, secure, httpOnly, sameSite, expirationDate, session } = cookie;
  const details = { url, name, value, path: path || '/', secure: secure ?? false, httpOnly: httpOnly ?? false,
    sameSite: sameSite ?? 'lax' };
  if (domain?.startsWith('.')) details.domain = domain;
  if (expirationDate && !session) details.expirationDate = expirationDate;
  return api.cookies.set(details).then(saved => ({ success: true, cookie: saved }));
}

async function deleteAllCookies({ url }) {
  const cookies = await api.cookies.getAll({ url });
  let count = 0;
  for (const cookie of cookies) {
    if (!await WGAccess.contains('cookies', url)) return failure('ACCESS_REQUIRED');
    if (await api.cookies.remove({ url, name: cookie.name })) count++;
  }
  return { success: true, count };
}

async function applyUserAgent(ua) {
  const dnr = api.declarativeNetRequest;
  const current = (await dnr.getDynamicRules()).find(rule => rule.id === UA_RULE_ID);
  if ((!current && ua === 'default') || current?.action.requestHeaders?.[0]?.value === ua) return;

  const addRules = ua === 'default' ? [] : [{
    id: UA_RULE_ID,
    priority: 2,
    action: {
      type: 'modifyHeaders',
      requestHeaders: [{ header: 'User-Agent', operation: 'set', value: ua }]
    },
    condition: {
      urlFilter: '|http',
      resourceTypes: ['main_frame', 'sub_frame', 'xmlhttprequest', 'script', 'image', 'stylesheet', 'font', 'media', 'websocket']
    }
  }];
  await dnr.updateDynamicRules({ removeRuleIds: [UA_RULE_ID], addRules });
}

function reconcileAccess() {
  WGPageAccess.refresh(applyUserAgent).catch(() => {});
}

WGAccess.onChange(reconcileAccess);
api.runtime.onStartup?.addListener(reconcileAccess);
api.storage.onChanged?.addListener((changes, area) => {
  if (area === 'local' && ['customUA', 'wgUAEnabled', WGAccess.pagePreference].some(key => Object.hasOwn(changes, key))) {
    reconcileAccess();
  }
});
reconcileAccess();

// The browser forgets an enabled ruleset after an extension update, so the saved preference decides.
async function applyAdBlocker() {
  const dnr = api.declarativeNetRequest;
  const { adBlockerEnabled, popupWhitelist } = await api.storage.local.get(['adBlockerEnabled', 'popupWhitelist']);
  const enabled = adBlockerEnabled === true;
  if ((await dnr.getEnabledRulesets()).includes('ads') !== enabled) {
    await dnr.updateEnabledRulesets(enabled ? { enableRulesetIds: ['ads'] } : { disableRulesetIds: ['ads'] });
  }
  const trusted = enabled && Array.isArray(popupWhitelist)
    ? [...new Set(popupWhitelist.map(entry => entry?.domain).filter(domain => /^[a-z\d.-]+$/.test(domain)))].sort() : [];
  const current = (await dnr.getDynamicRules()).find(rule => rule.id === TRUSTED_RULE_ID);
  if (JSON.stringify(current?.condition.initiatorDomains?.slice().sort() ?? []) === JSON.stringify(trusted)) return;
  await dnr.updateDynamicRules({ removeRuleIds: [TRUSTED_RULE_ID], addRules: trusted.length ? [{
    id: TRUSTED_RULE_ID, priority: 1, action: { type: 'allow' },
    condition: { initiatorDomains: trusted, excludedResourceTypes: ['main_frame'] }
  }] : [] });
}

let adBlockerPending = Promise.resolve();
function reconcileAdBlocker() {
  adBlockerPending = adBlockerPending.then(applyAdBlocker).catch(() => {});
}

api.storage.onChanged?.addListener((changes, area) => {
  if (area === 'local' && (changes.adBlockerEnabled || changes.popupWhitelist)) reconcileAdBlocker();
});
reconcileAdBlocker();

async function setUserAgent({ ua }) {
  if (ua !== 'default' && !await WGAccess.contains('ua')) return failure('ACCESS_REQUIRED');
  // Update the two controlling preferences together. Reconciliation owns all writes to rule 2001.
  await api.storage.local.set({ customUA: ua === 'default' ? '' : ua, wgUAEnabled: ua !== 'default' });
  await WGPageAccess.refresh(applyUserAgent);
  return { success: true };
}

async function nukeHistory({ query }) {
  if (!await WGAccess.contains('history')) return failure('ACCESS_REQUIRED');
  const text = query.trim();
  const lowerQuery = text.toLowerCase();
  const results = await api.history.search({ text, maxResults: 10_000, startTime: 0 });
  const matching = results.filter(item => item.url?.toLowerCase().includes(lowerQuery));
  for (let index = 0; index < matching.length; index += 32) {
    if (!await WGAccess.contains('history')) return failure('ACCESS_REQUIRED');
    await Promise.all(matching.slice(index, index + 32).map(item => api.history.deleteUrl({ url: item.url })));
  }
  return { success: true, count: matching.length };
}

async function openAllowedPopup({ url }) {
  if (popupApprovalPending) return failure('BUSY');
  popupApprovalPending = true;
  try {
    const target = webUrl(url);
    await api.tabs.create({ url: target.href, active: true });
    const now = Date.now();
    const expiresAt = now + temporaryPopupMs;
    const { popupTempWhitelist = [] } = await api.storage.local.get('popupTempWhitelist');
    const entries = Array.isArray(popupTempWhitelist) ? popupTempWhitelist : [];
    const recent = entries.slice(-maxPopupEntries).filter(entry =>
      entry?.expiresAt > now && !(entry.url === target.href));
    recent.push({ url: target.href, domain: target.hostname, expiresAt });
    await api.storage.local.set({ popupTempWhitelist: recent.slice(-maxPopupEntries) });
    return { success: true, expiresAt };
  } finally {
    popupApprovalPending = false;
  }
}

async function incrementBlockedCount(_request, { page }) {
  const domain = page.hostname;
  if (!domain || domain.length > 253) return failure('INVALID_PAYLOAD');
  if (blockedCountPending) return failure('BUSY');
  blockedCountPending = true;
  try {
    const { blockedCounts } = await api.storage.local.get('blockedCounts');
    const counts = blockedCounts && typeof blockedCounts === 'object' && !Array.isArray(blockedCounts)
      ? { ...blockedCounts } : {};
    const prior = Object.hasOwn(counts, domain) ? counts[domain] : 0;
    if (!Object.hasOwn(counts, domain) && Object.keys(counts).length >= maxStatDomains) return failure('BUSY');
    const count = Number.isSafeInteger(prior) && prior >= 0 ? Math.min(prior + 1, Number.MAX_SAFE_INTEGER) : 1;
    // Computed property is an own data key, even for a hostname matching an inherited name.
    await api.storage.local.set({ blockedCounts: { ...counts, [domain]: count } });
    return { success: true, count };
  } finally {
    blockedCountPending = false;
  }
}

async function captureTab({ tabId }) {
  if (pickerPending) return failure('BUSY');
  pickerPending = true;
  try {
    const [tab] = await api.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab?.id !== tabId || !webUrl(tab.url)) return failure('UNAUTHORIZED_SENDER');
    if (!await WGAccess.inject(tabId)) return failure('OPERATION_FAILED');
    const dataUrl = api.tabs.captureTab
      ? await api.tabs.captureTab(tabId, { format: 'png' })
      : await api.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    const [current] = await api.tabs.query({ active: true, lastFocusedWindow: true });
    if (current?.id !== tabId || current.url !== tab.url || current.windowId !== tab.windowId) {
      return failure('OPERATION_FAILED');
    }
    const result = await api.tabs.sendMessage(tabId, { action: 'startEyedropperPolyfill', dataUrl }, { frameId: 0 });
    if (!result?.success) return failure('OPERATION_FAILED');
    if (result.color === null) return { success: true, color: null };
    if (!color(result.color)) return failure('OPERATION_FAILED');
    const { colorHistory = [] } = await api.storage.local.get('colorHistory');
    if (!colorHistory.includes(result.color)) {
      await api.storage.local.set({ colorHistory: [...colorHistory, result.color] });
    }
    return { success: true, color: result.color };
  } finally {
    pickerPending = false;
  }
}

// Runs in the page after the pick, whose click lets the page write to the clipboard.
async function announceColor(color) {
  let copied = false;
  try {
    await navigator.clipboard.writeText(color);
    copied = true;
  } catch {
    const field = document.createElement('textarea');
    field.value = color;
    field.style.cssText = 'position:fixed;opacity:0;';
    document.documentElement.append(field);
    field.select();
    copied = document.execCommand('copy');
    field.remove();
  }
  const note = document.createElement('div');
  note.setAttribute('role', 'status');
  note.textContent = copied ? `${color} copied` : `${color} saved in Color Studio`;
  note.style.cssText = 'position:fixed;bottom:20px;right:20px;z-index:2147483647;background:#0a0a0a;color:#fff;' +
    `border:1px solid #ff6b00;border-left:24px solid ${color};border-radius:6px;padding:10px 14px;font:14px sans-serif;`;
  document.documentElement.append(note);
  setTimeout(() => note.remove(), 3000);
}

// Each returns the text shown on the toolbar button for a moment.
const shortcuts = {
  'toggle-focus': async () => {
    const { state } = await globalThis.wgFocusCommand('getState');
    const command = { idle: 'start', running: 'pause', paused: 'resume' }[state.status];
    const result = await globalThis.wgFocusCommand(command);
    return result.state.status === 'running' ? 'ON' : 'OFF';
  },
  'toggle-dark-mode': async tab => {
    if (!await WGAccess.inject(tab.id)) return '!';
    const [{ result: page }] = await api.scripting.executeScript({ target: { tabId: tab.id },
      func: () => globalThis.wgPageState?.() ?? null });
    const enabled = page?.darkMode !== true;
    const action = enabled ? 'enableDarkMode' : 'disableDarkMode';
    const response = await api.tabs.sendMessage(tab.id, { action }, { frameId: 0 });
    if (!response?.success) return '!';
    await api.storage.local.set({ darkModeEnabled: enabled });
    return enabled ? 'ON' : 'OFF';
  },
  'pick-color': async tab => {
    const result = await captureTab({ tabId: tab.id });
    if (!result.success) return '!';
    if (result.color) {
      await api.scripting.executeScript({ target: { tabId: tab.id }, func: announceColor, args: [result.color] });
    }
    return '';
  }
};

let badgeTimer;
async function runShortcut(name, tab) {
  if (!Object.hasOwn(shortcuts, name)) return;
  tab ??= (await api.tabs.query({ active: true, lastFocusedWindow: true }))[0];
  const text = await shortcuts[name](tab).catch(() => '!');
  if (!text) return;
  clearTimeout(badgeTimer);
  await api.action.setBadgeText({ text });
  badgeTimer = setTimeout(() => api.action.setBadgeText({ text: '' }), 1500);
}
api.commands?.onCommand.addListener((name, tab) => { runShortcut(name, tab).catch(() => {}); });

async function searchGenius({ query }, signal) {
  const cleanedQuery = query.trim()
    .replace(/\s*[\[(]\s*(official\s*(music\s*)?video|official\s*audio|audio|lyric[s]?|lyrics video|live|acoustic|visualizer|explicit|clean|hq|hd|4k|slowed|reverb|nightcore|extended|instrumental|karaoke|cover|remix|original\s*mix|feat\.|ft\.|with\s+\w+|bonus\s*track)[\])]?\s*/gi, ' ')
    .replace(/\s+(feat\.|ft\.)\s+[^\[\]()|]+/gi, '')
    .replace(/\s+[-\u2013\u2014]+\s+(topic|official|audio|lyrics?|visualizer|live|music\s*video)\s*$/i, '')
    .replace(/\s+\d{4}\s*$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!cleanedQuery) return failure('INVALID_PAYLOAD');
  const url = new URL('/api/search/multi', WGUrls.geniusOrigin);
  url.searchParams.set('per_page', '5');
  url.searchParams.set('q', cleanedQuery);
  const json = await WGExternal.request(url.href, WGUrls.genius, {
    signal, access: ['lyrics'], timeout: 8000, maxBytes: 512 * 1024, format: 'json',
    headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' }
  });
  const sections = json?.response?.sections;
  if (!Array.isArray(sections)) throw new WGExternal.ServiceError('INVALID_RESPONSE');
  for (const section of sections.slice(0, 20)) {
    if (!Array.isArray(section?.hits)) continue;
    for (const hit of section.hits.slice(0, 50)) {
      if (hit?.type !== 'song') continue;
      const song = hit.result;
      const target = WGUrls.genius(song?.url);
      if (target) return { url: target.href, title: WGExternal.boundedText(song.title, 240),
        artist: WGExternal.boundedText(song.primary_artist?.name, 240), cleanedQuery };
    }
  }
  return { success: false, code: 'NO_RESULT', error: 'No song result found.' };
}

const handlers = {
  getCookies: async ({ url }) => ({ cookies: await api.cookies.getAll({ url }) }),
  setCookie,
  deleteCookie: async ({ url, name }) => ({ success: true, details: await api.cookies.remove({ url, name }) }),
  deleteAllCookies,
  setUserAgent,
  nukeHistory,
  open_allowed_popup: openAllowedPopup,
  incrementBlockedCount,
  captureTab,
  searchGenius,
  cancelExternalRequest,
  fetchRSS: async ({ url }, signal) => ({
    rawText: await WGExternal.request(url, WGUrls.feed, { ...rssOptions, signal, access: ['rss', url] })
  }),
  fetchHTML: async ({ url }, signal) => ({
    htmlText: await WGExternal.request(url, WGUrls.feed, { ...rssOptions, signal, access: ['rss', url] })
  }),
  fetchGeniusLyricsPage: async ({ url }, signal) => ({
    html: await WGExternal.request(url, WGUrls.genius, { ...geniusPageOptions, signal, access: ['lyrics'] })
  }),
  getAccessState: async () => {
    await WGPageAccess.refresh(applyUserAgent);
    return { success: true };
  },
  focusTimerCommand: ({ command, payload }) => globalThis.wgFocusCommand(command, payload)
};

api.runtime.onMessage.addListener((request, sender, respond) => {
  const result = validate(toBackground, request, sender);
  if (result.error) {
    respond(result.error);
    return false;
  }
  Promise.resolve()
    .then(async () => {
      const cookieUrl = request.action === 'setCookie' ? request.cookie.url : request.url;
      if (['getCookies', 'setCookie', 'deleteCookie', 'deleteAllCookies'].includes(request.action) &&
          !await WGAccess.contains('cookies', cookieUrl)) return failure('ACCESS_REQUIRED');
      if (['fetchRSS', 'fetchHTML', 'searchGenius', 'fetchGeniusLyricsPage'].includes(request.action)) {
        return withProviderRequest(request, result.context);
      }
      return handlers[request.action](request, result.context);
    })
    .then(respond, error => respond(error instanceof WGExternal.ServiceError
      ? { success: false, code: error.code, error: WGExternal.message(error) }
      : failure('OPERATION_FAILED')));
  return true;
});

async function showLegacyConsent(reason) {
  if (!['install', 'update'].includes(reason) || await WGAccess.dataMode() !== 'legacy') return;
  const saved = await api.storage.local.get(WGAccess.legacyPreference);
  if (typeof saved[WGAccess.legacyPreference] !== 'boolean') {
    await api.runtime.openOptionsPage();
  }
}
