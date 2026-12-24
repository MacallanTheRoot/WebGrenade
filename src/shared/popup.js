/**
 * WebGrenade - Vertical Dashboard
 * Advanced Module System with Persistent Storage + Pro Features
 * Ad Blocker · Dark Mode · Volume Booster · UA Switcher · History Cleaner
 * © 2026 MacallanTheRoot
 */

// ============================================================================
// GLOBAL STATE
// ============================================================================

const state = {
  currentUrl: '',
  currentTab: null,
  activeModule: null,
  // wg:only firefox
  videoData: null,
  apiConfig: null
  // wg:end
};

const GENIUS_LYRICS_CACHE_KEY = 'geniusLyricsCache';
const LAST_ACTIVE_MODULE_KEY = 'lastActiveModule';
// wg:only firefox
const PROVIDER_KEYS = ['apiKey', 'apiHost', 'endpoint', 'method'];
// wg:end
const shortenRequest = WGExternal.requestSlot();
// wg:only firefox
const mediaRequest = WGExternal.requestSlot();
const thumbnailRequest = WGExternal.requestSlot();
// wg:end
const rssRequest = WGExternal.requestSlot();
const lyricsRequest = WGExternal.requestSlot();
// wg:only firefox
let thumbnailObjectUrl;
// wg:end
let pendingDiscoveredFeed;
let setFocusActive;
let updatePageSwitches;
let notesReady;
// wg:only firefox
let invalidSavedProvider = false;
// wg:end
const moduleInitializers = new Map([
  ['media', initializeMediaCenter],
  ['link', initializeLinkStation],
  ['color', initializeColorStudio],
  ['password', initializeSecurityHub],
  ['rss', initializeRSSReader],
  ['lyrics', initializeGeniusLyrics],
  ['cookies', initializeCookieManager],
  ['utils', () => {
    initializeUtilities();
    initializeUtilitiesButtons();
    initializeFakeFiller();
    initializeHistoryCleaner();
    initializeMarkdownCopier();
  }],
  ['settings', () => {
    // wg:only firefox
    initializeSettings();
    // wg:end
    initializeUserAgentSettings();
    initializeShortcuts().catch(() => {});
  }]
]);

function cancelBackgroundRequest(group) {
  chrome.runtime.sendMessage({ action: 'cancelExternalRequest', group }).catch(() => {});
}

function cancelModuleRequests(module) {
  if (module === 'link') shortenRequest.cancel();
  if (module === 'cookies') cookieRead++;
  // wg:only firefox
  if (module === 'media') {
    mediaRequest.cancel();
    clearThumbnail();
  }
  // wg:end
  if (module === 'rss' || module === 'lyrics') {
    (module === 'rss' ? rssRequest : lyricsRequest).cancel();
    cancelBackgroundRequest(module);
  }
}

window.addEventListener('pagehide', () => cancelModuleRequests(state.activeModule));

function isFullViewMode() {
  return new URLSearchParams(window.location.search).get('view') === 'full';
}

// The Firefox sidebar stays open while the user changes tabs.
function isSidebarView() {
  return new URLSearchParams(window.location.search).get('view') === 'sidebar';
}

let dashboardOpening = false;

async function openFullViewDashboard() {
  if (dashboardOpening) return;
  dashboardOpening = true;
  // The dashboard keeps acting on the page the popup was opened on.
  const source = isInjectableUrl(state.currentUrl) ? `#tab=${state.currentTab.id}` : '';
  const url = chrome.runtime.getURL('popup.html?view=full') + source;
  try {
    await chrome.tabs.create({ url });
  } catch {
    showToast('Could not open dashboard', 'warning');
  } finally {
    dashboardOpening = false;
  }
}

// ============================================================================
// INITIALIZATION
// ============================================================================

document.addEventListener('DOMContentLoaded', async () => {
  try {
    const full = isFullViewMode();
    const keys = [LAST_ACTIVE_MODULE_KEY, full ? WGRoutes.preferenceKey : 'dashboardHeight'];
    // wg:only firefox
    keys.push(...PROVIDER_KEYS);
    // wg:end
    // Reconcile browser access while reading state that does not depend on its outcome.
    const access = checkPermissionAccess();
    const [stored] = await Promise.all([
      chrome.storage.local.get(keys),
      loadCurrentTab(full)
    ]);
    // wg:only firefox
    state.apiConfig = WGUrls.rapidConfig(stored);
    invalidSavedProvider = !state.apiConfig && Boolean(stored.apiKey || stored.apiHost);
    // wg:end
    if (!full) {
      document.getElementById('wg-open-dashboard').addEventListener('click', openFullViewDashboard);
      if (!isSidebarView()) {
        applyPopupHeight(Number.isFinite(stored.dashboardHeight) ? stored.dashboardHeight : POPUP_DEFAULT_HEIGHT);
        initResizer();
        // wg:only firefox
        initializeSidebarButton();
        // wg:end
      }
    }
    const explicit = new URLSearchParams(location.search).get('module');
    const saved = stored[LAST_ACTIVE_MODULE_KEY];
    const initialModule = WGRoutes.initial(full, explicit, saved);

    // Keep restored Media's existing head start without initializing unrelated popup tools.
    if (!full && initialModule === 'media') initializeModuleOnce(initialModule);
    setFocusActive = initializeFocusTimer(full, !full);
    if (!full) initializeAllowAll(access).catch(() => {});
    if (!full && initialModule === WGRoutes.compactHome.id) {
      updatePageSwitches = initializePageSwitches();
    }
    if (['overview', 'utils', WGRoutes.compactHome.id].includes(initialModule)) setFocusActive(true);
    const notes = startNotes(initialModule, full);
    await Promise.all([
      initializePermissionSettings(access, initialModule === 'settings'),
      initialModule === 'quicknotes' ? notes : undefined
    ]);

    WGDashboard.initialize(showModule, stored[WGRoutes.preferenceKey]);
    showModule(initialModule, { initial: true, persist: initialModule !== saved });
    WGDashboard.ready(initialModule);
  } catch (error) {
    console.error('Initialization error:', error);
    WGDashboard.fail();
  }
});

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

// Read before routing replaces the URL. Session storage keeps the source across a dashboard reload.
const dashboardSource = Number(/^#tab=(\d+)$/.exec(location.hash)?.[1] ?? sessionStorage.getItem('wgPageTab') ?? NaN);

// wg:only firefox
function initializeSidebarButton() {
  const button = document.getElementById('wg-open-sidebar');
  button.hidden = !chrome.sidebarAction?.open;
  button.addEventListener('click', () => {
    // Opening must start in the click itself.
    chrome.sidebarAction.open().then(() => window.close(), () => showToast('Could not open the sidebar', 'warning'));
  });
}
// wg:end

async function loadCurrentTab(full) {
  const follow = isSidebarView();
  let tab;
  if (!full) {
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  } else if (Number.isInteger(dashboardSource)) {
    sessionStorage.setItem('wgPageTab', dashboardSource);
    tab = await chrome.tabs.get(dashboardSource).catch(() => undefined);
  }
  renderCurrentTab(tab);
  if (!follow && (!Number.isInteger(tab?.id) || tab.url?.startsWith(chrome.runtime.getURL('')))) return;
  // The popup and dashboard keep their original action target. Only the sidebar follows the selected tab.
  let reads = 0;
  const readActive = async () => {
    const read = ++reads;
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
    if (read !== reads) return;
    tab = active;
    showPage(tab);
  };
  const showPage = page => {
    const previous = `${state.currentTab?.id} ${state.currentUrl}`;
    renderCurrentTab(page);
    resetLyricsForNewPage();
    if (state.activeModule === 'lyrics') detectMediaMetadataForLyrics();
    if (follow && state.activeModule === 'media' && previous !== `${state.currentTab?.id} ${state.currentUrl}`) {
      cancelModuleRequests('media');
      // wg:only firefox
      updateMediaPanel();
      // wg:end
      sniffPageVideos();
    }
  };
  const onUpdated = (tabId, changes, updated) => {
    if (tabId !== tab?.id) return;
    if (changes.status === 'loading' && !changes.url) {
      renderCurrentTab({ id: tabId });
    } else if (changes.url || changes.title || changes.status === 'complete') {
      showPage(updated);
    }
  };
  const onRemoved = tabId => {
    if (tabId !== tab?.id) return;
    renderCurrentTab(undefined);
    resetLyricsForNewPage();
  };
  chrome.tabs.onUpdated.addListener(onUpdated);
  chrome.tabs.onRemoved.addListener(onRemoved);
  if (follow) {
    chrome.tabs.onActivated.addListener(readActive);
    WGAccess.onChange(readActive);
  }
  window.addEventListener('pagehide', () => {
    chrome.tabs.onUpdated.removeListener(onUpdated);
    chrome.tabs.onRemoved.removeListener(onRemoved);
  }, { once: true });
}

function renderCurrentTab(tab) {
  const previousUrl = state.currentUrl;
  state.currentTab = tab;
  state.currentUrl = tab?.url || '';
  if (state.currentUrl !== previousUrl) {
    document.getElementById('current-url').value = WGUrls.web(state.currentUrl) ? state.currentUrl : '';
    if (state.activeModule === 'link') updateLinkPreview();
    if (state.activeModule === 'settings') permissionSettingsRefresh?.();
  }
  WGCompact.showContext(tab);
  updatePageSwitches?.();
  updatePageControls();
  if (state.currentUrl !== previousUrl && state.activeModule === 'cookies') loadCookies();
}

const pageControls = ['toggle-volume-booster', 'toggle-speed', 'speed-slider', 'toggle-right-click', 'toggle-page-cleaner', 'pip-mode-btn',
  'copy-markdown-btn', 'fill-forms-btn', 'whitelist-site-btn'];

// Page tools stay off when there is no page to act on. Switches show what runs on that page now.
async function updatePageControls() {
  const url = state.currentUrl;
  const tabId = state.currentTab?.id;
  const available = isInjectableUrl(url);
  for (const id of pageControls) document.getElementById(id).disabled = !available;
  if (!canStartPiP) document.getElementById('pip-mode-btn').disabled = true;
  for (const note of document.querySelectorAll('[data-page-note]')) note.hidden = available;
  if (!['media', 'utils'].includes(state.activeModule)) return;
  const page = await readPageState();
  if (state.currentUrl !== url || state.currentTab?.id !== tabId) return;
  document.getElementById('toggle-right-click').checked = page?.rightClick === true;
  document.getElementById('toggle-page-cleaner').checked = page?.cleaner === true;
  document.getElementById('toggle-volume-booster').checked = Number.isFinite(page?.volume);
  if (Number.isFinite(page?.volume)) document.getElementById('volume-boost-slider').value = page.volume;
  showVolumeState();
  document.getElementById('toggle-speed').checked = Number.isFinite(page?.speed);
  const speed = page?.speed ?? siteLevels[SPEED_SITES_KEY][currentSite()];
  if (Number.isFinite(speed)) document.getElementById('speed-slider').value = speed;
  showSpeedState();
}

// Reads without adding WebGrenade to a page that does not run it. Null means the page cannot be read.
async function readPageState() {
  if (!isInjectableUrl(state.currentUrl)) return null;
  return chrome.scripting.executeScript({ target: { tabId: state.currentTab.id }, func: readPageTools })
    .then(([frame]) => frame?.result ?? null, () => null);
}

// Says why a chosen level is not audible yet. Returns false when there is nothing to explain.
function showVolumeNotice({ responses }, level) {
  if (level === 100 || responses.some(response => response.count > 0)) return false;
  if (responses.some(response => response.blocked > 0)) {
    showToast('This site does not let extensions change the sound of this media.', 'warning');
  } else if (responses.some(response => response.waiting)) {
    showToast('Click the page once to apply the volume.', 'info');
  } else {
    showToast('No media is playing yet. The volume applies when it starts.', 'info');
  }
  return true;
}

function showVolumeState() {
  const { checked } = document.getElementById('toggle-volume-booster');
  const slider = document.getElementById('volume-boost-slider');
  slider.disabled = document.getElementById('toggle-volume-booster').disabled;
  document.getElementById('volume-boost-value').textContent = slider.value + '%';
  document.getElementById('volume-booster-status').textContent = checked
    ? `Playing at ${slider.value}% on this page` : siteLevels[VOLUME_SITES_KEY][currentSite()] !== undefined
      ? `Saved for ${currentSite()}. Turn on to use it.` : 'Move the slider to change this page\'s volume (0–300%)';
}

// The volume and speed each site last used. Turning a switch off forgets that site.
const VOLUME_SITES_KEY = 'volumeSites';
const SPEED_SITES_KEY = 'speedSites';
const siteLevels = { [VOLUME_SITES_KEY]: {}, [SPEED_SITES_KEY]: {} };

function currentSite() {
  return WGUrls.web(state.currentUrl)?.hostname;
}

async function rememberLevel(key, level) {
  const site = currentSite();
  if (!site || state.currentTab?.incognito) return;
  // Another WebGrenade view can have saved other sites since this one opened.
  const sites = { ...(await chrome.storage.local.get(key))[key] };
  delete sites[site];
  if (level !== undefined) sites[site] = level;
  siteLevels[key] = Object.fromEntries(Object.entries(sites).slice(-200));
  await chrome.storage.local.set({ [key]: siteLevels[key] });
}

function showSpeedState() {
  const value = Number(document.getElementById('speed-slider').value);
  const site = currentSite();
  document.getElementById('speed-value').textContent = `${value}×`;
  document.getElementById('speed-status').textContent = document.getElementById('toggle-speed').checked
    ? `Playing at ${value}× on this page` : siteLevels[SPEED_SITES_KEY][site] !== undefined
      ? `Saved for ${site}. Turn on to use it.` : 'Move the slider to change the speed (0.25–4×)';
}

function initializeSpeed() {
  const toggle = document.getElementById('toggle-speed');
  const slider = document.getElementById('speed-slider');

  async function apply(enabled) {
    const rate = Number(slider.value);
    showSpeedState();
    const result = await sendMessageToAllFrames(state.currentTab?.id, enabled
      ? { action: 'setSpeed', rate } : { action: 'resetSpeed' });
    toggle.checked = result.success ? enabled : !enabled;
    if (result.success) await rememberLevel(SPEED_SITES_KEY, enabled ? rate : undefined);
    showSpeedState();
    return result;
  }
  function report({ success, responses }, enabled) {
    if (!success) showToast('Could not reach this page. Open WebGrenade from the toolbar and retry.', 'warning');
    else if (!enabled) showToast('Video speed off', 'info');
    else if (!responses.some(response => response.count > 0)) {
      showToast('No media on this page yet. The speed applies when it loads.', 'info');
    } else showToast(`Playing at ${Number(slider.value)}×`, 'success');
  }
  toggle.addEventListener('change', async () => {
    const enabled = toggle.checked;
    report(await apply(enabled), enabled);
  });
  slider.addEventListener('input', showSpeedState);
  slider.addEventListener('change', async () => report(await apply(true), true));
}

function startNotes(name, full) {
  if (name !== 'overview' && name !== 'quicknotes') return;
  notesReady ??= initializeNotes(full ? WGOverview.renderNotes : undefined, full || isSidebarView());
  return notesReady;
}

function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = message;

  container.appendChild(toast);

  WGMotion.play(toast, [{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], 'fast');
  setTimeout(() => {
    const dismissal = WGMotion.play(toast,
      [{ opacity: 1 }, { opacity: 0, transform: 'translateY(-2px)' }], 'fast', 'exit');
    const remove = () => toast.remove();
    if (!dismissal) remove();
    else {
      dismissal.addEventListener('finish', remove, { once: true });
      dismissal.addEventListener('cancel', remove, { once: true });
    }
  }, 3000);
}

function showStatus(elementId, message, type) {
  const statusEl = document.getElementById(elementId);
  if (statusEl) {
    statusEl.textContent = message;
    statusEl.className = `status-message ${type}`;
    statusEl.style.display = 'block';
  }
}

function hideStatus(elementId) {
  const statusEl = document.getElementById(elementId);
  if (statusEl) {
    statusEl.style.display = 'none';
  }
}

// ============================================================================
// SIDEBAR NAVIGATION
// ============================================================================
function initializeUtilitiesButtons() {
  document.getElementById('open-color-studio-btn').addEventListener('click', () => WGDashboard.navigate('color'));
}

function initializeModuleOnce(name) {
  const initialize = moduleInitializers.get(name);
  if (!initialize) return;
  initialize();
  moduleInitializers.delete(name);
}

function showModule(name, { persist = true, initial = false } = {}) {
  const full = isFullViewMode();
  const compactOnly = name === WGRoutes.compactHome.id || name === WGRoutes.compactTools.id;
  if (full ? !WGRoutes.get(name) : name === 'overview' || (!compactOnly && !WGRoutes.get(name))) return;
  const target = document.querySelector(`.module-content[data-module="${name}"]`);
  if (!target || state.activeModule === name) return target;

  initializeModuleOnce(name);
  startNotes(name, full);
  if (name === 'utils' || name === WGRoutes.compactHome.id) updatePageSwitches ??= initializePageSwitches();
  cancelModuleRequests(state.activeModule);
  const previous = document.querySelector('.module-content.active');
  if (previous) {
    WGMotion.cancel(previous);
    previous.classList.remove('active');
    WGMotion.cancel(document.getElementById('wg-focus-material'));
    document.getElementById('focus-progress-ruler').removeAttribute('data-progress-motion');
  }
  state.activeModule = name;

  WGDashboard.show(name);
  if (!full) WGCompact.show(name);
  target.classList.add('active');
  document.getElementById('wg-main').scrollTop = 0;
  setFocusActive?.(name === 'utils' || name === 'overview' || name === WGRoutes.compactHome.id);

  if (persist && !compactOnly) chrome.storage.local.set({ [LAST_ACTIVE_MODULE_KEY]: name }).catch(() => {});

  switch (name) {
    case 'overview':
      WGOverview.initialize();
      break;
    case 'media':
      updatePageControls();
      // wg:only firefox
      updateMediaPanel();
      // wg:end
      sniffPageVideos();
      break;
    case 'link':
      updateLinkPreview();
      break;
    case 'cookies':
      loadCookies();
      break;
    case 'rss':
      showRSSMessage('Select or refresh a saved feed, or add a feed URL.');
      loadSavedFeeds();
      break;
    case 'lyrics':
      detectMediaMetadataForLyrics();
      break;
    case 'utils':
      updatePageControls();
      updateBlockedCountBadge();
      break;
    case 'settings':
      if (!initial) permissionSettingsRefresh?.();
      break;
  }
  if (!initial && previous) {
    const distance = full ? 'shift' : 'compact-shift';
    WGMotion.play(target, [
      { opacity: .86, transform: `translateY(var(--wg-motion-${distance}))` },
      { opacity: 1, transform: 'none' },
    ], full ? 'standard' : 'fast');
  }
  return target;
}

async function sendToPage(tabId, message, frameId = 0) {
  // The browser checks the current host or activeTab grant even if a frame has an old listener.
  if (!await WGAccess.inject(tabId, frameId)) throw new Error('Open a supported webpage and use the toolbar action.');
  return chrome.tabs.sendMessage(tabId, message, { frameId });
}

// ============================================================================
// MODULE 1: MEDIA CENTER
// ============================================================================

function initializeMediaCenter() {
  // wg:only firefox
  document.getElementById('wg-media-provider-settings').addEventListener('click', () =>
    WGDashboard.navigate('settings', 'wg-media-provider'));
  const downloadBtn = document.getElementById('download-btn');
  const formatSelect = document.getElementById('format-select');
  const qualitySelect = document.getElementById('quality-select');

  downloadBtn?.addEventListener('click', downloadVideo);
  document.getElementById('load-media-btn')?.addEventListener('click', fetchVideoInfo);
  document.getElementById('load-thumbnail-btn')?.addEventListener('click', loadMediaThumbnail);

  formatSelect?.addEventListener('change', () => {
    qualitySelect.disabled = formatSelect.value === 'mp3';
  });
  // wg:end
  const boosterToggle = document.getElementById('toggle-volume-booster');
  const boosterSlider = document.getElementById('volume-boost-slider');

  initializeSpeed();
  chrome.storage.local.get(['volumeBoosterLevel', 'volumeLevel', VOLUME_SITES_KEY, SPEED_SITES_KEY]).then(data => {
    for (const key of Object.keys(siteLevels)) siteLevels[key] = { ...data[key] };
    const speed = siteLevels[SPEED_SITES_KEY][currentSite()];
    if (speed && !document.getElementById('toggle-speed').checked) document.getElementById('speed-slider').value = speed;
    showSpeedState();
    if (!boosterToggle.checked) {
      boosterSlider.value = siteLevels[VOLUME_SITES_KEY][currentSite()] ?? data.volumeBoosterLevel ?? data.volumeLevel ?? 100;
    }
    showVolumeState();
  }).catch(() => showToast('Could not read the volume setting', 'error'));

  boosterToggle.addEventListener('change', async () => {
    const enabled = boosterToggle.checked;
    const level = Number(boosterSlider.value);
    const result = await sendMessageToAllFrames(state.currentTab?.id, enabled
      ? { action: 'setVolume', level } : { action: 'resetVolume' });
    if (!result.success) boosterToggle.checked = !enabled;
    showVolumeState();
    if (!result.success) {
      showToast('Could not reach this page. Open WebGrenade from the toolbar and retry.', 'warning');
      return;
    }
    await chrome.storage.local.set({ volumeBoosterEnabled: enabled });
    await rememberLevel(VOLUME_SITES_KEY, enabled ? level : undefined);
    if (!enabled || !showVolumeNotice(result, level)) {
      showToast(`Volume booster ${enabled ? 'on' : 'off'}`, enabled ? 'success' : 'info');
    }
  });

  const applyLevel = async () => {
    showVolumeState();
    const level = Number(boosterSlider.value);
    await chrome.storage.local.set({ volumeBoosterLevel: level });
    const result = await sendMessageToAllFrames(state.currentTab?.id, { action: 'setVolume', level });
    if (result.success) {
      boosterToggle.checked = true;
      await rememberLevel(VOLUME_SITES_KEY, level);
    }
    showVolumeState();
    return result;
  };
  boosterSlider.addEventListener('input', applyLevel);
  boosterSlider.addEventListener('change', async () => {
    showVolumeNotice(await applyLevel(), Number(boosterSlider.value));
  });

  // wg:only firefox
  // Load download history
  loadDownloadHistory();
  // wg:end
}

// v3.2: HTML5 Video Sniffer — ask content script for native <video> sources
async function sniffPageVideos() {
  const section = document.getElementById('native-video-section');
  const listEl = document.getElementById('native-video-list');
  if (!isInjectableUrl(state.currentUrl)) {
    section.style.display = 'none';
    return;
  }

  const source = state.currentUrl;
  section.style.display = 'block';
  showStatus('wg-page-media-status', 'Looking for video sources…', 'info');
  listEl.replaceChildren();

  let response;
  try {
    response = await sendToPage(state.currentTab?.id, { action: 'sniffVideos' });
  } catch {
    if (state.activeModule === 'media' && state.currentUrl === source) {
      showStatus('wg-page-media-status', 'Could not read media from this page. Reopen the toolbar to retry.', 'info');
    }
    return;
  }

  if (state.activeModule !== 'media' || state.currentUrl !== source) return;
  const videos = Array.isArray(response?.videos) ? response.videos : [];

  videos.slice(0, 40).forEach(video => {
    if (!Array.isArray(video?.urls)) return;
    const urls = video.urls.slice(0, 12).map(value => WGUrls.download(value)?.href).filter(Boolean);
    if (!urls.length) return;
    const label = WGExternal.boundedText(video.label, 80) || 'Video';
    const card = document.createElement('div');
    card.className = 'history-item';
    card.style.cssText = 'flex-direction:column;align-items:flex-start;gap:6px;padding:10px;';

    const labelEl = document.createElement('div');
    labelEl.className = 'history-item-title';
    labelEl.textContent = label;
    card.appendChild(labelEl);

    // Show the first URL as a direct link + download button
    const primaryUrl = urls[0];

    const actionsRow = document.createElement('div');
    actionsRow.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;';

    const openBtn = document.createElement('a');
    openBtn.className = 'btn btn-secondary';
    openBtn.style.fontSize = '11px';
    openBtn.href = primaryUrl;
    openBtn.target = '_blank';
    openBtn.rel = 'noopener noreferrer';
    openBtn.textContent = 'Open';

    const dlBtn = document.createElement('a');
    dlBtn.className = 'btn btn-primary';
    dlBtn.style.fontSize = '11px';
    dlBtn.href = primaryUrl;
    dlBtn.referrerPolicy = 'no-referrer';
    dlBtn.download = label.replace(/[^a-z0-9 _-]/gi, '_').trim() || 'video';
    dlBtn.textContent = 'Download';

    actionsRow.appendChild(openBtn);
    actionsRow.appendChild(dlBtn);
    card.appendChild(actionsRow);

    // If there are multiple source URLs, list them
    if (urls.length > 1) {
      urls.slice(1).forEach((u, i) => {
        const extraLink = document.createElement('a');
        extraLink.href = u;
        extraLink.target = '_blank';
        extraLink.rel = 'noopener noreferrer';
        extraLink.className = 'btn-text';
        extraLink.style.fontSize = '10px';
        extraLink.textContent = `Source ${i + 2}: ${new URL(u).pathname.split('/').pop() || 'video'}`;
        card.appendChild(extraLink);
      });
    }

    listEl.appendChild(card);
  });
  if (listEl.childElementCount) hideStatus('wg-page-media-status');
  else showStatus('wg-page-media-status', 'No downloadable video sources found.', 'info');
}

// wg:only firefox
function clearThumbnail() {
  thumbnailRequest.cancel();
  const image = document.getElementById('video-thumbnail');
  image.removeAttribute('src');
  image.hidden = true;
  if (thumbnailObjectUrl) URL.revokeObjectURL(thumbnailObjectUrl);
  thumbnailObjectUrl = undefined;
}

function updateMediaPanel() {
  const button = document.getElementById('load-media-btn');
  const disclosure = document.getElementById('media-provider-disclosure');
  const videoId = WGUrls.youtubeVideo(state.currentUrl);
  state.videoData = null;
  clearThumbnail();
  document.getElementById('video-info').style.display = 'none';
  document.getElementById('download-controls').style.display = 'none';
  button.hidden = disclosure.hidden = !videoId || !state.apiConfig;
  document.getElementById('wg-media-provider-settings').hidden = !videoId || Boolean(state.apiConfig);
  if (!videoId) {
    showStatus('media-status', WGUrls.web(state.currentUrl) ?
      'Provider downloads require a supported YouTube video.' : 'Open the toolbar on a web page to use page media.', 'info');
  } else if (!state.apiConfig) {
    showStatus('media-status', 'Configure a RapidAPI provider in Settings.', 'warning');
  } else {
    disclosure.textContent = `Send the video ID and your API key to ${state.apiConfig.apiHost}.`;
    hideStatus('media-status');
  }
}

async function fetchVideoInfo() {
  const videoId = WGUrls.youtubeVideo(state.currentUrl);
  if (!videoId || !state.apiConfig) return;
  const config = state.apiConfig;
  const signal = mediaRequest.start();
  const granted = requestFeatureAccess('media', config);
  updateMediaPanel();
  showStatus('media-status', 'Loading video info…', 'info');
  try {
    if (!await granted) throw new WGExternal.ServiceError('ACCESS_REQUIRED');
    if (signal.aborted) return;
    const data = await WGExternal.media(config, videoId, signal, ['media', config]);
    if (signal.aborted) return;
    state.videoData = data;
    displayVideoInfo(data);
    hideStatus('media-status');
  } catch (error) {
    if (!signal.aborted) showStatus('media-status', WGExternal.message(error), 'error');
  }
}

function displayVideoInfo(data) {
  document.getElementById('video-title').textContent = data.title;
  document.getElementById('video-url').textContent = state.currentUrl;
  const preview = document.getElementById('load-thumbnail-btn');
  const thumbnail = WGUrls.thumbnail(data.thumbnail);
  preview.hidden = !thumbnail;
  preview.textContent = thumbnail ? `Load thumbnail from ${thumbnail.host}` : '';
  const format = document.getElementById('format-select');
  format.options[0].disabled = data.formats.length === 0;
  format.options[1].disabled = data.audioFormats.length === 0;
  format.value = data.formats.length ? 'mp4' : 'mp3';
  document.getElementById('quality-select').disabled = format.value === 'mp3';
  document.getElementById('video-info').style.display = 'block';
  document.getElementById('download-controls').style.display = 'block';
}

async function loadMediaThumbnail() {
  const target = WGUrls.thumbnail(state.videoData?.thumbnail);
  if (!target) return;
  clearThumbnail();
  const signal = thumbnailRequest.start();
  try {
    if (!await requestFeatureAccess('thumbnail', target.href)) throw new WGExternal.ServiceError('ACCESS_REQUIRED');
    if (signal.aborted) return;
    const blob = await WGExternal.request(target.href, WGUrls.thumbnail, {
      access: ['thumbnail', target.href], signal, timeout: 8000, maxBytes: 1024 * 1024, format: 'image'
    });
    if (signal.aborted) return;
    thumbnailObjectUrl = URL.createObjectURL(blob);
    const image = document.getElementById('video-thumbnail');
    image.src = thumbnailObjectUrl;
    image.hidden = false;
  } catch (error) {
    if (!signal.aborted) showToast(WGExternal.message(error), 'error');
  }
}

async function downloadVideo() {
  const format = document.getElementById('format-select').value;
  const quality = document.getElementById('quality-select').value;
  const data = state.videoData;
  if (!data) {
    showToast('No video data available', 'error');
    return;
  }

  const entry = format === 'mp4'
    ? data.formats.find(item => item.qualityLabel === quality) || data.formats[0]
    : data.audioFormats[0];
  const url = WGUrls.download(entry?.url);
  if (!url) {
    showToast('Download URL not available', 'error');
    return;
  }

  try {
    await chrome.tabs.create({ url: url.href, active: false });
    await addToDownloadHistory({
      title: data.title,
      url: state.currentUrl,
      format,
      quality: format === 'mp4' ? quality : 'Audio',
      timestamp: Date.now()
    });
    showToast('Download started!', 'success');
    loadDownloadHistory();
  } catch {
    showToast('Could not open the download.', 'error');
  }
}

async function loadDownloadHistory() {
  const { downloadHistory = [] } = await chrome.storage.local.get('downloadHistory');
  const historyList = document.getElementById('download-history-list');

  if (!historyList) return;

  historyList.textContent = '';

  if (downloadHistory.length === 0) {
    const emptyDiv = document.createElement('div');
    emptyDiv.className = 'empty-state';
    emptyDiv.textContent = 'No downloads yet';
    historyList.appendChild(emptyDiv);
    return;
  }

  const items = downloadHistory.slice(-5).reverse();

  items.forEach(item => {
    const historyItem = document.createElement('div');
    historyItem.className = 'history-item';

    const content = document.createElement('div');
    content.className = 'history-item-content';

    const title = document.createElement('div');
    title.className = 'history-item-title';
    title.textContent = item.title;

    const meta = document.createElement('div');
    meta.className = 'history-item-meta';
    meta.textContent = `${item.format.toUpperCase()} • ${item.quality} • ${formatDate(item.timestamp)}`;

    content.appendChild(title);
    content.appendChild(meta);
    historyItem.appendChild(content);
    historyList.appendChild(historyItem);
  });
}

async function addToDownloadHistory(item) {
  const { downloadHistory = [] } = await chrome.storage.local.get('downloadHistory');
  downloadHistory.push(item);
  await chrome.storage.local.set({ downloadHistory });
}
// wg:end

// ============================================================================
// MODULE 2: LINK STATION
// ============================================================================

function initializeLinkStation() {
  const shortenBtn = document.getElementById('shorten-btn');
  const copyBtn = document.getElementById('copy-short-url-btn');
  const downloadQRBtn = document.getElementById('download-qr-btn');
  const apiSelect = document.getElementById('shortener-api');
  const clearHistoryBtn = document.getElementById('clear-link-history-btn');

  shortenBtn?.addEventListener('click', shortenUrl);
  document.getElementById('clean-link-btn').addEventListener('click', copyCleanLink);
  apiSelect?.addEventListener('change', resetShortenedUrl);
  document.getElementById('current-url')?.addEventListener('input', resetShortenedUrl);
  copyBtn?.addEventListener('click', () => {
    const url = WGUrls.shortened(document.getElementById('shortened-url').value, apiSelect.value);
    if (url) copyLink(url.href);
  });
  downloadQRBtn?.addEventListener('click', downloadQRCode);
  clearHistoryBtn?.addEventListener('click', clearLinkHistory);

  // Event delegation for link history actions
  const historyList = document.getElementById('link-history-list');
  historyList?.addEventListener('click', (e) => {
    const copyBtn = e.target.closest('.link-copy-btn');
    const deleteBtn = e.target.closest('.link-delete-btn');

    if (copyBtn) {
      const url = WGUrls.shortened(copyBtn.dataset.url);
      if (url) copyLink(url.href);
    } else if (deleteBtn) {
      const index = parseInt(deleteBtn.dataset.index);
      deleteLinkHistoryItem(index);
    }
  });

  loadLinkHistory();
}

async function copyCleanLink() {
  const input = document.getElementById('current-url');
  const link = WGUrls.clean(input.value.trim());
  if (!link) {
    showToast('Enter an HTTP or HTTPS URL.', 'warning');
    return;
  }
  if (input.value !== link.href) {
    input.value = link.href;
    resetShortenedUrl();
  }
  if (!await copyToClipboard(link.href)) showToast('Clipboard unavailable.', 'error');
  else if (!link.removed) showToast('Link copied. It had no tracking parameters.', 'success');
  else showToast(`Clean link copied. Removed ${link.removed} tracking ${link.removed === 1 ? 'parameter' : 'parameters'}.`, 'success');
}

async function copyLink(url) {
  const copied = await copyToClipboard(url);
  showToast(copied ? 'Link copied.' : 'Clipboard unavailable.', copied ? 'success' : 'error');
}

function resetShortenedUrl() {
  shortenRequest.cancel();
  document.getElementById('shortened-url').value = '';
  document.getElementById('shortened-section').style.display = 'none';
  updateLinkPreview();
}

function updateLinkPreview() {
  const provider = document.getElementById('shortener-api').value;
  const origin = WGUrls.shortenerOrigins[provider];
  const host = origin ? new URL(origin).hostname : '';
  document.getElementById('shortener-disclosure').textContent =
    host ? `Shorten sends the full URL, including query and fragment, to ${host}.` : '';
  const short = WGUrls.shortened(document.getElementById('shortened-url').value, provider);
  generateQRCode(short?.href || document.getElementById('current-url').value);
}

async function shortenUrl() {
  const input = document.getElementById('current-url').value.trim();
  const url = WGUrls.shortSource(input);
  const provider = document.getElementById('shortener-api').value;
  if (!url) {
    showToast('Enter an HTTP or HTTPS URL up to 2,048 characters without credentials.', 'warning');
    return;
  }

  const signal = shortenRequest.start();
  try {
    if (!await requestFeatureAccess('shorten', provider)) throw new WGExternal.ServiceError('ACCESS_REQUIRED');
    if (signal.aborted) return;
    const shortUrl = await WGExternal.shorten(provider, url.href, signal, ['shorten', provider]);
    if (signal.aborted) return;
    document.getElementById('shortened-url').value = shortUrl;
    document.getElementById('shortened-section').style.display = 'block';
    generateQRCode(shortUrl);
    await addToLinkHistory({ original: url.href, shortened: shortUrl, timestamp: Date.now() });
    if (signal.aborted) return;
    showToast('Short link created', 'success');
    loadLinkHistory();
  } catch (error) {
    if (signal.aborted) return;
    const other = provider === 'isgd' ? 'TinyURL' : 'is.gd';
    showToast(error?.code === 'NETWORK_ERROR' ? `Could not reach this service. Try ${other}.` : WGExternal.message(error), 'error');
  }
}

function generateQRCode(text) {
  const container = document.getElementById('qr-container');
  const download = document.getElementById('download-qr-btn');
  container.textContent = '';
  download.style.display = 'none';
  if (!text) {
    container.textContent = 'Enter text or a URL to generate a QR code.';
    return;
  }
  try {
    const code = WGQR.render(text);
    container.append(code);
    WGMotion.play(code, [{ opacity: .65 }, { opacity: 1 }], 'fast');
    download.style.display = 'block';
  } catch (error) {
    container.textContent = error instanceof WGQR.InputError ? error.message : 'Could not generate a QR code.';
  }
}

function downloadQRCode() {
  const canvas = document.querySelector('#qr-container canvas');
  if (!canvas) return;
  try {
    const link = document.createElement('a');
    link.href = canvas.toDataURL('image/png');
    link.download = 'qrcode.png';
    link.click();
  } catch {
    showToast('Could not download the QR code.', 'error');
  }
}

async function loadLinkHistory() {
  const { linkHistory = [] } = await chrome.storage.local.get('linkHistory');
  const historyList = document.getElementById('link-history-list');

  if (!historyList) return;

  historyList.textContent = '';

  const history = Array.isArray(linkHistory) ? linkHistory : [];
  const items = history.flatMap((item, index) => {
    const url = WGUrls.shortened(item?.shortened);
    return url ? [{ item, index, url }] : [];
  }).slice(-5).reverse();
  if (!items.length) {
    const emptyDiv = document.createElement('div');
    emptyDiv.className = 'empty-state';
    emptyDiv.textContent = 'No shortened links yet';
    historyList.appendChild(emptyDiv);
    return;
  }

  items.forEach(({ item, index, url: safeUrl }) => {
    const historyItem = document.createElement('div');
    historyItem.className = 'history-item';

    const content = document.createElement('div');
    content.className = 'history-item-content';

    const title = document.createElement('div');
    title.className = 'history-item-title';
    title.textContent = safeUrl.href;

    const meta = document.createElement('div');
    meta.className = 'history-item-meta';
    meta.textContent = formatDate(item.timestamp);

    content.appendChild(title);
    content.appendChild(meta);

    const actions = document.createElement('div');
    actions.className = 'history-item-actions';

    // Copy button
    const copyBtn = document.createElement('button');
    copyBtn.className = 'btn btn-icon link-copy-btn';
    copyBtn.setAttribute('data-url', safeUrl.href);
    copyBtn.setAttribute('aria-label', `Copy ${safeUrl.href}`);
    copyBtn.appendChild(createCopyIconSVG());

    // Delete button
    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'btn btn-icon btn-danger link-delete-btn';
    deleteBtn.setAttribute('data-index', String(index));
    deleteBtn.setAttribute('title', 'Delete');
    deleteBtn.setAttribute('aria-label', `Delete ${safeUrl.href}`);
    deleteBtn.appendChild(createDeleteIconSVG());

    actions.appendChild(copyBtn);
    actions.appendChild(deleteBtn);

    historyItem.appendChild(content);
    historyItem.appendChild(actions);
    historyList.appendChild(historyItem);
  });
}

async function addToLinkHistory(item) {
  const { linkHistory = [] } = await chrome.storage.local.get('linkHistory');
  const existing = Array.isArray(linkHistory) ? linkHistory : [];
  await chrome.storage.local.set({ linkHistory: [...existing, item] });
}

async function deleteLinkHistoryItem(index) {
  const { linkHistory = [] } = await chrome.storage.local.get('linkHistory');
  if (!Array.isArray(linkHistory) || !Number.isInteger(index) || index < 0 || index >= linkHistory.length) return;
  linkHistory.splice(index, 1);
  await chrome.storage.local.set({ linkHistory });
  loadLinkHistory();
  showToast('Link removed', 'success');
}

async function clearLinkHistory() {
  if (confirm('Clear all link history?')) {
    await chrome.storage.local.set({ linkHistory: [] });
    loadLinkHistory();
    showToast('History cleared', 'success');
  }
}

// ============================================================================
// MODULE 3: COLOR STUDIO
// ============================================================================

function initializeColorStudio() {
  const eyedropperBtn = document.getElementById('eyedropper-btn');
  const clearHistoryBtn = document.getElementById('clear-color-history-btn');
if (window.EyeDropper) {
    // Chrome / Chromium — use the native EyeDropper API
    eyedropperBtn?.addEventListener('click', pickColorNative);
  } else {
    // Firefox samples a local capture of the selected tab.
    eyedropperBtn?.addEventListener('click', pickColorPolyfill);
  }

  clearHistoryBtn?.addEventListener('click', clearColorHistory);

  // Copy Palette button
  const copyPaletteBtn = document.getElementById('copy-palette-btn');
  copyPaletteBtn?.addEventListener('click', async () => {
    const { colorHistory = [] } = await chrome.storage.local.get('colorHistory');
    if (colorHistory.length === 0) {
      showToast('No colors in palette yet', 'warning');
      return;
    }
    const csv = colorHistory.join(', ');
    try {
      await navigator.clipboard.writeText(csv);
      showToast(`${colorHistory.length} color${colorHistory.length === 1 ? '' : 's'} copied`, 'success');
    } catch {
      showToast('Clipboard access denied', 'error');
    }
  });

  // Event delegation for color history grid
  const colorGrid = document.getElementById('color-history-grid');
  colorGrid?.addEventListener('click', (e) => {
    const colorItem = e.target.closest('.color-history-item');
    if (colorItem) copyPaletteSwatch(colorItem.dataset.color);
  });

  loadColorHistory();
}

async function copyPaletteSwatch(color) {
  const copied = await copyToClipboard(color);
  showToast(copied ? 'Color copied.' : 'Clipboard unavailable.', copied ? 'success' : 'error');
}

// Native EyeDropper (Chrome / Chromium)
async function pickColorNative() {
  try {
    const eyeDropper = new EyeDropper();
    const result = await eyeDropper.open();
    const color = result.sRGBHex;

    document.getElementById('color-preview').style.backgroundColor = color;
    document.getElementById('color-hex').value = color;
    document.getElementById('color-rgb').value = hexToRgb(color);

    await addToColorHistory(color);
    await copyToClipboard(color);
    showToast(`Color picked: ${color}`, 'success');
    loadColorHistory();

  } catch (error) {
    if (error.name !== 'AbortError') {
      console.error('Color picker error:', error);
      showToast('Failed to pick color', 'error');
    }
  }
}

// The background verifies the selected tab and stores the result if the toolbar popup closes.
async function pickColorPolyfill() {
  if (!isInjectableUrl(state.currentUrl) || !state.currentTab) {
    showToast('Cannot inject eyedropper on this page', 'warning');
    return;
  }
  try {
    showToast('Click any pixel on the page. Press Esc to cancel.', 'info');
    const result = await chrome.runtime.sendMessage({ action: 'captureTab', tabId: state.currentTab.id });
    if (!result?.success) throw new Error(result?.error || 'Color picker unavailable.');
    if (!result.color) return;
    document.getElementById('color-preview').style.backgroundColor = result.color;
    document.getElementById('color-hex').value = result.color;
    document.getElementById('color-rgb').value = hexToRgb(result.color);
    await copyToClipboard(result.color);
    showToast(`Color picked: ${result.color}`, 'success');
    await loadColorHistory();
  } catch {
    showToast('Color picker unavailable', 'error');
  }
}

async function loadColorHistory() {
  const { colorHistory = [] } = await chrome.storage.local.get('colorHistory');
  const grid = document.getElementById('color-history-grid');

  if (!grid) return;

  grid.textContent = '';

  if (colorHistory.length === 0) {
    const emptyDiv = document.createElement('div');
    emptyDiv.className = 'empty-state';
    emptyDiv.textContent = 'No colors picked yet';
    grid.appendChild(emptyDiv);
    return;
  }

  const colors = colorHistory.slice(-10).reverse();

  colors.forEach(color => {
    const colorItem = document.createElement('button');
    colorItem.type = 'button';
    colorItem.className = 'color-history-item';
    colorItem.style.backgroundColor = color;
    colorItem.setAttribute('data-color', color);
    colorItem.title = color;
    colorItem.setAttribute('aria-label', `Copy ${color}`);
    grid.appendChild(colorItem);
  });
}

async function addToColorHistory(color) {
  const { colorHistory = [] } = await chrome.storage.local.get('colorHistory');
  // Avoid duplicates
  if (!colorHistory.includes(color)) {
    colorHistory.push(color);
  }
  await chrome.storage.local.set({ colorHistory });
}

async function clearColorHistory() {
  if (confirm('Clear all color history?')) {
    await chrome.storage.local.set({ colorHistory: [] });
    loadColorHistory();
    showToast('History cleared', 'success');
  }
}

// ============================================================================
// MODULE 4: SECURITY HUB (Password Generator)
// ============================================================================

const passwordRulesKey = 'securityHubRules';
const passwordSets = [
  ['Uppercase', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'],
  ['Lowercase', 'abcdefghijklmnopqrstuvwxyz'],
  ['Numbers', '0123456789'],
  ['Symbols', '!@#$%^&*()_+-=[]{}|;:,.<>?']
].map(([name, chars]) => ({ chars, include: `include${name}`, minimum: `min${name}`,
  toggle: `include-${name.toLowerCase()}`, field: `rule-min-${name.toLowerCase()}` }));

function boundedInteger(value, min, max) {
  const number = Number.parseInt(value, 10);
  return Number.isNaN(number) ? min : Math.max(min, Math.min(max, number));
}

function readPasswordRules() {
  const rules = { length: boundedInteger(document.getElementById('password-length').value, 8, 64) };
  for (const set of passwordSets) {
    rules[set.include] = document.getElementById(set.toggle).checked;
    rules[set.minimum] = boundedInteger(document.getElementById(set.field).value, 0, 64);
  }
  return rules;
}

function initializeSecurityHub() {
  const copyBtn = document.getElementById('copy-password-btn');
  const lengthSlider = document.getElementById('password-length');
  const lengthValue = document.getElementById('password-length-value');
  let changed = false;

  generatePassword();
  showLegacyPasswords().catch(() => showToast('Could not read saved passwords', 'error'));

  document.getElementById('generate-password-btn').addEventListener('click', generatePassword);
  copyBtn?.addEventListener('click', async () => {
    const password = document.getElementById('generated-password').value;
    if (password) {
      const copied = await copyToClipboard(password);
      showToast(copied ? 'Password copied.' : 'Clipboard unavailable.', copied ? 'success' : 'error');
    }
  });

  const update = () => {
    changed = true;
    lengthValue.textContent = lengthSlider.value;
    generatePassword();
    chrome.storage.local.set({ [passwordRulesKey]: readPasswordRules() })
      .catch(() => showToast('Could not save password settings', 'error'));
  };
  lengthSlider.addEventListener('input', update);
  for (const set of passwordSets) {
    document.getElementById(set.toggle).addEventListener('change', update);
    document.getElementById(set.field).addEventListener('input', update);
  }

  chrome.storage.local.get(passwordRulesKey).then(({ [passwordRulesKey]: saved }) => {
    if (changed || !saved || typeof saved !== 'object') return;
    lengthSlider.value = boundedInteger(saved.length ?? 16, 8, 64);
    lengthValue.textContent = lengthSlider.value;
    for (const set of passwordSets) {
      document.getElementById(set.toggle).checked = saved[set.include] !== false;
      document.getElementById(set.field).value = boundedInteger(saved[set.minimum], 0, 64);
    }
    generatePassword();
  }).catch(() => showToast('Could not read password settings', 'error'));
}

// Published versions through 4.2.0 saved generated passwords. Keep them reachable until the user deletes them.
async function showLegacyPasswords() {
  const key = 'securityHubPasswordHistory';
  const section = document.getElementById('legacy-passwords');
  const { [key]: saved } = await chrome.storage.local.get(key);
  const passwords = (Array.isArray(saved) ? saved : []).map(item => item?.password)
    .filter(password => typeof password === 'string' && password);
  section.hidden = !passwords.length;
  if (!passwords.length) return;

  document.getElementById('legacy-passwords-list').replaceChildren(...passwords.map(password => {
    const row = document.createElement('li');
    const text = document.createElement('code');
    text.textContent = password;
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'btn-text';
    copy.textContent = 'Copy';
    copy.setAttribute('aria-label', `Copy ${password}`);
    copy.addEventListener('click', async () => {
      const copied = await copyToClipboard(password);
      showToast(copied ? 'Password copied.' : 'Clipboard unavailable.', copied ? 'success' : 'error');
    });
    row.append(text, copy);
    return row;
  }));
  document.getElementById('legacy-passwords-clear').onclick = async () => {
    if (!confirm('Delete the passwords saved by the earlier version?')) return;
    try {
      await chrome.storage.local.remove(key);
    } catch {
      showToast('Could not delete saved passwords', 'error');
      return;
    }
    section.hidden = true;
    document.getElementById('generate-password-btn').focus();
    showToast('Saved passwords deleted', 'success');
  };
}

function generatePassword() {
  const rules = readPasswordRules();
  const output = document.getElementById('generated-password');
  const status = document.getElementById('password-rule-status');
  const sets = passwordSets.filter(set => rules[set.include]);
  const required = sets.reduce((sum, set) => sum + rules[set.minimum], 0);
  status.textContent = !sets.length ? 'Select at least one character type.'
    : required > rules.length ? `The minimums need ${required} characters. Increase the length or lower a minimum.` : '';
  if (status.textContent) {
    output.value = '';
    updateStrengthMeter(0, 'none');
    return;
  }

  const random = max => crypto.getRandomValues(new Uint32Array(1))[0] % max;
  const charset = sets.map(set => set.chars).join('');
  const characters = sets.flatMap(set => Array.from({ length: rules[set.minimum] }, () => set.chars[random(set.chars.length)]));
  while (characters.length < rules.length) characters.push(charset[random(charset.length)]);
  for (let index = characters.length - 1; index > 0; index--) {
    const other = random(index + 1);
    [characters[index], characters[other]] = [characters[other], characters[index]];
  }
  output.value = characters.join('');

  // Calculate and display strength
  const strength = calculatePasswordStrength(output.value, charset.length);
  updateStrengthMeter(strength.score, strength.label);
}

function calculatePasswordStrength(password, charsetSize) {
  // Calculate entropy: log2(charsetSize^length)
  const entropy = password.length * Math.log2(charsetSize);

  let score = 0;
  let label = 'weak';

  if (entropy < 40) {
    score = 25;
    label = 'weak';
  } else if (entropy < 60) {
    score = 50;
    label = 'fair';
  } else if (entropy < 80) {
    score = 75;
    label = 'good';
  } else {
    score = 100;
    label = 'strong';
  }

  return { score, label, entropy };
}

function updateStrengthMeter(score, label) {
  const strengthBar = document.getElementById('strength-bar');
  const strengthText = document.getElementById('strength-text');

  strengthBar.className = `strength-bar ${label}`;
  strengthText.className = `strength-text ${label}`;
  strengthText.textContent = label === 'none' ? '-' : label.toUpperCase();
}

// ============================================================================
// MODULE 5: COOKIE MANAGER (Professional Edition)
// ============================================================================

let currentCookies = [];
let editingCookie = null;
// Set while the form shows a formatted version of a stored value.
let cookieView = null;

function cookieDateTime(seconds) {
  const date = new Date(seconds * 1000);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function readCookieValue() {
  const text = document.getElementById('edit-cookie-value').value;
  if (!cookieView) return text;
  return text === cookieView.text ? cookieView.source : cookieView.encode(text);
}

function showCookieForm(title) {
  document.getElementById('cookie-form-title').textContent = title;
  document.getElementById('cookie-edit-form').style.display = 'block';
  document.getElementById('edit-cookie-name').focus();
}
let cookieRead = 0;

function initializeCookieManager() {
  const accessButton = document.getElementById('cookie-access-btn');
  accessButton.addEventListener('click', async () => {
    if (!await requestFeatureAccess('cookies', state.currentUrl)) {
      document.getElementById('cookie-access-status').textContent = 'Cookie access was declined or is unavailable on this site.';
      return;
    }
    await loadCookies();
  });
  const searchInput = document.getElementById('cookie-search');
  const addBtn = document.getElementById('add-cookie-btn');
  const deleteAllBtn = document.getElementById('delete-all-cookies-btn');
  const exportBtn = document.getElementById('export-cookies-btn');
  const importBtn = document.getElementById('import-cookies-btn');
  const saveCookieBtn = document.getElementById('save-cookie-btn');
  const cancelEditBtn = document.getElementById('cancel-edit-cookie-btn');
  const formatBtn = document.getElementById('format-cookie-value-btn');
  const sessionCheckbox = document.getElementById('edit-cookie-session');
  const confirmImportBtn = document.getElementById('confirm-import-btn');
  const closeImportBtnX = document.getElementById('close-import-modal-x');
  const cancelImportBtn = document.getElementById('cancel-import-btn');

  searchInput?.addEventListener('input', (e) => {
    filterCookies(e.target.value);
  });

  addBtn?.addEventListener('click', showAddCookieForm);
  deleteAllBtn?.addEventListener('click', deleteAllCookies);
  exportBtn?.addEventListener('click', exportCookiesToJSON);
  document.getElementById('export-curl-btn').addEventListener('click', exportCookiesAsCurl);
  importBtn?.addEventListener('click', openImportModal);
  saveCookieBtn?.addEventListener('click', saveCookie);
  cancelEditBtn?.addEventListener('click', cancelEdit);
  formatBtn?.addEventListener('click', formatCookieValue);
  confirmImportBtn?.addEventListener('click', importCookiesFromJSON);
  closeImportBtnX?.addEventListener('click', closeImportModal);
  cancelImportBtn?.addEventListener('click', closeImportModal);

  // Event delegation for cookie list actions
  const cookieList = document.getElementById('cookie-list');
  cookieList?.addEventListener('click', (e) => {
    const editBtn = e.target.closest('.cookie-edit-btn');
    const deleteBtn = e.target.closest('.cookie-delete-btn');

    if (editBtn) {
      const index = parseInt(editBtn.dataset.index);
      editCookie(index);
    } else if (deleteBtn) {
      const index = parseInt(deleteBtn.dataset.index);
      deleteCookie(index);
    }
  });

  // Toggle expiry date picker based on session checkbox
  sessionCheckbox?.addEventListener('change', (e) => {
    const expiryGroup = document.getElementById('cookie-expiry-group');
    if (expiryGroup) {
      expiryGroup.style.display = e.target.checked ? 'none' : 'block';
    }
  });
}

async function loadCookies() {
  const read = ++cookieRead;
  const site = WGUrls.feed(state.currentUrl);
  const status = document.getElementById('cookie-access-status');
  const access = document.getElementById('cookie-access-btn');
  const controls = document.getElementById('cookie-controls');
  document.getElementById('cookie-domain-display').textContent = site?.hostname ?? 'current site';
  const granted = Boolean(site && await WGAccess.contains('cookies', site.href));
  if (read !== cookieRead) return;
  controls.hidden = !granted;
  access.hidden = !site || granted;
  if (!granted) {
    currentCookies = [];
    document.getElementById('edit-cookie-value').value = '';
    document.getElementById('import-json-textarea').value = '';
    document.getElementById('cookie-list').replaceChildren();
    cancelEdit();
    closeImportModal();
    status.textContent = site ? 'Allow access to view or edit cookies for this site.' : 'Open an HTTP or HTTPS page to manage cookies.';
    return;
  }
  status.textContent = '';
  try {
    const response = await chrome.runtime.sendMessage({ action: 'getCookies', url: site.href });
    if (read !== cookieRead) return;
    if (!Array.isArray(response?.cookies)) {
      if (!await WGAccess.contains('cookies', site.href)) {
        if (read === cookieRead) await loadCookies();
        return;
      }
      throw new Error('Cookie load failed');
    }
    currentCookies = response.cookies;
    filterCookies(document.getElementById('cookie-search').value);
  } catch {
    if (read === cookieRead) status.textContent = 'Could not load cookies for this page.';
  }
}

function displayCookies(cookies) {
  const cookieList = document.getElementById('cookie-list');

  if (!cookieList) return;

  cookieList.textContent = '';

  if (cookies.length === 0) {
    const emptyDiv = document.createElement('div');
    emptyDiv.className = 'empty-state';
    emptyDiv.textContent = 'No cookies found';
    cookieList.appendChild(emptyDiv);
    return;
  }

  cookies.forEach(cookie => {
    const index = currentCookies.indexOf(cookie);
    const cookieItem = document.createElement('div');
    cookieItem.className = 'cookie-item';

    const header = document.createElement('div');
    header.className = 'cookie-item-header';

    const name = document.createElement('div');
    name.className = 'cookie-item-name';
    name.textContent = cookie.name;

    const actions = document.createElement('div');
    actions.className = 'cookie-item-actions';

    // Edit button
    const editBtn = document.createElement('button');
    editBtn.className = 'btn btn-icon cookie-edit-btn';
    editBtn.setAttribute('data-index', String(index));
    editBtn.setAttribute('title', 'Edit');
    editBtn.setAttribute('aria-label', `Edit ${cookie.name}`);
    editBtn.appendChild(createEditIconSVG());

    // Delete button
    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'btn btn-icon btn-danger cookie-delete-btn';
    deleteBtn.setAttribute('data-index', String(index));
    deleteBtn.setAttribute('title', 'Delete');
    deleteBtn.setAttribute('aria-label', `Delete ${cookie.name}`);
    deleteBtn.appendChild(createCloseIconSVG());

    actions.appendChild(editBtn);
    actions.appendChild(deleteBtn);

    header.appendChild(name);
    header.appendChild(actions);

    const value = document.createElement('div');
    value.className = 'cookie-item-value';
    value.textContent = cookie.value;

    const meta = document.createElement('div');
    meta.className = 'cookie-item-meta';
    let metaText = `${cookie.domain} • ${cookie.path}`;
    if (cookie.secure) metaText += ' · Secure';
    if (cookie.httpOnly) metaText += ' · HttpOnly';
    meta.textContent = metaText;

    cookieItem.appendChild(header);
    cookieItem.appendChild(value);
    cookieItem.appendChild(meta);
    cookieList.appendChild(cookieItem);
  });
}

function filterCookies(query) {
  const lowerQuery = query.toLowerCase();
  const filtered = currentCookies.filter(cookie =>
    cookie.name.toLowerCase().includes(lowerQuery) ||
    cookie.domain.toLowerCase().includes(lowerQuery)
  );
  displayCookies(filtered);
}

// Export Cookies to JSON
async function exportCookiesToJSON() {
  try {
    const response = await chrome.runtime.sendMessage({
      action: 'getCookies',
      url: state.currentUrl
    });

    if (!Array.isArray(response?.cookies)) throw new Error('Cookie export failed');
    const cookies = response.cookies;

    if (cookies.length === 0) {
      showToast('No cookies to export', 'warning');
      return;
    }

    // Create clean export format
    const exportData = cookies.map(c => ({
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: c.path,
      secure: c.secure,
      httpOnly: c.httpOnly,
      sameSite: c.sameSite,
      expirationDate: c.expirationDate
    }));

    const jsonString = JSON.stringify(exportData, null, 2);
    if (!await copyToClipboard(jsonString)) throw new Error('Clipboard unavailable');
    showToast(`${cookies.length} cookie${cookies.length === 1 ? '' : 's'} copied as JSON`, 'success');

  } catch {
    showToast('Failed to export cookies', 'error');
  }
}

// The command holds site-controlled text, so every value is a single-quoted POSIX shell word.
async function exportCookiesAsCurl() {
  try {
    const response = await chrome.runtime.sendMessage({ action: 'getCookies', url: state.currentUrl });
    if (!Array.isArray(response?.cookies)) throw new Error('Cookie export failed');
    if (!response.cookies.length) {
      showToast('No cookies to export', 'warning');
      return;
    }
    const quote = text => `'${text.replaceAll("'", "'\\''")}'`;
    const header = response.cookies.map(cookie => `${cookie.name}=${cookie.value}`).join('; ');
    const command = `curl -H ${quote(`Cookie: ${header}`)} ${quote(new URL(state.currentUrl).origin)}`;
    if (!await copyToClipboard(command)) throw new Error('Clipboard unavailable');
    showToast('cURL command copied. It contains your cookies.', 'success');
  } catch {
    showToast('Failed to build the cURL command', 'error');
  }
}

// Open Import Modal
function openImportModal() {
  const modal = document.getElementById('import-modal');
  document.getElementById('import-json-textarea').value = '';
  openModuleDialog(modal);
}

function closeImportModal() {
  WGMotion.dialogClose(document.getElementById('import-modal'));
}

function openModuleDialog(dialog) {
  if (dialog.open) return;
  dialog.onclick = event => {
    if (event.target === dialog) WGMotion.dialogClose(dialog);
  };
  dialog.oncancel = event => {
    event.preventDefault();
    WGMotion.dialogClose(dialog);
  };
  WGMotion.dialogOpen(dialog);
}

// Import Cookies from JSON
async function importCookiesFromJSON() {
  const textarea = document.getElementById('import-json-textarea');
  const jsonText = textarea.value.trim();

  if (!jsonText) {
    showToast('Please paste JSON data', 'warning');
    return;
  }

  try {
    const cookies = JSON.parse(jsonText);

    if (!Array.isArray(cookies)) {
      throw new Error('JSON must be an array of cookies');
    }

    let imported = 0;
    let errors = 0;

    for (const cookie of cookies) {
      try {
        const cookieData = {
          name: cookie.name,
          value: cookie.value,
          domain: cookie.domain || new URL(state.currentUrl).hostname,
          path: cookie.path || '/',
          secure: cookie.secure || false,
          httpOnly: cookie.httpOnly || false,
          sameSite: cookie.sameSite || 'lax',
          url: state.currentUrl
        };

        if (cookie.expirationDate) {
          cookieData.expirationDate = cookie.expirationDate;
        }

        const result = await chrome.runtime.sendMessage({ action: 'setCookie', cookie: cookieData });
        if (!result?.success) throw new Error('Cookie import failed');
        imported++;
      } catch {
        errors++;
      }
    }

    closeImportModal();
    showToast(`Imported ${imported} cookie${imported === 1 ? '' : 's'}${errors > 0 ? ` (${errors} failed)` : ''}`, 'success');
    loadCookies();

  } catch {
    showToast('Invalid JSON format', 'error');
  }
}

// Format Cookie Value (prettify JSON or decode URI)
function formatCookieValue() {
  const textarea = document.getElementById('edit-cookie-value');
  const value = textarea.value;
  const source = readCookieValue();
  const encode = cookieView?.encode ?? (text => text);
  const show = (text, reverse) => {
    textarea.value = text;
    // Read the text back because a textarea normalizes line endings.
    cookieView = { source, text: textarea.value, encode: edited => encode(reverse(edited)) };
  };

  try {
    const parsed = JSON.parse(value);
    if (parsed === null || typeof parsed !== 'object') throw new TypeError('Not structured JSON');
    show(JSON.stringify(parsed, null, 2), edited => {
      try { return JSON.stringify(JSON.parse(edited)); } catch { return edited; }
    });
    showToast('Formatted as JSON', 'success');
  } catch {
    try {
      const decoded = decodeURIComponent(value);
      if (decoded !== value) {
        show(decoded, encodeURIComponent);
        showToast('URL decoded', 'success');
      } else {
        showToast('Value is already decoded', 'info');
      }
    } catch {
      showToast('Cannot format this value', 'warning');
    }
  }
}

function editCookie(index) {
  editingCookie = currentCookies[index];

  document.getElementById('edit-cookie-name').readOnly = true;
  document.getElementById('edit-cookie-name').value = editingCookie.name;
  // Show the stored value. Format is the explicit way to decode it.
  cookieView = null;
  document.getElementById('edit-cookie-value').value = editingCookie.value;
  document.getElementById('edit-cookie-domain').value = editingCookie.domain;
  document.getElementById('edit-cookie-path').value = editingCookie.path;
  document.getElementById('edit-cookie-secure').checked = !!editingCookie.secure;
  document.getElementById('edit-cookie-httponly').checked = !!editingCookie.httpOnly;

  const isSession = !editingCookie.expirationDate;
  document.getElementById('edit-cookie-session').checked = isSession;

  // Show/hide expiry date input
  const expiryGroup = document.getElementById('cookie-expiry-group');
  if (expiryGroup) {
    expiryGroup.style.display = isSession ? 'none' : 'block';
  }

  // Set expiry date if not session
  if (!isSession && editingCookie.expirationDate) {
    const expiryInput = document.getElementById('edit-cookie-expiry');
    expiryInput.value = cookieDateTime(editingCookie.expirationDate);
  }

  const sameSite = editingCookie.sameSite || 'no_restriction';
  document.querySelector('#edit-cookie-samesite option[value="unspecified"]').hidden = sameSite !== 'unspecified';
  document.getElementById('edit-cookie-samesite').value = sameSite;

  showCookieForm('Edit Cookie');
}

function showAddCookieForm() {
  editingCookie = null;

  const domain = new URL(state.currentUrl).hostname;

  cookieView = null;
  document.getElementById('edit-cookie-name').value = '';
  document.getElementById('edit-cookie-value').value = '';
  document.getElementById('edit-cookie-domain').value = domain;
  document.getElementById('edit-cookie-path').value = '/';
  document.getElementById('edit-cookie-secure').checked = true;
  document.getElementById('edit-cookie-httponly').checked = false;
  document.getElementById('edit-cookie-session').checked = true;
  document.querySelector('#edit-cookie-samesite option[value="unspecified"]').hidden = true;
  document.getElementById('edit-cookie-samesite').value = 'lax';

  // Hide expiry picker by default
  const expiryGroup = document.getElementById('cookie-expiry-group');
  if (expiryGroup) expiryGroup.style.display = 'none';

  document.getElementById('edit-cookie-name').readOnly = false;
  showCookieForm('Add Cookie');
}

async function saveCookie() {
  const cookieData = {
    name: document.getElementById('edit-cookie-name').value,
    value: readCookieValue(),
    domain: document.getElementById('edit-cookie-domain').value,
    path: document.getElementById('edit-cookie-path').value,
    secure: document.getElementById('edit-cookie-secure').checked,
    httpOnly: document.getElementById('edit-cookie-httponly').checked,
    sameSite: document.getElementById('edit-cookie-samesite').value || 'lax',
    session: document.getElementById('edit-cookie-session').checked,
    url: state.currentUrl
  };

  if (/[;\x00-\x1f\x7f]/.test(cookieData.name + cookieData.value) || cookieData.name.includes('=')) {
    showToast('Cookies cannot contain semicolons or line breaks, and names cannot contain =.', 'warning');
    return;
  }

  const isSession = document.getElementById('edit-cookie-session').checked;
  if (!isSession) {
    const expiryInput = document.getElementById('edit-cookie-expiry');
    const stored = editingCookie?.expirationDate;
    if (stored && expiryInput.value === cookieDateTime(stored)) {
      cookieData.expirationDate = stored; // Keep the seconds the picker cannot show.
    } else if (expiryInput.value) {
      // Convert datetime-local to timestamp
      const expiryDate = new Date(expiryInput.value);
      cookieData.expirationDate = Math.floor(expiryDate.getTime() / 1000);
    } else {
      // Fallback to 1 year if no date selected
      cookieData.expirationDate = Math.floor(Date.now() / 1000) + (365 * 24 * 60 * 60);
    }
  }

  try {
    const result = await chrome.runtime.sendMessage({
      action: 'setCookie',
      cookie: cookieData
    });
    if (!result?.success) throw new Error('Cookie operation failed');

    showToast('Cookie saved!', 'success');
    cancelEdit();
    loadCookies();

  } catch {
    showToast('Failed to save cookie', 'error');
  }
}

function cancelEdit() {
  editingCookie = null;
  document.getElementById('cookie-edit-form').style.display = 'none';
}

async function deleteCookie(index) {
  const cookie = currentCookies[index];

  try {
    const result = await chrome.runtime.sendMessage({
      action: 'deleteCookie',
      name: cookie.name,
      url: state.currentUrl
    });
    if (!result?.success) throw new Error('Cookie operation failed');

    showToast('Cookie deleted', 'success');
    loadCookies();

  } catch {
    showToast('Failed to delete cookie', 'error');
  }
}

async function deleteAllCookies() {
  if (!confirm('Delete all cookies for this site?')) return;

  try {
    const result = await chrome.runtime.sendMessage({
      action: 'deleteAllCookies',
      url: state.currentUrl
    });
    if (!result?.success) throw new Error('Cookie operation failed');

    showToast('All cookies deleted', 'success');
    loadCookies();

  } catch {
    showToast('Failed to delete cookies', 'error');
  }
}

// ============================================================================
// MODULE 6: RSS READER
// ============================================================================

function initializeRSSReader() {
  const feedSelect = document.getElementById('saved-feeds');
  document.getElementById('add-feed-btn')?.addEventListener('click', addRSSFeed);
  document.getElementById('refresh-feed-btn')?.addEventListener('click', () => refreshCurrentFeed(true));
  document.getElementById('delete-feed-btn')?.addEventListener('click', deleteCurrentFeed);
  document.getElementById('rss-feed-url')?.addEventListener('input', () => {
    pendingDiscoveredFeed = undefined;
    rssRequest.cancel();
    cancelBackgroundRequest('rss');
    showRSSMessage('Select a saved feed or add a feed URL.');
  });
  feedSelect?.addEventListener('change', () => refreshCurrentFeed(false));
}

async function storedFeeds() {
  const { rssFeeds } = await chrome.storage.local.get('rssFeeds');
  if (!Array.isArray(rssFeeds)) return [];
  return rssFeeds.flatMap(feed => {
    const url = WGUrls.feed(feed?.url);
    return url ? [{ ...feed, url: url.href }] : [];
  });
}

async function loadSavedFeeds(selected) {
  const feeds = await storedFeeds();
  if (state.activeModule !== 'rss') return;
  const feedSelect = document.getElementById('saved-feeds');
  const current = selected ?? feedSelect.value;
  feedSelect.replaceChildren(new Option(feeds.length ? 'Select a saved feed' : 'No feeds saved', ''));
  for (const feed of feeds) {
    feedSelect.add(new Option(WGExternal.boundedText(feed.title, 240) || feed.url, feed.url));
  }
  feedSelect.value = current;
  if (feedSelect.selectedIndex < 0) feedSelect.value = '';
}

function showRSSMessage(text) {
  const list = document.getElementById('rss-feed-list');
  const message = document.createElement('div');
  message.className = 'empty-state';
  message.textContent = text;
  list.replaceChildren(message);
}

async function readFeedResponse(action, url, signal) {
  if (signal.aborted) return null;
  const result = await chrome.runtime.sendMessage({ action, url: url.href });
  if (signal.aborted) return null;
  if (result?.error) throw result;
  const text = action === 'fetchRSS' ? result?.rawText : result?.htmlText;
  if (typeof text !== 'string') throw new WGExternal.ServiceError('INVALID_RESPONSE');
  return text;
}

async function addRSSFeed() {
  const input = document.getElementById('rss-feed-url');
  let target = WGUrls.feedInput(input.value);
  if (!target) {
    showToast('Enter a valid HTTP or HTTPS feed or website URL without credentials.', 'warning');
    return;
  }

  const saved = document.getElementById('saved-feeds');
  if (Array.from(saved.options).some(option => option.value === target.href)) {
    saved.value = target.href;
    showRSSMessage('Feed already saved. Use Refresh to load it.');
    return;
  }

  const signal = rssRequest.start();
  const granted = requestFeatureAccess('rss', target.href);
  showRSSMessage('Looking for a feed...');
  try {
    const existing = await storedFeeds();
    if (signal.aborted) return;
    if (existing.some(feed => feed.url === target.href)) {
      await loadSavedFeeds(target.href);
      if (!signal.aborted) showRSSMessage('Feed already saved. Use Refresh to load it.');
      return;
    }

    if (!await granted) throw new WGExternal.ServiceError('ACCESS_REQUIRED');
    if (signal.aborted) return;
    const direct = pendingDiscoveredFeed === target.href;
    pendingDiscoveredFeed = undefined;
    let text = await readFeedResponse(direct ? 'fetchRSS' : 'fetchHTML', target, signal);
    if (signal.aborted) return;
    let items = WGFeed.read(text, target.href);
    if (items === null && !direct) {
      const discovered = WGFeed.discover(text, target.href);
      if (!discovered) {
        showRSSMessage('No valid RSS or Atom feed found at this address.');
        return;
      }
      if (discovered.origin !== target.origin) {
        pendingDiscoveredFeed = input.value = discovered.href;
        showRSSMessage(`This site lists a feed at ${discovered.host}. Select Add to request it.`);
        return;
      }
      target = discovered;
      text = await readFeedResponse('fetchRSS', target, signal);
      if (signal.aborted) return;
      items = WGFeed.read(text, target.href);
    }
    if (items === null) throw new WGExternal.ServiceError('INVALID_RESPONSE');

    const feeds = await storedFeeds();
    if (signal.aborted) return;
    if (!feeds.some(feed => feed.url === target.href)) {
      await chrome.storage.local.set({
        rssFeeds: [...feeds, { url: target.href, title: target.href, addedAt: Date.now() }]
      });
    }
    if (signal.aborted) return;
    input.value = '';
    await loadSavedFeeds(target.href);
    if (!signal.aborted) displayRSSItems(items);
  } catch (error) {
    if (!signal.aborted) showRSSMessage(WGExternal.message(error));
  }
}

function refreshCurrentFeed(requestAccess) {
  const url = WGUrls.feed(document.getElementById('saved-feeds').value);
  if (url) {
    fetchRSSFeed(url, requestAccess);
  } else {
    rssRequest.cancel();
    cancelBackgroundRequest('rss');
    showRSSMessage('Select a saved feed first.');
  }
}

async function deleteCurrentFeed() {
  const url = WGUrls.feed(document.getElementById('saved-feeds').value);
  if (!url || !confirm('Delete this feed?')) return;
  cancelModuleRequests('rss');
  const feeds = await storedFeeds();
  await chrome.storage.local.set({ rssFeeds: feeds.filter(feed => feed.url !== url.href) });
  await loadSavedFeeds();
  showRSSMessage('Feed deleted. Select a saved feed to view items.');
}

async function fetchRSSFeed(url, requestAccess) {
  const signal = rssRequest.start();
  showRSSMessage('Loading feed…');
  try {
    const granted = requestAccess
      ? await requestFeatureAccess('rss', url.href)
      : await WGAccess.contains('rss', url.href);
    if (signal.aborted) return;
    if (!granted) {
      showRSSMessage(requestAccess ? WGExternal.message({ code: 'ACCESS_REQUIRED' }) :
        'Select Refresh to allow this feed’s site.');
      return;
    }
    const text = await readFeedResponse('fetchRSS', url, signal);
    if (signal.aborted) return;
    const items = WGFeed.read(text, url.href);
    if (items === null) throw new WGExternal.ServiceError('INVALID_RESPONSE');
    displayRSSItems(items);
  } catch (error) {
    if (!signal.aborted) showRSSMessage(WGExternal.message(error));
  }
}

function displayRSSItems(items) {
  const feedList = document.getElementById('rss-feed-list');

  if (!feedList) return;

  feedList.textContent = '';

  if (!items || items.length === 0) {
    const emptyDiv = document.createElement('div');
    emptyDiv.className = 'empty-state';
    emptyDiv.textContent = 'No items in feed';
    feedList.appendChild(emptyDiv);
    return;
  }

  const displayItems = items.slice(0, 20);

  displayItems.forEach(item => {
    const url = WGUrls.extracted(item.link);
    if (!url) return;
    const rssItem = document.createElement('a');
    rssItem.className = 'rss-item';
    rssItem.href = url.href;
    rssItem.target = '_blank';
    rssItem.rel = 'noopener noreferrer';

    const title = document.createElement('div');
    title.className = 'rss-item-title';
    title.textContent = item.title;

    const description = document.createElement('div');
    description.className = 'rss-item-description';
    description.textContent = item.description || '';

    const meta = document.createElement('div');
    meta.className = 'rss-item-meta';
    const date = item.pubDate ? formatDate(new Date(item.pubDate).getTime()) : '';
    meta.textContent = [url.hostname, date].filter(Boolean).join(' · ');

    rssItem.appendChild(title);
    rssItem.appendChild(description);
    rssItem.appendChild(meta);
    feedList.appendChild(rssItem);
  });
}

// ============================================================================
// MODULE 6.5: GENIUS LYRICS (v3.2.1 — NEW)
// ============================================================================

/**
 * Auto-detects current tab media metadata (artist + title) by messaging content.js.
 * Populates the manual input fields for convenience.
 */
// YouTube titles usually hold both names, and channel names carry extra words.
function readTrack({ artist, title }) {
  let names = [artist, title].map(value => WGExternal.boundedText(value, 240));
  if (/(^|\.)youtube\.com$/.test(WGUrls.web(state.currentUrl)?.hostname)) {
    const split = /^(.+?)\s+[-–—]\s+(.+)$/.exec(names[1]);
    if (split) names = split.slice(1);
    names[0] = names[0].replace(/\s*(?:- Topic|VEVO|Official(?: Channel)?)$/i, '');
    names[1] = names[1].replace(/\s*[([][^)\]]*\b(?:official|video|audio|lyrics?|remaster(?:ed)?|visuali[sz]er|hd|4k)\b[^)\]]*[)\]]/gi, '');
  }
  const [artistName, song] = names.map(value => value.trim());
  return { artist: artistName, song };
}

let detectedTrack = '';

async function detectMediaMetadataForLyrics() {
  if (!isInjectableUrl(state.currentUrl)) return;
  try {
    const response = await sendToPage(state.currentTab?.id, { action: 'getMediaMeta' });
    await lyricsRestored;
    if (typeof response?.title !== 'string' || state.activeModule !== 'lyrics') return;
    const { artist, song } = readTrack(response);
    if (!song) return;

    const artistInput = document.getElementById('lyrics-artist-input');
    const songInput = document.getElementById('lyrics-song-input');
    const metaBar = document.getElementById('lyrics-meta-bar');
    const trackLabel = document.getElementById('lyrics-detected-track');

    // Follow the page until the user types a song or opens lyrics.
    const shown = normalizeLyricsQuery(artistInput.value, songInput.value);
    if (!shown || (!latestLyrics && shown === detectedTrack)) {
      artistInput.value = artist;
      songInput.value = song;
    }
    detectedTrack = normalizeLyricsQuery(artist, song);
    trackLabel.textContent = [artist, song].filter(Boolean).join(' — ');
    metaBar.style.display = '';
    const button = document.getElementById('lyrics-detected-btn');
    button.hidden = normalizeLyricsQuery(artistInput.value, songInput.value) === detectedTrack;
    button.onclick = () => {
      artistInput.value = artist;
      songInput.value = song;
      button.hidden = true;
      fetchLyrics();
    };
  } catch (_) {
    // Content script not reachable (e.g., chrome:// page) — silently skip
  }
}

function initializeGeniusLyrics() {
  const fetchBtn = document.getElementById('fetch-lyrics-btn');
  const copyLyricsBtn = document.getElementById('copy-lyrics-btn');

  fetchBtn?.addEventListener('click', fetchLyrics);
  const cancelSearch = () => {
    cancelModuleRequests('lyrics');
    document.getElementById('lyrics-status').textContent = '';
  };
  document.getElementById('lyrics-artist-input')?.addEventListener('input', cancelSearch);
  document.getElementById('lyrics-song-input')?.addEventListener('input', cancelSearch);
  lyricsPage = currentLyricsPage();
  lyricsRestored = restoreCachedLyrics();

  copyLyricsBtn?.addEventListener('click', async () => {
    const pre = document.getElementById('lyrics-output');
    if (!pre || !pre.textContent.trim()) {
      showToast('No lyrics to copy', 'warning');
      return;
    }
    try {
      await navigator.clipboard.writeText(pre.textContent);
      showToast('Lyrics copied!', 'success');
    } catch {
      showToast('Clipboard access denied', 'error');
    }
  });
}

let latestLyrics;
let lyricsRestored;
let lyricsPage;

// Lyrics belong to one site in one tab.
function currentLyricsPage() {
  return `${state.currentTab?.id ?? ''} ${WGUrls.web(state.currentUrl)?.hostname ?? ''}`;
}

function resetLyricsForNewPage() {
  if (lyricsPage === undefined || lyricsPage === currentLyricsPage()) return;
  lyricsPage = currentLyricsPage();
  lyricsRequest.cancel();
  cancelBackgroundRequest('lyrics');
  latestLyrics = null;
  detectedTrack = '';
  lyricsSession?.remove(GENIUS_LYRICS_CACHE_KEY).catch(() => {});
  for (const id of ['lyrics-artist-input', 'lyrics-song-input']) document.getElementById(id).value = '';
  for (const id of ['lyrics-output', 'lyrics-status', 'lyrics-detected-track']) document.getElementById(id).textContent = '';
  for (const id of ['lyrics-output-wrapper', 'lyrics-meta-bar']) document.getElementById(id).style.display = 'none';
}

async function fetchLyrics() {
  const signal = lyricsRequest.start();
  cancelBackgroundRequest('lyrics');
  const artist = document.getElementById('lyrics-artist-input').value.trim();
  const song = document.getElementById('lyrics-song-input').value.trim();
  const status = document.getElementById('lyrics-status');
  if (!song) {
    status.textContent = 'Enter a song title.';
    return;
  }

  try {
    const cacheId = normalizeLyricsQuery(artist, song);
    const cached = latestLyrics;
    if (signal.aborted) return;
    if (cached?.cacheId === cacheId) {
      renderLyrics(cached.lyricsText);
      status.textContent = 'Loaded from this browser session';
      return;
    }

    if (!await requestFeatureAccess('lyrics')) throw new WGExternal.ServiceError('ACCESS_REQUIRED');
    if (signal.aborted) return;
    status.textContent = 'Searching Genius…';
    document.getElementById('lyrics-output-wrapper').style.display = 'none';
    const match = await chrome.runtime.sendMessage({ action: 'searchGenius', query: [artist, song].filter(Boolean).join(' ') });
    if (signal.aborted) return;
    if (match?.error) throw match;
    const url = WGUrls.genius(match?.url);
    if (!url) throw new WGExternal.ServiceError('INVALID_RESPONSE');

    status.textContent = 'Loading lyrics from Genius…';
    const page = await chrome.runtime.sendMessage({ action: 'fetchGeniusLyricsPage', url: url.href });
    if (signal.aborted) return;
    if (page?.error) throw page;
    const doc = WGFeed.inertHtml(page?.html);
    const modern = doc.querySelectorAll('[data-lyrics-container="true"]');
    const legacy = doc.querySelector('.lyrics, .song_body-lyrics');
    // Genius marks its own heading and contributor count this way.
    doc.querySelectorAll('[data-exclude-from-selection="true"]').forEach(node => node.remove());
    const containers = modern.length ? Array.from(modern).slice(0, 80) : (legacy ? [legacy] : []);
    const lyricsText = containers.map(extractTextPreservingBreaks).join('\n\n').trim().slice(0, 64 * 1024);
    if (!lyricsText) throw new WGExternal.ServiceError('INVALID_RESPONSE');

    renderLyrics(lyricsText);
    status.textContent = '';
    latestLyrics = { cacheId, artist, song, lyricsText, page: lyricsPage, savedAt: Date.now() };
    await setCachedLyrics(latestLyrics);
  } catch (error) {
    if (!signal.aborted) status.textContent = WGExternal.message(error);
  }
}

function extractTextPreservingBreaks(element) {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  const parts = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === Node.TEXT_NODE) parts.push(node.nodeValue);
    if (node.nodeName === 'BR') parts.push('\n');
  }
  return parts.join('');
}

// ============================================================================
// MODULE 7: UTILITIES
// ============================================================================

function initializeUtilities() {
  const adBlocker = document.getElementById('toggle-ad-blocker');
  chrome.storage.local.get('adBlockerEnabled').then(({ adBlockerEnabled }) => {
    adBlocker.checked = adBlockerEnabled === true;
  }).catch(() => showToast('Could not read the Ad Blocker setting', 'error'));
  adBlocker.addEventListener('change', async () => {
    const enabled = adBlocker.checked;
    try {
      await chrome.storage.local.set({ adBlockerEnabled: enabled });
      showToast(`Ad Blocker ${enabled ? 'on' : 'off'}. Reload open pages to apply it.`, 'success');
    } catch {
      adBlocker.checked = !enabled;
      showToast('Could not save the Ad Blocker setting', 'error');
    }
  });

  // Right Click Unlocker
  const rightClickToggle = document.getElementById('toggle-right-click');
  rightClickToggle?.addEventListener('change', async (e) => {
    await toggleUtility('rightClickUnlocker', e.target.checked);
  });

  // Page Cleaner
  const pageCleanerToggle = document.getElementById('toggle-page-cleaner');
  pageCleanerToggle?.addEventListener('change', async (e) => {
    await toggleUtility('pageCleaner', e.target.checked);
  });

  // PiP Mode (button)
  const pipBtn = document.getElementById('pip-mode-btn');
  pipBtn?.addEventListener('click', activatePiP);
  if (!canStartPiP) {
    document.getElementById('pip-description').textContent = 'Use the Picture-in-Picture button that Firefox shows on videos';
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.blockedCounts) updateBlockedCountBadge();
  });

  // Whitelist buttons
  const whitelistSiteBtn = document.getElementById('whitelist-site-btn');
  whitelistSiteBtn?.addEventListener('click', addCurrentSiteToWhitelist);

  const viewWhitelistBtn = document.getElementById('view-whitelist-btn');
  viewWhitelistBtn?.addEventListener('click', openWhitelistModal);

  // Whitelist modal close buttons
  const closeWhitelistBtnX = document.getElementById('close-whitelist-modal-x');
  const closeWhitelistBtn = document.getElementById('close-whitelist-modal-btn');
  closeWhitelistBtnX?.addEventListener('click', closeWhitelistModal);
  closeWhitelistBtn?.addEventListener('click', closeWhitelistModal);

  // Event delegation for whitelist items
  const whitelistList = document.getElementById('whitelist-list');
  whitelistList?.addEventListener('click', (e) => {
    const removeBtn = e.target.closest('.whitelist-remove-btn');
    if (removeBtn) {
      const domain = removeBtn.dataset.domain;
      removeFromWhitelist(domain);
    }
  });
}

async function toggleUtility(name, enabled) {
  const [label, disable, enable] = {
    rightClickUnlocker: ['Right Click Unlocker', disableRightClick, enableRightClick],
    pageCleaner: ['Page Cleaner', disablePageCleaner, enablePageCleaner]
  }[name];
  try {
    await chrome.scripting.executeScript({
      target: { tabId: state.currentTab.id },
      func: enabled ? enable : disable
    });
    showToast(`${label} ${enabled ? 'on' : 'off'} for this page`, 'success');
  } catch {
    showToast('This page does not allow extension tools. Try a supported tab from the toolbar.', 'warning');
  }
  await updatePageControls();
}

// Whitelist System
async function loadWhitelist() {
  const { popupWhitelist = [] } = await chrome.storage.local.get('popupWhitelist');
  return popupWhitelist;
}

async function checkIfWhitelisted(domain) {
  const whitelist = await loadWhitelist();
  return whitelist.some(entry => entry.domain === domain);
}

async function addCurrentSiteToWhitelist() {
  const domain = getDomainFromUrl(state.currentUrl);

  if (!domain) {
    showToast('Invalid domain', 'error');
    return;
  }

  const whitelist = await loadWhitelist();

  // Check if already whitelisted
  if (whitelist.some(entry => entry.domain === domain)) {
    showToast('This site is already trusted', 'info');
    return;
  }

  // Add to whitelist
  whitelist.push({
    domain: domain,
    addedAt: new Date().toISOString()
  });

  await chrome.storage.local.set({ popupWhitelist: whitelist });
  showToast(`${domain} added to trusted sites`, 'success');

  // Update modal if it's open
  const modal = document.getElementById('whitelist-modal');
  if (modal?.open) {
    await updateWhitelistContent();
  }

  if (isInjectableUrl(state.currentUrl)) {
    await sendToPage(state.currentTab?.id, { action: 'disablePopupBlocker' }).catch(() => {
      showToast('Site saved. Reload the page to stop blocking popups.', 'info');
    });
  }
}

async function removeFromWhitelist(domain) {
  const whitelist = await loadWhitelist();
  const filtered = whitelist.filter(entry => entry.domain !== domain);

  await chrome.storage.local.set({ popupWhitelist: filtered });
  showToast(`${domain} removed from trusted sites`, 'success');

  // Update modal content
  await updateWhitelistContent();
}

function getDomainFromUrl(url) {
  try {
    const urlObj = new URL(url);
    return urlObj.hostname;
  } catch (e) {
    return null;
  }
}

async function updateWhitelistContent() {
  const listContainer = document.getElementById('whitelist-list');
  if (!listContainer) return;

  const whitelist = await loadWhitelist();

  listContainer.textContent = '';

  if (whitelist.length === 0) {
    const emptyDiv = document.createElement('div');
    emptyDiv.className = 'empty-state';
    emptyDiv.textContent = 'No whitelisted sites';
    listContainer.appendChild(emptyDiv);
  } else {
    whitelist.forEach(entry => {
      const whitelistItem = document.createElement('div');
      whitelistItem.className = 'whitelist-item';

      const domain = document.createElement('div');
      domain.className = 'whitelist-domain';
      domain.textContent = entry.domain;

      const date = document.createElement('div');
      date.className = 'whitelist-date';
      date.textContent = `Added: ${new Date(entry.addedAt).toLocaleDateString()}`;

      const removeBtn = document.createElement('button');
      removeBtn.className = 'btn-icon whitelist-remove-btn';
      removeBtn.setAttribute('data-domain', entry.domain);
      removeBtn.setAttribute('aria-label', `Remove ${entry.domain}`);
      removeBtn.appendChild(createDeleteIconSVG());

      whitelistItem.appendChild(domain);
      whitelistItem.appendChild(date);
      whitelistItem.appendChild(removeBtn);
      listContainer.appendChild(whitelistItem);
    });
  }
}

async function openWhitelistModal() {
  await updateWhitelistContent();
  if (state.activeModule === 'utils') openModuleDialog(document.getElementById('whitelist-modal'));
}

function closeWhitelistModal() {
  WGMotion.dialogClose(document.getElementById('whitelist-modal'));
}

// Blocked Counter System
async function updateBlockedCountBadge() {
  const domain = getDomainFromUrl(state.currentUrl);
  const { blockedCounts } = await chrome.storage.local.get('blockedCounts').catch(() => ({}));
  const count = domain && Object.hasOwn(blockedCounts ?? {}, domain) ? blockedCounts[domain] : 0;
  document.getElementById('blocked-count-badge').textContent = Number.isSafeInteger(count) ? count : 0;
}

function isInjectableUrl(url) {
  return Boolean(WGUrls.web(url));
}

async function sendMessageToAllFrames(tabId, payload) {
  if (!tabId) return { success: false, responses: [] };

  let frameIds = [0];
  if (chrome.webNavigation?.getAllFrames) {
    frameIds = await new Promise((resolve) => {
      chrome.webNavigation.getAllFrames({ tabId }, (frames) => {
        if (chrome.runtime.lastError || !Array.isArray(frames)) {
          resolve([0]);
          return;
        }
        const ids = [...new Set(frames.map(f => f.frameId))];
        resolve(ids.length ? ids : [0]);
      });
    });
  }

  const responses = [];

  for (const frameId of frameIds) {
    try {
      const response = await sendToPage(tabId, payload, frameId);
      if (response) responses.push(response);
    } catch (_) {
      // Frame may not host content script or may be restricted.
    }
  }

  return {
    success: responses.some(r => r.success),
    responses
  };
}

function normalizeLyricsQuery(artist, song) {
  return [artist, song]
    .join(' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

// Lyrics stay until their site or the browser closes. Earlier versions kept them in permanent storage.
// Firefox 113 and 114 have no session storage, so lyrics there last as long as the open popup.
const lyricsSession = chrome.storage.session;

async function getCachedLyrics() {
  await chrome.storage.local.remove(GENIUS_LYRICS_CACHE_KEY);
  const stored = await lyricsSession?.get(GENIUS_LYRICS_CACHE_KEY) ?? {};
  const cache = stored[GENIUS_LYRICS_CACHE_KEY];
  if (cache && cache.page !== lyricsPage) {
    await lyricsSession.remove(GENIUS_LYRICS_CACHE_KEY);
    return null;
  }
  const lyricsText = WGExternal.boundedText(cache?.lyricsText, 64 * 1024);
  return lyricsText ? {
    cacheId: WGExternal.boundedText(cache.cacheId, 500),
    artist: WGExternal.boundedText(cache.artist, 240),
    song: WGExternal.boundedText(cache.song, 240),
    lyricsText
  } : null;
}

async function setCachedLyrics(cache) {
  await lyricsSession?.set({ [GENIUS_LYRICS_CACHE_KEY]: cache });
}

function renderLyrics(lyricsText) {
  const pre = document.getElementById('lyrics-output');
  if (pre) pre.textContent = lyricsText;
  const wrapper = document.getElementById('lyrics-output-wrapper');
  if (wrapper) wrapper.style.display = '';
}

async function restoreCachedLyrics() {
  const cache = latestLyrics = await getCachedLyrics();
  if (!cache || !cache.lyricsText) return;

  renderLyrics(cache.lyricsText);

  const artistInput = document.getElementById('lyrics-artist-input');
  const songInput = document.getElementById('lyrics-song-input');
  if (artistInput && !artistInput.value) artistInput.value = cache.artist || '';
  if (songInput && !songInput.value) songInput.value = cache.song || '';
}

// Utility injection functions
// These functions run in the page's isolated world, so they cannot use popup helpers.
function readPageTools() {
  return {
    ...globalThis.wgPageState?.(),
    rightClick: Boolean(globalThis.wgRightClickUnlock),
    cleaner: Boolean(document.getElementById('webgrenade-page-cleaner'))
  };
}

function enableRightClick() {
  if (globalThis.wgRightClickUnlock) return;
  const types = ['contextmenu', 'copy', 'cut', 'selectstart'];
  const allow = event => event.stopImmediatePropagation();
  const style = document.createElement('style');
  style.textContent = '* { user-select: auto !important; -webkit-user-select: auto !important; }';
  document.documentElement.append(style);
  for (const type of types) window.addEventListener(type, allow, true);
  globalThis.wgRightClickUnlock = () => {
    for (const type of types) window.removeEventListener(type, allow, true);
    style.remove();
  };
}

function disableRightClick() {
  globalThis.wgRightClickUnlock?.();
  delete globalThis.wgRightClickUnlock;
}

function enablePageCleaner() {
  if (document.getElementById('webgrenade-page-cleaner')) return;
  const style = document.createElement('style');
  style.id = 'webgrenade-page-cleaner';
  style.textContent = `
    ins.adsbygoogle, [id^="google_ads_"], [id^="div-gpt-ad"], [data-ad-slot], [data-ad-client],
    iframe[src*="doubleclick.net"], iframe[src*="googlesyndication.com"], [id^="taboola-"], .OUTBRAIN,
    [class^="ad-"], [class*=" ad-"], [class*="advertisement"], [id^="ad-"],
    aside, [role="complementary"], .sidebar,
    [class*="popup"], [class*="modal"]:not([id*="webgrenade"]) {
      display: none !important;
    }
  `;
  document.head.appendChild(style);
}

function disablePageCleaner() {
  const style = document.getElementById('webgrenade-page-cleaner');
  if (style) style.remove();
}

const canStartPiP = 'requestPictureInPicture' in HTMLVideoElement.prototype;

async function activatePiP() {
  const messages = {
    on: ['Picture-in-Picture on', 'success'],
    off: ['Picture-in-Picture off', 'info'],
    none: ['No video found on this page', 'warning'],
    failed: ['This video cannot use Picture-in-Picture. Start playing it and retry.', 'warning']
  };
  let outcome = 'failed';
  try {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId: state.currentTab.id },
      func: async () => {
        try {
          if (document.pictureInPictureElement) {
            await document.exitPictureInPicture();
            return 'off';
          }
          const videos = [...document.querySelectorAll('video')];
          if (!videos.length) return 'none';
          await (videos.find(video => !video.paused) ?? videos[0]).requestPictureInPicture();
          return 'on';
        } catch {
          return 'failed';
        }
      }
    });
    outcome = frame?.result ?? outcome;
  } catch { /* The page no longer accepts tools. */ }
  showToast(...messages[outcome]);
}

// ============================================================================
// MODULE 8: SETTINGS
// ============================================================================

// ============================================================================
// PRO FEATURES INIT (v3.0)
// ============================================================================

function initializeHistoryCleaner() {
  const nukeBtn = document.getElementById('nuke-history-btn');
  nukeBtn?.addEventListener('click', async () => {
    const input = document.getElementById('history-cleaner-input');
    const query = (input ? input.value : '').trim();
    if (!query) {
      showToast('Enter a domain or URL first', 'warning');
      return;
    }
    nukeBtn.disabled = true;
    nukeBtn.textContent = 'Deleting…';
    try {
      if (!await requestFeatureAccess('history')) {
        showToast(WGExternal.message({ code: 'ACCESS_REQUIRED' }), 'warning');
        return;
      }
      const resp = await chrome.runtime.sendMessage({ action: 'nukeHistory', query });
      if (resp && resp.success) {
        showToast(`Deleted ${resp.count} history entr${resp.count === 1 ? 'y' : 'ies'} matching "${query}"`, 'success');
        if (input) input.value = '';
      } else {
        showToast('' + (resp && resp.error || 'Failed'), 'error');
      }
    } catch (err) {
      showToast('' + err.message, 'error');
    } finally {
      nukeBtn.disabled = false;
      nukeBtn.textContent = 'Delete matches';
    }
  });
}

// wg:only firefox
function initializeSettings() {
  const presetSelect = document.getElementById('provider-preset');
  const saveBtn = document.getElementById('save-settings-btn');
  const toggleAdvancedBtn = document.getElementById('toggle-advanced-btn');

  presetSelect?.addEventListener('change', (e) => {
    applyPreset(e.target.value);
  });

  saveBtn?.addEventListener('click', saveSettings);

  toggleAdvancedBtn?.addEventListener('click', () => {
    setAdvancedSettings(toggleAdvancedBtn.getAttribute('aria-expanded') !== 'true');
  });

  const config = state.apiConfig;
  if (!config) {
    if (invalidSavedProvider) {
      showStatus('settings-status', 'Update the saved RapidAPI host, endpoint or key before using Media Center.', 'warning');
    }
    return;
  }
  document.getElementById('api-key-input').value = config.apiKey;
  document.getElementById('api-host-input').value = config.apiHost;
  document.getElementById('endpoint-path').value = config.endpoint;
  document.getElementById('http-method').value = config.method;
  const preset = config.apiHost === 'youtube-media-downloader.p.rapidapi.com' && config.endpoint === '/v2/video/details'
    ? 'datafanatic' : config.mp3 ? 'ytmp3' : 'custom';
  document.getElementById('provider-preset').value = config.method === 'GET' ? preset : 'custom';
}

function setAdvancedSettings(expanded) {
  const settings = document.getElementById('advanced-settings');
  const toggle = document.getElementById('toggle-advanced-btn');
  settings.hidden = !expanded;
  toggle.textContent = expanded ? 'Hide advanced settings' : 'Show advanced settings';
  toggle.setAttribute('aria-expanded', String(expanded));
}

function applyPreset(preset) {
  const hostInput = document.getElementById('api-host-input');
  const endpointInput = document.getElementById('endpoint-path');
  const methodSelect = document.getElementById('http-method');

  if (preset === 'datafanatic') {
    hostInput.value = 'youtube-media-downloader.p.rapidapi.com';
    endpointInput.value = '/v2/video/details';
    methodSelect.value = 'GET';
    setAdvancedSettings(false);
  } else if (preset === 'ytmp3') {
    hostInput.value = 'youtube-mp36.p.rapidapi.com';
    endpointInput.value = '/dl';
    methodSelect.value = 'GET';
    setAdvancedSettings(false);
  } else if (preset === 'custom') {
    setAdvancedSettings(true);
  }
}

async function saveSettings() {
  const config = WGUrls.rapidConfig({
    apiKey: document.getElementById('api-key-input').value.trim(),
    apiHost: document.getElementById('api-host-input').value.trim(),
    endpoint: document.getElementById('endpoint-path').value.trim(),
    method: document.getElementById('http-method').value
  });
  if (!config) {
    showStatus('settings-status', 'Enter a RapidAPI key, a provider hostname under p.rapidapi.com and a relative endpoint path.', 'error');
    return;
  }

  try {
    const { apiKey, apiHost, endpoint, method } = config;
    await chrome.storage.local.set({ apiKey, apiHost, endpoint, method });
    state.apiConfig = config;
    showStatus('settings-status', 'Provider configuration saved.', 'success');
  } catch {
    showStatus('settings-status', 'Could not save the provider configuration.', 'error');
  }
}
// wg:end

function hexToRgb(hex) {
  const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  return result
    ? `rgb(${parseInt(result[1], 16)}, ${parseInt(result[2], 16)}, ${parseInt(result[3], 16)})`
    : '';
}

async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (error) {
    const active = document.activeElement;
    const textarea = document.createElement('textarea');
    textarea.className = 'wg-visually-hidden';
    textarea.value = text;
    document.body.appendChild(textarea);
    try {
      textarea.select();
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      textarea.remove();
      active?.focus({ preventScroll: true });
    }
  }
}

// SVG Icon Helper Functions (avoiding innerHTML)
function createCopyIconSVG() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');

  const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  rect.setAttribute('x', '9');
  rect.setAttribute('y', '9');
  rect.setAttribute('width', '13');
  rect.setAttribute('height', '13');
  rect.setAttribute('rx', '2');
  rect.setAttribute('ry', '2');

  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1');

  svg.appendChild(rect);
  svg.appendChild(path);
  return svg;
}

function createDeleteIconSVG() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');

  const polyline = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
  polyline.setAttribute('points', '3 6 5 6 21 6');

  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2');

  svg.appendChild(polyline);
  svg.appendChild(path);
  return svg;
}

function createEditIconSVG() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');

  const path1 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path1.setAttribute('d', 'M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7');

  const path2 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path2.setAttribute('d', 'M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z');

  svg.appendChild(path1);
  svg.appendChild(path2);
  return svg;
}

function createCloseIconSVG() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');

  const line1 = document.createElementNS('http://www.w3.org/2000/svg', 'line');
  line1.setAttribute('x1', '18');
  line1.setAttribute('y1', '6');
  line1.setAttribute('x2', '6');
  line1.setAttribute('y2', '18');

  const line2 = document.createElementNS('http://www.w3.org/2000/svg', 'line');
  line2.setAttribute('x1', '6');
  line2.setAttribute('y1', '6');
  line2.setAttribute('x2', '18');
  line2.setAttribute('y2', '18');

  svg.appendChild(line1);
  svg.appendChild(line2);
  return svg;
}

function escapeHtml(text) {
  if (typeof text !== 'string') return String(text);
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function formatDate(timestamp) {
  const date = new Date(timestamp);
  const now = new Date();
  const diff = now - date;

  const minutes = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);

  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (hours < 24) return `${hours}h ago`;
  if (days < 7) return `${days}d ago`;

  return date.toLocaleDateString();
}

// ============================================================================
// MODULE: FAKE INPUT FILLER
// ============================================================================

function initializeFakeFiller() {
  const btn = document.getElementById('fill-forms-btn');
  if (!btn) return;

  btn.addEventListener('click', async () => {
    btn.disabled = true;
    showStatus('fakefiller-status', 'Filling forms…', 'info');

    try {
      if (!state.currentTab || !state.currentTab.id) {
        throw new Error('No active tab found. Please open a webpage.');
      }
      
      const response = await sendToPage(state.currentTab?.id, {
        action: 'fillFakeData'
      });
      
      if (response && response.success) {
        showStatus('fakefiller-status', `Filled ${response.count} field${response.count === 1 ? '' : 's'}.`, 'success');
        showToast(`Filled ${response.count} field${response.count === 1 ? '' : 's'}`, 'success');
      } else {
        throw new Error((response && response.error) || 'Failed to communicate with content script. Try reloading the page.');
      }
    } catch (e) {
      showStatus('fakefiller-status', `Error: ${e.message}`, 'error');
    } finally {
      btn.disabled = false;
      setTimeout(() => hideStatus('fakefiller-status'), 4000);
    }
  });
}

// ============================================================================
// RESIZER LOGIC
// ============================================================================

const POPUP_MIN_HEIGHT = 400;
const POPUP_DEFAULT_HEIGHT = 560;
const POPUP_MAX_HEIGHT_LIMIT = 600;

function getPopupMaxHeight() {
  return POPUP_MAX_HEIGHT_LIMIT;
}

function applyPopupHeight(height) {
  const minHeight = POPUP_MIN_HEIGHT;
  const maxHeight = getPopupMaxHeight();
  // Ensure within bounds
  const finalHeight = Math.round(Math.max(minHeight, Math.min(height, maxHeight)));
  document.body.style.height = `${finalHeight}px`;
  document.documentElement.style.height = `${finalHeight}px`;
  document.getElementById('wg-resize-handle').setAttribute('aria-valuenow', String(finalHeight));
}

function initResizer() {
  const handle = document.getElementById('wg-resize-handle');
  if (!handle) return;

  const saveSize = () => chrome.storage.local.set({ dashboardHeight: Number(handle.getAttribute('aria-valuenow')) })
    .catch(() => showToast('Could not save popup size', 'warning'));
  handle.addEventListener('keydown', event => {
    const height = Number(handle.getAttribute('aria-valuenow'));
    const next = {
      ArrowUp: height - 8,
      ArrowDown: height + 8,
      Home: POPUP_MIN_HEIGHT,
      End: getPopupMaxHeight()
    }[event.key];
    if (!Number.isFinite(next)) return;
    event.preventDefault();
    applyPopupHeight(next);
    saveSize();
  });

  let isResizing = false;
  let startY;
  let startHeight;

  const beginResize = (clientY) => {
    isResizing = true;
    startY = clientY;
    startHeight = document.documentElement.clientHeight || document.body.clientHeight;
    document.body.style.cursor = 'ns-resize';
    handle.classList.add('is-resizing');
  };

  const moveResize = (clientY) => {
    if (!isResizing) return;
    const deltaY = clientY - startY;
    const newHeight = startHeight + deltaY;
    applyPopupHeight(newHeight);
  };

  const endResize = async () => {
    if (!isResizing) return;
    isResizing = false;
    document.body.style.cursor = '';
    handle.classList.remove('is-resizing');

    saveSize();

  };

  const pointerSupported = typeof window.PointerEvent !== 'undefined';
  if (pointerSupported) {
    handle.addEventListener('pointerdown', (e) => {
      beginResize(e.clientY);
      try {
        handle.setPointerCapture(e.pointerId);
      } catch (_) {
        // Pointer capture may fail on some popup implementations.
      }
      e.preventDefault();
    });
  }

  handle.addEventListener('dblclick', (e) => {
    e.preventDefault();
    openFullViewDashboard();
  });

  handle.addEventListener('mousedown', (e) => {
    if (pointerSupported) return;
    beginResize(e.clientY);
    e.preventDefault();
  });

  handle.addEventListener('touchstart', (e) => {
    if (pointerSupported) return;
    if (!e.touches || !e.touches[0]) return;
    beginResize(e.touches[0].clientY);
    e.preventDefault();
  }, { passive: false });

  document.addEventListener('mousemove', (e) => {
    moveResize(e.clientY);
  });

  document.addEventListener('pointermove', (e) => {
    if (!pointerSupported) return;
    moveResize(e.clientY);
  });

  document.addEventListener('touchmove', (e) => {
    if (!e.touches || !e.touches[0]) return;
    moveResize(e.touches[0].clientY);
  }, { passive: true });

  document.addEventListener('mouseup', async () => {
    if (pointerSupported) return;
    await endResize();
  });

  document.addEventListener('pointerup', async () => {
    if (!pointerSupported) return;
    await endResize();
  });
  handle.addEventListener('pointercancel', () => endResize().catch(() => {}));

  document.addEventListener('touchend', async () => {
    if (pointerSupported) return;
    await endResize();
  });
}
