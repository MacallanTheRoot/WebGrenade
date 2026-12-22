// Kept identical in both unpacked distributions. This script runs in extension worlds only.
globalThis.WGMessages = (() => {
  const api = globalThis.browser ?? chrome;
  const root = api.runtime.getURL('');
  const extensionOrigin = root.slice(0, -1);
  const popupUrl = api.runtime.getURL('popup.html');
  const chromeWorker = root.startsWith('chrome-extension:');
  // Firefox assigns this virtual document to the manifest's background.scripts.
  const backgroundUrl = root + (chromeWorker ? 'background.js' : '_generated_background_page.html');
  const popup = ['popup'];
  const content = ['content'];
  const background = ['background'];
  const maxUrl = 8192;
  const temporaryPopupMs = 120_000;
  const pickerMs = 25_000;
  const own = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
  const record = value => {
    if (!value || typeof value !== 'object') return false;
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  };
  const string = (max, min = 0) => value => typeof value === 'string' && value.length >= min && value.length <= max;
  const integer = (min, max) => value => Number.isSafeInteger(value) && value >= min && value <= max;
  const number = (min, max) => value => Number.isFinite(value) && value >= min && value <= max;
  const oneOf = (...values) => value => values.includes(value);
  const bool = value => typeof value === 'boolean';
  const tabId = integer(0, 2 ** 31 - 1);
  const ua = value => string(1024, 1)(value) && value.trim() === value && !/[^\x20-\x7e]/.test(value);
  const query = value => string(2048, 1)(value) && Boolean(value.trim()) && !/[\x00-\x1f\x7f]/.test(value);
  const color = value => typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);

  function webUrl(value) {
    if (!string(maxUrl, 1)(value) || /[\x00-\x1f\x7f]/.test(value)) return null;
    try {
      const parsed = new URL(value);
      if (parsed.href.length <= maxUrl && ['http:', 'https:'].includes(parsed.protocol) &&
          !parsed.username && !parsed.password) return parsed;
    } catch {
      // Malformed URL.
    }
    return null;
  }

  function fields(value, required = {}, optional = {}) {
    if (!record(value)) return false;
    for (const key of Object.keys(value)) {
      if (!own(required, key) && !own(optional, key)) return false;
    }
    return Object.entries(required).every(([key, valid]) => own(value, key) && valid(value[key])) &&
      Object.entries(optional).every(([key, valid]) => !own(value, key) || valid(value[key]));
  }

  const cookieName = string(4096);
  const cookie = value => fields(value, { url: webUrl, name: cookieName, value: string(4096) }, {
    domain: value => string(254)(value) && !/[\x00-\x20\x7f/\\]/.test(value),
    path: value => string(2048)(value) && !/[\x00-\x1f\x7f]/.test(value),
    secure: bool,
    httpOnly: bool,
    session: bool,
    sameSite: oneOf('no_restriction', 'lax', 'strict', 'unspecified'),
    expirationDate: number(0, 253_402_300_799)
  });
  const focusCommands = {
    start: value => value === undefined || fields(value, {}, {
      focusMinutes: integer(1, 120),
      breakMinutes: integer(1, 60)
    }),
    pause: value => value === undefined,
    resume: value => value === undefined,
    reset: value => value === undefined,
    getState: value => value === undefined,
    saveSites: value => fields(value, { sites: string(65_536) })
  };

  const toBackground = {
    getCookies: [popup, { url: webUrl }],
    setCookie: [popup, { cookie }],
    deleteCookie: [popup, { url: webUrl, name: cookieName }],
    deleteAllCookies: [popup, { url: webUrl }],
    setUserAgent: [popup, { ua }],
    nukeHistory: [popup, { query }],
    fetchRSS: [popup, { url: webUrl }],
    fetchHTML: [popup, { url: webUrl }],
    searchGenius: [popup, { query }],
    fetchGeniusLyricsPage: [popup, { url: value => webUrl(value)?.origin === 'https://genius.com' }],
    focusTimerCommand: [popup, { command: value => typeof value === 'string' && own(focusCommands, value) },
      { payload: () => true }, request => focusCommands[request.command](request.payload)],
    captureTab: [popup, { tabId }],
    open_allowed_popup: [content, { url: webUrl }],
    incrementBlockedCount: [content]
  };
  const toContent = {
    enableDarkMode: [popup],
    disableDarkMode: [popup],
    setVolume: [popup, { level: number(0, 500) }],
    resetVolume: [popup, {}, { level: number(0, 500) }],
    enablePopupBlocker: [popup],
    disablePopupBlocker: [popup],
    sniffVideos: [popup],
    setUA: [popup, { ua }],
    getMediaMeta: [popup],
    startEyedropperPolyfill: [background, {
      dataUrl: value => string(60 * 1024 * 1024)(value) && value.startsWith('data:image/png;base64,')
    }],
    stopEyedropperPolyfill: [popup],
    fillFakeData: [['popup', 'background']]
  };
  const errors = {
    INVALID_MESSAGE: 'Invalid extension message.',
    UNSUPPORTED_ACTION: 'Unsupported extension action.',
    UNAUTHORIZED_SENDER: 'Sender is not authorized for this action.',
    INVALID_PAYLOAD: 'Invalid input for this action.',
    OPERATION_FAILED: 'The extension could not complete the action.',
    BUSY: 'The extension is already processing this action.'
  };

  function failure(code) {
    return { success: false, code, error: errors[code] };
  }

  function senderContext(sender) {
    if (sender?.id !== api.runtime.id) return null;
    // Firefox UI tabs may supply tab metadata. The exact document URL takes precedence.
    const url = typeof sender.url === 'string' ? sender.url.split(/[?#]/, 1)[0] : null;
    const extensionContext = (sender.origin === undefined || sender.origin === extensionOrigin) &&
      (sender.frameId === undefined || sender.frameId === 0);
    if (url === popupUrl && extensionContext) return { kind: 'popup' };
    if (extensionContext && !sender.tab && (url === backgroundUrl || (url === null && chromeWorker))) {
      return { kind: 'background' };
    }
    if (!tabId(sender.tab?.id) || !tabId(sender.frameId) || !url) return null;
    try {
      const page = new URL(sender.url);
      if (['http:', 'https:', 'file:'].includes(page.protocol)) return { kind: 'content', page };
    } catch {
      // A sender outside the supported document contexts has no authority.
    }
    return null;
  }

  function validate(contracts, request, sender) {
    if (!record(request) || !own(request, 'action') || !string(64, 1)(request.action)) {
      return { error: failure('INVALID_MESSAGE') };
    }
    if (!own(contracts, request.action)) return { error: failure('UNSUPPORTED_ACTION') };
    const [allowed, required, optional, check] = contracts[request.action];
    const context = senderContext(sender);
    if (!allowed.includes(context?.kind)) return { error: failure('UNAUTHORIZED_SENDER') };
    if (!fields(request, { action: () => true, ...required }, optional) || (check && !check(request))) {
      return { error: failure('INVALID_PAYLOAD') };
    }
    return { context };
  }

  function pagePopupNotice(event, currentWindow) {
    if (event.type !== '__wgPopupBlocked' || event.target !== currentWindow || !string(maxUrl)(event.detail)) {
      return null;
    }
    // The DOM event is page-controlled. This is a display hint.
    return { url: webUrl(event.detail)?.href || '' };
  }

  return Object.freeze({
    api, toBackground, toContent, validate, failure, pagePopupNotice, webUrl, color, temporaryPopupMs, pickerMs
  });
})();
