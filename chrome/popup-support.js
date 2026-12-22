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
  profile.disabled = mask.disabled = true;
  try {
    const { selectedUA = 'default', browserMaskEnabled = false } = await chrome.storage.local.get([
      'selectedUA', 'browserMaskEnabled'
    ]);
    profile.value = Object.hasOwn(UA_PROFILES, selectedUA) ? selectedUA : 'default';
    mask.checked = browserMaskEnabled;
  } catch (error) {
    console.error('Could not load User-Agent settings:', error);
  } finally {
    profile.disabled = mask.disabled = false;
  }

  async function applyProfile(key, masking) {
    profile.disabled = mask.disabled = true;
    try {
      const ua = UA_PROFILES[key];
      const result = await chrome.runtime.sendMessage({ action: 'setUserAgent', ua });
      if (!result?.success) throw new Error(result?.error || 'User-Agent update failed');
      await chrome.storage.local.set({ selectedUA: key, customUA: ua, browserMaskEnabled: masking });
      if (isInjectableUrl(state.currentUrl)) {
        await chrome.tabs.sendMessage(state.currentTab.id, { action: 'setUA', ua }).catch(() => {});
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
      profile.disabled = mask.disabled = false;
    }
  }

  profile.addEventListener('change', () => applyProfile(profile.value, false));
  mask.addEventListener('change', () => {
    const alternate = navigator.userAgent.includes('Firefox/') ? 'chrome-win' : 'firefox-mac';
    applyProfile(mask.checked ? alternate : 'default', mask.checked);
  });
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
    if (!state.currentTab?.title || !isInjectableUrl(state.currentUrl)) {
      showToast('Open a web page to copy a Markdown link.', 'warning');
      return;
    }
    const link = `[${state.currentTab.title}](${state.currentUrl})`;
    try {
      await copyToClipboard(link);
      await chrome.storage.local.set({ lastCopiedMarkdown: link });
      showToast('Copied as Markdown.', 'success');
    } catch (error) {
      showToast(`Could not copy Markdown: ${error.message}`, 'error');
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
