// Restored User-Agent profiles and local scratchpad bindings.
const UA_PROFILES = {
  'default': '',
  'chrome-win': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/160.0.0.0 Safari/537.36',
  'firefox-mac': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:162.0) Gecko/20100101 Firefox/162.0',
  'safari-ios': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.3 Mobile/15E148 Safari/604.1',
  'edge-win': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36 Edg/159.0.0.0',
  'ie8-winxp': 'Mozilla/4.0 (compatible; MSIE 8.0; Windows NT 5.1)',
  'ie11-win7': 'Mozilla/5.0 (Windows NT 6.1; Trident/7.0; rv:11.0) like Gecko'
};

async function initializeUserAgentSettings() {
  const profile = document.getElementById('ua-switcher');
  const mask = document.getElementById('toggle-browser-mask');
  const apply = document.getElementById('apply-user-agent-btn');
  profile.disabled = mask.disabled = apply.disabled = true;
  try {
    const { selectedUA = 'default', browserMaskEnabled = false, customUA } = await chrome.storage.local.get([
      'selectedUA', 'browserMaskEnabled', 'customUA'
    ]);
    profile.value = Object.hasOwn(UA_PROFILES, selectedUA) ? selectedUA : 'default';
    mask.checked = browserMaskEnabled;
    // An extension update can bring newer browser versions for the profile in use.
    if (customUA && profile.value !== 'default' && customUA !== UA_PROFILES[profile.value]) {
      await chrome.runtime.sendMessage({ action: 'setUserAgent', ua: UA_PROFILES[profile.value] });
    }
  } catch (error) {
    console.error('Could not load User-Agent settings:', error);
  } finally {
    profile.disabled = mask.disabled = apply.disabled = false;
  }

  async function applyProfile(key, masking) {
    profile.disabled = mask.disabled = apply.disabled = true;
    try {
      const ua = UA_PROFILES[key];
      const wireUA = key === 'default' ? 'default' : ua;
      if (key !== 'default' && !await requestFeatureAccess('ua')) {
        throw new Error('Allow HTTP and HTTPS site access to activate this profile.');
      }
      const result = await chrome.runtime.sendMessage({ action: 'setUserAgent', ua: wireUA });
      if (!result?.success) throw new Error(result?.error || 'User-Agent update failed');
      await chrome.storage.local.set({ selectedUA: key, browserMaskEnabled: masking });
      if (isInjectableUrl(state.currentUrl)) {
        await sendToPage(state.currentTab.id, { action: 'setUA', ua: wireUA }).catch(() => {});
      }
      profile.value = key;
      mask.checked = masking;
      showToast(`User-Agent: ${profile.selectedOptions[0].textContent}`, 'success');
    } catch (error) {
      const { selectedUA = 'default', browserMaskEnabled = false } = await chrome.storage.local.get([
        'selectedUA', 'browserMaskEnabled'
      ]);
      profile.value = selectedUA;
      mask.checked = browserMaskEnabled;
      showToast(`Could not update User-Agent: ${error.message}`, 'error');
    } finally {
      profile.disabled = mask.disabled = apply.disabled = false;
    }
  }

  profile.addEventListener('change', () => { mask.checked = false; });
  mask.addEventListener('change', () => {
    const alternate = navigator.userAgent.includes('Firefox/') ? 'chrome-win' : 'firefox-mac';
    profile.value = mask.checked ? alternate : 'default';
  });
  apply.addEventListener('click', () => applyProfile(profile.value, mask.checked));
}

async function initializeShortcuts() {
  const edit = document.getElementById('edit-shortcuts-btn');
  const names = { _execute_action: 'Open WebGrenade', _execute_sidebar_action: 'Open or close the sidebar' };
  edit.addEventListener('click', async () => {
    // Older Firefox versions only offer this page through about:addons.
    if (!WGAccess.firefox) await chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
    else if ('openShortcutSettings' in chrome.commands) await chrome.commands.openShortcutSettings();
    else document.getElementById('shortcut-help').hidden = false;
  });
  const commands = await chrome.commands?.getAll() ?? [];
  document.getElementById('shortcut-list').replaceChildren(...commands.map(({ name, description, shortcut }) => {
    const row = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = names[name] ?? description;
    const key = document.createElement(shortcut ? 'kbd' : 'span');
    if (shortcut) key.className = 'wg-keycap';
    key.textContent = shortcut || 'Not set';
    row.append(label, key);
    return row;
  }));
}

function initializeMarkdownCopier() {
  document.getElementById('copy-markdown-btn').addEventListener('click', async () => {
    const target = WGUrls.web(state.currentUrl);
    if (!state.currentTab?.title || !target) {
      showToast('Open a web page to copy a Markdown link.', 'warning');
      return;
    }
    const link = `[${state.currentTab.title}](${target.href})`;
    try {
      if (!await copyToClipboard(link)) throw new Error('Clipboard unavailable');
      await chrome.storage.local.set({ lastCopiedMarkdown: link });
      showToast('Copied as Markdown.', 'success');
    } catch (error) {
      showToast('Could not copy the Markdown link.', 'error');
    }
  });
}

// Published versions through 4.2.0 stored the scratchpad under quickNotesText.
async function loadNotes() {
  const read = async () => {
    const { quickNotes, quickNotesText } = await chrome.storage.local.get(['quickNotes', 'quickNotesText']);
    const notes = typeof quickNotes === 'string' ? quickNotes : '';
    if (typeof quickNotesText !== 'string') return notes;
    const missing = quickNotesText.trim() && !notes.includes(quickNotesText);
    const merged = missing ? [notes, quickNotesText].filter(Boolean).join('\n\n') : notes;
    if (merged !== notes) await chrome.storage.local.set({ quickNotes: merged });
    // Remove the old copy only after the current key holds its text.
    await chrome.storage.local.remove('quickNotesText');
    return merged;
  };
  // The popup and a dashboard tab can open together.
  return globalThis.navigator?.locks ? navigator.locks.request('wg-notes-upgrade', read) : read();
}

async function initializeNotes(renderPreview, live = Boolean(renderPreview)) {
  const notes = document.getElementById('quick-notes-textarea');
  const save = document.getElementById('quick-notes-save-btn');
  const append = document.getElementById('quick-notes-append-md-btn');
  const clear = document.getElementById('quick-notes-clear-btn');
  const status = document.getElementById('quick-notes-status');
  const controls = [save, append, clear];
  // The editor accepts typing while its saved text loads. Early input continues after that text.
  controls.forEach(control => control.disabled = true);
  let writeTail = Promise.resolve();
  let pending = 0;
  let unsaved = false;
  let early = '';

  try {
    const saved = await loadNotes();
    early = notes.value;
    notes.value = saved + early;
    renderPreview?.(notes.value);
  } catch (error) {
    notes.readOnly = true;
    renderPreview?.('', true);
    status.textContent = 'Could not load notes. Reopen to retry.';
    showToast(`Could not load notes: ${error.message}`, 'error');
    return;
  }
  controls.forEach(control => control.disabled = false);

  if (live) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local' || !changes.quickNotes || pending || unsaved) return;
      const value = changes.quickNotes.newValue;
      if (notes.value !== value) notes.value = typeof value === 'string' ? value : '';
      renderPreview?.(notes.value);
    });
  }

  function persistNotes() {
    const value = notes.value;
    renderPreview?.(value);
    pending++;
    const write = writeTail.then(async () => {
      try {
        await chrome.storage.local.set({ quickNotes: value });
        unsaved = false;
        return true;
      } catch (error) {
        unsaved = true;
        showToast(`Could not save notes: ${error.message}`, 'error');
        return false;
      } finally {
        pending--;
        if (!pending) status.textContent = unsaved ? 'Draft unsaved. Select Save to retry.' : 'Saved on this device';
      }
    });
    writeTail = write;
    return write;
  }

  notes.addEventListener('input', persistNotes);
  if (early) persistNotes();
  save.addEventListener('click', async () => {
    if (await persistNotes()) showToast('Notes saved.', 'success');
  });
  append.addEventListener('click', async () => {
    try {
      const { lastCopiedMarkdown } = await chrome.storage.local.get('lastCopiedMarkdown');
      if (!lastCopiedMarkdown) {
        showToast('Copy a Markdown link first.', 'info');
        return;
      }
      notes.value += (notes.value ? '\n' : '') + lastCopiedMarkdown;
      await persistNotes();
    } catch (error) {
      showToast(`Could not load the last Markdown link: ${error.message}`, 'error');
    }
  });
  clear.addEventListener('click', () => {
    if (!notes.value || !confirm('Clear all notes?')) return;
    notes.value = '';
    persistNotes();
  });
}

function initializeFocusTimer(overview = false, compact = false) {
  const summary = overview || compact;
  const phaseLabel = document.getElementById('focus-phase-label');
  const timeDisplay = document.getElementById('focus-time');
  const ruler = document.getElementById('focus-progress-ruler');
  const material = document.getElementById('wg-focus-material');
  const focus = document.getElementById('focus-minutes');
  const rest = document.getElementById('break-minutes');
  const start = document.getElementById('focus-start-btn');
  const pause = document.getElementById('focus-pause-btn');
  const reset = document.getElementById('focus-reset-btn');
  const primary = summary && document.getElementById(compact ? 'wg-compact-focus-primary' : 'wg-focus-primary');
  const overviewReset = overview && document.getElementById('wg-focus-reset');
  const overviewStatus = summary && document.getElementById('wg-focus-overview-status');
  const primaryLabel = primary && primary.querySelector('span');
  const primaryIcon = primary && primary.querySelector('use');
  const sites = document.getElementById('focus-blocked-sites');
  const save = document.getElementById('focus-save-sites-btn');
  let current;
  let savedSites = '';
  let submittedSites;
  let tick;
  let busy = false;
  let active = false;
  let revision = 0;
  let refreshPending = false;
  let retried = false;
  let unavailable = false;
  let presentation;

  function visible() {
    return active && !document.hidden;
  }

  function render() {
    clearTimeout(tick);
    const idle = current?.status === 'idle';
    const running = current?.status === 'running';
    const paused = current?.status === 'paused';
    const disabled = busy || !current || unavailable;
    focus.disabled = rest.disabled = start.disabled = disabled || !idle;
    pause.disabled = reset.disabled = disabled || idle;
    sites.disabled = save.disabled = disabled;
    pause.textContent = paused ? 'Resume' : 'Pause';
    if (summary) {
      primary.disabled = !current || unavailable;
      primary.setAttribute('aria-disabled', String(busy));
      if (overviewReset) {
        overviewReset.disabled = !current || idle || unavailable;
        overviewReset.setAttribute('aria-disabled', String(busy));
      }
      const action = running ? 'Pause' : paused ? 'Resume' : 'Start';
      if (primaryLabel.textContent !== action) {
        primaryLabel.textContent = action;
        primaryIcon.setAttribute('href', `assets/icons/line.svg#${running ? 'pause' : 'play'}`);
      }
    }

    ruler.hidden = unavailable || !current;
    if (unavailable) {
      presentation = undefined;
      WGMotion.cancel(material);
      ruler.removeAttribute('data-progress-motion');
      phaseLabel.textContent = 'Focus Timer unavailable. Switch back or reopen to retry.';
      if (summary) overviewStatus.textContent = phaseLabel.textContent;
      timeDisplay.hidden = true;
      if (visible() && !busy && !retried) {
        retried = true;
        tick = setTimeout(() => send('getState'), 1000);
      }
      return;
    }
    if (!current) return;

    const phase = current.phase === 'break' ? 'Break' : 'Focus';
    const now = Date.now();
    const phaseDuration = (phase === 'Break' ? current.breakMinutes : current.focusMinutes) * 60_000;
    const limit = running ? current.deadline - current.startedAt : phaseDuration;
    const remaining = running ? Math.min(limit, current.deadline - now)
      : paused ? current.remainingMs : limit;
    const totalSeconds = Number.isFinite(remaining) ? Math.ceil(Math.max(0, remaining) / 1000) : 0;
    const time = [Math.floor(totalSeconds / 60), totalSeconds % 60]
      .map(value => String(value).padStart(2, '0')).join(':');
    const label = `${phase}${paused ? ' (paused)' : ''} `;
    if (phaseLabel.textContent !== label) phaseLabel.textContent = label;
    if (summary) {
      const phaseStatus = paused ? 'Paused' : running ? 'Running' : 'Ready';
      const status = compact && phase === 'Focus' ? phaseStatus : `${phase} · ${phaseStatus}`;
      if (overviewStatus.textContent !== status) overviewStatus.textContent = status;
    }
    timeDisplay.textContent = time;
    timeDisplay.dateTime = `PT${totalSeconds}S`;
    timeDisplay.hidden = false;
    const progress = WGDesign.normalizeProgress(phaseDuration > 0 ? 1 - remaining / phaseDuration : 0);
    const prior = presentation;
    const samePhase = prior?.phase === current.phase;
    const resetMotion = idle && prior && prior.status !== 'idle';
    const tickMotion = samePhase && running && prior.status === 'running' &&
      progress > prior.progress && now - prior.now <= 1500 && progress - prior.progress < .03;
    ruler.toggleAttribute('data-progress-motion', visible() && (tickMotion || Boolean(resetMotion)));
    WGDesign.setRulerProgress(ruler, progress);

    if (visible()) {
      const phaseChanged = prior && !samePhase && prior.status === 'running';
      if (prior && (prior.status !== current.status || !samePhase)) WGMotion.cancel(material);
      if (phaseChanged || running && prior && prior.status !== 'running') {
        WGMotion.play(material, [
          { transform: 'translateX(-16%)', opacity: 0 },
          { transform: 'translateX(0%)', opacity: phaseChanged ? .60 : prior.status === 'paused' ? .32 : .52, offset: .45 },
          { transform: 'translateX(16%)', opacity: 0 },
        ], phaseChanged ? 'maximum' : 'emphasis', 'mechanical');
      }
      presentation = { status: current.status, phase: current.phase, now, progress };
    }

    if (!visible() || !running || busy) return;
    if (now < current.startedAt || remaining <= 0) {
      send('getState');
    } else {
      tick = setTimeout(render, remaining % 1000 || 1000);
    }
  }

  function update(response) {
    const next = response.state;
    if (!current || next.focusMinutes !== current.focusMinutes) focus.value = next.focusMinutes;
    if (!current || next.breakMinutes !== current.breakMinutes) rest.value = next.breakMinutes;
    current = next;
    const nextSites = response.sites.join('\n');
    if (sites.value === savedSites || sites.value === submittedSites) sites.value = nextSites;
    savedSites = nextSites;
    submittedSites = undefined;
  }

  async function send(command, payload) {
    if (busy || !visible()) return;
    busy = true;
    const requestedRevision = revision;
    render();
    try {
      const response = await chrome.runtime.sendMessage({ action: 'focusTimerCommand', command, payload });
      if (!response?.state || !Array.isArray(response.sites)) {
        throw new Error(response?.error || 'Focus Timer could not be reached.');
      }
      const saved = command === 'saveSites' &&
        (response.success || response.code === 'FOCUS_EFFECTS_PENDING');
      if (saved) submittedSites = payload.sites;
      if (requestedRevision === revision) update(response);
      unavailable = false;
      retried = false;
      if (visible()) {
        if (!response.success) showToast(response.error, 'error');
        else if (saved) showToast(response.ignoredSites
          ? 'Focus block list saved. Invalid lines were skipped.' : 'Focus block list saved.', 'success');
      }
    } catch (error) {
      unavailable = true;
      if (visible() && !retried) showToast(error.message, 'error');
    } finally {
      busy = false;
      if (refreshPending && visible()) {
        refreshPending = false;
        send('getState');
      } else {
        render();
      }
    }
  }

  function refresh() {
    revision++;
    if (!visible()) {
      refreshPending = false;
      presentation = undefined;
      ruler.removeAttribute('data-progress-motion');
      WGMotion.cancel(material);
      clearTimeout(tick);
      return;
    }
    retried = false;
    if (busy) refreshPending = true;
    else send('getState');
  }

  function startPhase() {
    if (!focus.reportValidity() || !rest.reportValidity() || !focus.value || !rest.value) return;
    send('start', { focusMinutes: focus.valueAsNumber, breakMinutes: rest.valueAsNumber });
  }
  const togglePhase = () => send(current?.status === 'paused' ? 'resume' : 'pause');
  start.addEventListener('click', startPhase);
  pause.addEventListener('click', togglePhase);
  if (summary) {
    primary.addEventListener('click', () => {
      if (busy || !current) return;
      if (current.status !== 'idle') togglePhase();
      else if (compact) send('start', { focusMinutes: current.focusMinutes, breakMinutes: current.breakMinutes });
      else startPhase();
    });
    if (overviewReset) overviewReset.addEventListener('click', () => send('reset'));
  }
  reset.addEventListener('click', () => send('reset'));
  save.addEventListener('click', () => send('saveSites', { sites: sites.value }));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes.focusTimerState || changes.focusBlockedSites)) refresh();
  });
  document.addEventListener('visibilitychange', refresh);
  window.addEventListener('pagehide', () => {
    presentation = undefined;
    clearTimeout(tick);
  });
  window.addEventListener('pageshow', event => { if (event.persisted) refresh(); });

  return value => {
    if (active === value) return;
    active = value;
    refresh();
  };
}
