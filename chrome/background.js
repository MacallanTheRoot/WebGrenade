// WebGrenade background

importScripts('messaging.js', 'focus-background.js');

/* Context menus */


chrome.runtime.onInstalled.addListener(() => {
  // Remove any stale menus first
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: "fake-filler-menu",
      title: "🪄 Fill with fake data",
      contexts: ["editable"]
    });

    chrome.contextMenus.create({
      id: "search-image-parent",
      title: "🔍 Search Image on...",
      contexts: ["image"]
    });

    const engines = [
      { id: "google", title: "Google Lens", url: "https://lens.google.com/uploadbyurl?url=" },
      { id: "bing", title: "Bing", url: "https://www.bing.com/images/searchbyimage?cbir=sbi&imgurl=" },
      { id: "yandex", title: "Yandex", url: "https://yandex.com/images/search?rpt=imageview&url=" },
      { id: "tineye", title: "TinEye", url: "https://tineye.com/search?url=" },
      { id: "baidu", title: "Baidu", url: "https://graph.baidu.com/details?isfromtusoupc=1&tn=pc&carousel=0&image=" },
      { id: "sogou", title: "Sogou", url: "https://pic.sogou.com/ris?query=" }
    ];

    engines.forEach(engine => {
      chrome.contextMenus.create({
        parentId: "search-image-parent",
        id: engine.id,
        title: engine.title,
        contexts: ["image"]
      });
    });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const engines = {
    google: "https://lens.google.com/uploadbyurl?url=",
    bing: "https://www.bing.com/images/searchbyimage?cbir=sbi&imgurl=",
    yandex: "https://yandex.com/images/search?rpt=imageview&url=",
    tineye: "https://tineye.com/search?url=",
    baidu: "https://graph.baidu.com/details?isfromtusoupc=1&tn=pc&carousel=0&image=",
    sogou: "https://pic.sogou.com/ris?query="
  };

  if (info.menuItemId === "fake-filler-menu") {
    if (tab?.id !== undefined) {
      chrome.tabs.sendMessage(tab.id, { action: "fillFakeData" }, { frameId: info.frameId ?? 0 }).catch(() => {});
    }
    return;
  }

  if (engines[info.menuItemId] && info.srcUrl) {
    chrome.tabs.create({ url: engines[info.menuItemId] + encodeURIComponent(info.srcUrl) });
  }
});

const { api, toBackground, validate, failure, webUrl, color, temporaryPopupMs } = WGMessages;
const UA_RULE_ID = 2001;
const maxPopupEntries = 200;
const maxStatDomains = 1000;
let popupApprovalPending = false;
let blockedCountPending = false;
let pickerPending = false;

async function fetchData(url, headers, format = 'text') {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(url, { headers, signal: controller.signal });
    if (!response.ok) throw new Error('Network request failed.');
    return await response[format]();
  } finally {
    clearTimeout(timer);
  }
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
    if (await api.cookies.remove({ url, name: cookie.name })) count++;
  }
  return { success: true, count };
}

async function setUserAgent({ ua }) {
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
  await api.declarativeNetRequest.updateDynamicRules({ removeRuleIds: [UA_RULE_ID], addRules });
  return { success: true };
}

async function nukeHistory({ query }) {
  const text = query.trim();
  const lowerQuery = text.toLowerCase();
  const results = await api.history.search({ text, maxResults: 10_000, startTime: 0 });
  const matching = results.filter(item => item.url?.toLowerCase().includes(lowerQuery));
  for (let index = 0; index < matching.length; index += 32) {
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

async function searchGenius({ query }) {
  const cleanedQuery = query.trim()
    .replace(/\s*[\[(]\s*(official\s*(music\s*)?video|official\s*audio|audio|lyric[s]?|lyrics video|live|acoustic|visualizer|explicit|clean|hq|hd|4k|slowed|reverb|nightcore|extended|instrumental|karaoke|cover|remix|original\s*mix|feat\.|ft\.|with\s+\w+|bonus\s*track)[\])]?\s*/gi, ' ')
    .replace(/\s+(feat\.|ft\.)\s+[^\[\]()|]+/gi, '')
    .replace(/\s+[-\u2013\u2014]+\s+(topic|official|audio|lyrics?|visualizer|live|music\s*video)\s*$/i, '')
    .replace(/\s+\d{4}\s*$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!cleanedQuery) return failure('INVALID_PAYLOAD');
  const url = 'https://genius.com/api/search/multi?per_page=5&q=' + encodeURIComponent(cleanedQuery);
  const json = await fetchData(url, { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, 'json');
  for (const section of json?.response?.sections || []) {
    for (const hit of section.hits || []) {
      const song = hit.result;
      if (hit.type === 'song' && typeof song?.url === 'string') {
        return { url: song.url, title: song.title || '', artist: song.primary_artist?.name || '', cleanedQuery };
      }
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
  fetchRSS: async ({ url }) => ({
    rawText: await fetchData(url, { Accept: 'application/rss+xml, application/xml, text/xml, */*' })
  }),
  fetchHTML: async ({ url }) => ({ htmlText: await fetchData(url, { Accept: 'text/html, */*' }) }),
  fetchGeniusLyricsPage: async ({ url }) => ({
    html: await fetchData(url, {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
      Accept: 'text/html,*/*;q=0.9',
      'Accept-Language': 'en-US,en;q=0.9'
    })
  }),
  focusTimerCommand: ({ command, payload }) => globalThis.wgFocusCommand(command, payload)
};

api.runtime.onMessage.addListener((request, sender, respond) => {
  const result = validate(toBackground, request, sender);
  if (result.error) {
    respond(result.error);
    return false;
  }
  Promise.resolve()
    .then(() => handlers[request.action](request, result.context))
    .then(respond, () => respond(failure('OPERATION_FAILED')));
  return true;
});
