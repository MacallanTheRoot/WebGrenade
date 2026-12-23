// Restored User-Agent profiles and local scratchpad bindings.
const UA_PROFILES = {
  'default': '',
  'chrome-win': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
  'firefox-mac': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:122.0) Gecko/20100101 Firefox/122.0',
  'safari-ios': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
  'edge-win': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36 Edg/121.0.0.0',
  'ie8-winxp': 'Mozilla/4.0 (compatible; MSIE 8.0; Windows NT 5.1)',
  'ie11-win7': 'Mozilla/5.0 (Windows NT 6.1; Trident/7.0; rv:11.0) like Gecko'
};

async function initializeUserAgentSettings() {
  const profile = document.getElementById('ua-switcher');
  const mask = document.getElementById('toggle-browser-mask');
  const apply = document.getElementById('apply-user-agent-btn');
  profile.disabled = mask.disabled = apply.disabled = true;
  try {
    const { selectedUA = 'default', browserMaskEnabled = false } = await chrome.storage.local.get([
      'selectedUA', 'browserMaskEnabled'
    ]);
    profile.value = Object.hasOwn(UA_PROFILES, selectedUA) ? selectedUA : 'default';
    mask.checked = browserMaskEnabled;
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
      showToast(`User-Agent: ${key}`, 'success');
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

async function initializeNotes() {
  const notes = document.getElementById('quick-notes-textarea');
  const save = document.getElementById('quick-notes-save-btn');
  const append = document.getElementById('quick-notes-append-md-btn');
  const clear = document.getElementById('quick-notes-clear-btn');
  const markdown = document.getElementById('copy-markdown-btn');
  const controls = [notes, save, append, clear];
  controls.forEach(control => control.disabled = true);
  markdown.addEventListener('click', async () => {
    const target = WGUrls.web(state.currentUrl);
    if (!state.currentTab?.title || !target) {
      showToast('Open a web page to copy a Markdown link.', 'warning');
      return;
    }
    const link = `[${state.currentTab.title}](${target.href})`;
    try {
      await copyToClipboard(link);
      await chrome.storage.local.set({ lastCopiedMarkdown: link });
      showToast('Copied as Markdown.', 'success');
    } catch (error) {
      showToast('Could not copy the Markdown link.', 'error');
    }
  });

  try {
    const { quickNotes = '' } = await chrome.storage.local.get('quickNotes');
    notes.value = quickNotes;
  } catch (error) {
    showToast(`Could not load notes: ${error.message}`, 'error');
    return;
  }
  controls.forEach(control => control.disabled = false);

  async function persistNotes() {
    try {
      await chrome.storage.local.set({ quickNotes: notes.value });
      return true;
    } catch (error) {
      showToast(`Could not save notes: ${error.message}`, 'error');
      return false;
    }
  }

  notes.addEventListener('input', persistNotes);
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
    notes.value = '';
    persistNotes();
  });
}

function initializeFocusTimer() {
  const display = document.getElementById('focus-timer-display');
  const focus = document.getElementById('focus-minutes');
  const rest = document.getElementById('break-minutes');
  const start = document.getElementById('focus-start-btn');
  const pause = document.getElementById('focus-pause-btn');
  const reset = document.getElementById('focus-reset-btn');
  const sites = document.getElementById('focus-blocked-sites');
  const save = document.getElementById('focus-save-sites-btn');
  let current;
  let tick;
  let busy = false;
  let sitesLoaded = false;

  function render(schedule = true) {
    clearTimeout(tick);
    if (!current) return;

    const idle = current.status === 'idle';
    const running = current.status === 'running';
    const paused = current.status === 'paused';
    focus.disabled = rest.disabled = start.disabled = busy || !idle;
    pause.disabled = reset.disabled = busy || idle;
    sites.disabled = save.disabled = busy;
    pause.textContent = paused ? 'Resume' : 'Pause';

    const remaining = running ? Math.max(0, current.deadline - Date.now())
      : paused ? current.remainingMs : current.focusMinutes * 60_000;
    const totalSeconds = Math.ceil(remaining / 1000);
    const time = [Math.floor(totalSeconds / 60), totalSeconds % 60]
      .map(value => String(value).padStart(2, '0')).join(':');
    const phase = current.phase === 'break' ? 'Break' : 'Focus';
    display.textContent = `${phase}${paused ? ' (paused)' : ''} · ${time}`;

    if (!schedule || !running || busy || document.hidden) return;
    if (remaining > 0) {
      tick = setTimeout(render, remaining % 1000 || 1000);
    } else {
      // Reconcile once when the visible clock reaches the deadline. The alarm
      // independently handles transitions when the popup is closed.
      send('getState');
    }
  }

  function update(next) {
    if (!current || next.focusMinutes !== current.focusMinutes) focus.value = next.focusMinutes;
    if (!current || next.breakMinutes !== current.breakMinutes) rest.value = next.breakMinutes;
    current = next;
  }

  async function send(command, payload) {
    if (busy) return;
    busy = true;
    render();
    let failed = false;
    try {
      const response = await chrome.runtime.sendMessage({ action: 'focusTimerCommand', command, payload });
      if (!response?.success) throw new Error(response?.error || 'Focus Timer could not be reached.');
      if (!sitesLoaded || command === 'saveSites') {
        sites.value = response.sites.join('\n');
        sitesLoaded = true;
      }
      update(response.state);
      if (command === 'saveSites') showToast('Focus block list saved.', 'success');
    } catch (error) {
      failed = true;
      showToast(error.message, 'error');
    } finally {
      busy = false;
      const expired = failed && command === 'getState' && current?.status === 'running' &&
        current.deadline <= Date.now();
      render(!expired);
      if (failed && (!current || expired)) {
        display.textContent = 'Focus Timer unavailable. Reopen to retry.';
      }
    }
  }

  start.addEventListener('click', () => {
    if (!focus.reportValidity() || !rest.reportValidity() || !focus.value || !rest.value) return;
    send('start', { focusMinutes: focus.valueAsNumber, breakMinutes: rest.valueAsNumber });
  });
  pause.addEventListener('click', () => send(current.status === 'paused' ? 'resume' : 'pause'));
  reset.addEventListener('click', () => send('reset'));
  save.addEventListener('click', () => send('saveSites', { sites: sites.value }));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    const next = changes.focusTimerState?.newValue;
    if (next?.version === 1) {
      update(next);
      render();
    }
    const updatedSites = changes.focusBlockedSites;
    if (updatedSites && Array.isArray(updatedSites.newValue) &&
        sites.value === (Array.isArray(updatedSites.oldValue) ? updatedSites.oldValue.join('\n') : '')) {
      sites.value = updatedSites.newValue.join('\n');
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearTimeout(tick);
    else send('getState');
  });
  send('getState');
}
