/* Browser-action presentation. Module operations stay in the existing controllers. */
const WGCompact = (() => {
  const byId = id => document.getElementById(id);
  const { compactHome, compactTools, compactRoutes, favorites, compactSearch } = WGRoutes;
  let invoker;
  let route;
  let homeScroll = 0;
  let closeSearch;

  function button(entry, directory = false) {
    const control = document.createElement('button');
    control.type = 'button';
    control.dataset.popupRoute = entry.id;
    if (entry.target) control.dataset.popupTarget = entry.target;
    if (directory) {
      control.classList.add('wg-compact-directory-item');
      if (!entry.target) {
        control.classList.add('sidebar-btn');
        control.dataset.module = entry.id;
      }
    }
    const label = document.createElement('span');
    label.textContent = entry.label;
    control.append(WGDashboard.icon(entry.icon), label);
    return control;
  }

  function setupSearch() {
    const input = byId('wg-compact-query');
    const field = input.closest('.wg-compact-search');
    const list = byId('wg-compact-results');
    const status = byId('wg-compact-search-status');
    let results = [];
    let selected = -1;

    function close() {
      list.hidden = true;
      list.replaceChildren();
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
      status.classList.add('wg-visually-hidden');
      status.textContent = '';
      results = [];
      selected = -1;
    }

    function select(index) {
      list.children[selected]?.setAttribute('aria-selected', 'false');
      selected = index;
      const option = list.children[selected];
      if (!option) return;
      option.setAttribute('aria-selected', 'true');
      input.setAttribute('aria-activedescendant', option.id);
      option.scrollIntoView({ block: 'nearest' });
    }

    function render() {
      if (!input.value.trim()) return close();
      results = WGRoutes.search(input.value, compactSearch);
      list.replaceChildren(...results.map((entry, index) => {
        const option = document.createElement('li');
        option.id = `wg-compact-result-${index}`;
        option.dataset.index = String(index);
        option.setAttribute('role', 'option');
        option.setAttribute('aria-selected', 'false');
        option.append(WGDashboard.icon(entry.icon), document.createTextNode(entry.label));
        return option;
      }));
      list.hidden = results.length === 0;
      input.setAttribute('aria-expanded', String(!list.hidden));
      input.removeAttribute('aria-activedescendant');
      selected = -1;
      if (results.length) select(0);
      status.classList.toggle('wg-visually-hidden', Boolean(results.length));
      status.textContent = results.length ? `${results.length} ${results.length === 1 ? 'tool' : 'tools'} found` : 'No tools found';
    }

    function activate(index) {
      const entry = results[index];
      if (!entry) return;
      input.value = '';
      close();
      navigate(entry.id, entry.target, input);
    }

    input.addEventListener('input', render);
    input.addEventListener('focus', render);
    input.addEventListener('keydown', event => {
      if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key === 'Escape' && input.value) {
        event.preventDefault();
        event.stopPropagation();
        input.value = '';
        close();
      } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        if (!results.length && input.value) render();
        if (!results.length) return;
        event.preventDefault();
        select(WGRoutes.move(selected, event.key === 'ArrowDown' ? 1 : -1, results.length));
      } else if (event.key === 'Enter' && selected >= 0) {
        event.preventDefault();
        activate(selected);
      }
    });
    list.addEventListener('mousedown', event => event.preventDefault());
    list.addEventListener('click', event => {
      const option = event.target.closest('[role="option"]');
      if (option) activate(Number(option.dataset.index));
    });
    field.addEventListener('focusout', event => {
      if (!field.contains(event.relatedTarget)) close();
    });
    closeSearch = close;
  }

  function navigate(id, target, from) {
    if (route === compactHome.id && id !== route) {
      invoker = from;
      homeScroll = byId('wg-main').scrollTop;
    }
    WGDashboard.navigate(id, target);
    if (id === compactHome.id && invoker?.isConnected && !invoker.disabled) {
      byId('wg-main').scrollTop = homeScroll;
      invoker.focus({ preventScroll: true });
    }
  }

  function initialize() {
    byId('wg-compact-favorites').replaceChildren(...favorites.map(entry => button(entry)));
    const subtools = compactSearch.filter(entry => entry.target &&
      !compactRoutes.some(route => route.id === entry.id && route.label === entry.label));
    byId('wg-compact-directory').replaceChildren(
      ...compactRoutes.map(entry => button(entry, true)),
      ...subtools.map(entry => button(entry, true))
    );
    setupSearch();
    byId('wg-compact-back').addEventListener('click', () => navigate(compactHome.id));
    byId('wg-compact-context').addEventListener('click', event => navigate('link', 'current-url', event.currentTarget));
    byId('wg-main').addEventListener('click', event => {
      const control = event.target.closest('[data-popup-route]');
      if (control) navigate(control.dataset.popupRoute, control.dataset.popupTarget, control);
    });
  }

  function show(id) {
    route = id;
    byId('wg-compact-back').hidden = id === compactHome.id;
    closeSearch();
    const focusHost = byId(id === compactHome.id ? 'wg-compact-focus' : 'wg-utilities-focus');
    const face = byId('wg-focus-face');
    if (face.parentElement !== focusHost) {
      focusHost.prepend(face);
      const actions = byId('wg-compact-focus-actions');
      const settings = byId('wg-compact-focus-settings');
      if (id === compactHome.id) {
        face.insertBefore(actions, byId('focus-progress-ruler'));
        face.insertBefore(settings, byId('focus-progress-ruler'));
      } else {
        byId('wg-compact-focus').append(actions, settings);
      }
    }
  }

  function showContext(tab) {
    const url = WGUrls.web(tab?.url);
    const strip = byId('wg-compact-context');
    const raw = typeof tab?.title === 'string' ? tab.title : '';
    // Normalize display whitespace and isolate direction from the surrounding UI.
    const title = raw.slice(0, 512).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim();
    byId('wg-compact-page-title').textContent = url ? title || url.hostname :
      tab?.url ? 'Tools unavailable on this page' : isSidebarView() ? 'Allow permissions to use page tools' : 'No page access';
    byId('wg-compact-host').textContent = url?.hostname ?? '';
    strip.disabled = !url;
    strip.dataset.contextReady = url ? 'page' : tab?.url ? 'unsupported' : 'missing';
  }

  return Object.freeze({ initialize, show, showContext });
})();

// Both surfaces expose the same saved preferences and explicit, browser-gated tab action.
function initializePageSwitches() {
  const status = document.getElementById('wg-compact-switch-status');
  const switches = [
    { key: 'darkModeEnabled', id: 'toggle-dark-mode', suffix: 'DarkMode', state: 'darkMode', label: 'Dark Mode' },
    { key: 'popupBlockerEnabled', id: 'toggle-popup-killer', suffix: 'PopupBlocker', state: 'popupBlocker', label: 'Popup Blocker' }
  ];
  let available = false;
  let error = '';
  let busy = false;
  let pageUrl;
  let pageTab;
  const changed = new Set();

  // A saved switch does not run on a page without access. Show the page's own state when it is readable.
  async function readPage() {
    const url = state.currentUrl;
    const tabId = state.currentTab?.id;
    for (const entry of switches) entry.page = undefined;
    const page = await readPageState();
    if (busy || !page || state.currentUrl !== url || state.currentTab?.id !== tabId) return;
    for (const entry of switches) entry.page = page[entry.state] === true;
    render();
  }

  function render() {
    if (pageUrl !== state.currentUrl || pageTab !== state.currentTab?.id) {
      pageUrl = state.currentUrl;
      pageTab = state.currentTab?.id;
      error = '';
      readPage();
    }
    const supported = Boolean(WGUrls.web(pageUrl));
    for (const entry of switches) {
      for (const input of entry.inputs) {
        input.checked = entry.page ?? entry.value === true;
        input.disabled = !supported || !available;
        if (busy) input.setAttribute('aria-disabled', 'true');
        else input.removeAttribute('aria-disabled');
      }
    }
    status.textContent = error;
  }

  for (const entry of switches) {
    entry.inputs = [
      document.getElementById(entry.id),
      document.querySelector(`[data-page-switch="${entry.key}"]`)
    ];
    for (const input of entry.inputs) input.addEventListener('change', async () => {
      if (busy || !available || !WGUrls.web(state.currentUrl)) return render();
      const desired = input.checked;
      const previous = entry.page ?? entry.value === true;
      const tabId = state.currentTab?.id;
      const url = state.currentUrl;
      const apply = enabled => sendToPage(tabId, { action: (enabled ? 'enable' : 'disable') + entry.suffix });
      busy = true;
      error = '';
      render();
      try {
        if (desired && entry.key === 'popupBlockerEnabled' && await checkIfWhitelisted(getDomainFromUrl(url))) {
          error = 'Popup Blocker is off for this trusted site. Manage trusted sites in Utilities.';
          throw new Error(error);
        }
        if (state.currentUrl !== url || state.currentTab?.id !== tabId) throw new Error('Page changed');
        const response = await apply(desired);
        if (!response?.success) throw new Error('Could not reach page');
        if (state.currentUrl !== url || state.currentTab?.id !== tabId) throw new Error('Page changed');
        try {
          await chrome.storage.local.set({ [entry.key]: desired });
        } catch {
          const rollback = await apply(previous).catch(() => null);
          error = rollback?.success ? 'Could not save the setting. Try again.' : 'Could not save the setting. Reload the page before retrying.';
          throw new Error(error);
        }
        entry.value = desired;
        entry.page = desired;
      } catch {
        error ||= `Could not apply ${entry.label}. Open a supported page from the toolbar and retry.`;
        if (!input.dataset.pageSwitch) showToast(error, 'warning');
      } finally {
        busy = false;
        render();
      }
    });
  }

  const sync = (changes, area) => {
    if (area !== 'local') return;
    const relevant = switches.filter(entry => Object.hasOwn(changes, entry.key));
    if (!relevant.length) return;
    for (const entry of relevant) {
      changed.add(entry.key);
      entry.value = changes[entry.key].newValue;
    }
    render();
    if (!busy) readPage();
  };
  chrome.storage.onChanged.addListener(sync);
  window.addEventListener('pagehide', () => chrome.storage.onChanged.removeListener(sync), { once: true });
  chrome.storage.local.get(switches.map(entry => entry.key)).then(saved => {
    for (const entry of switches) {
      if (!changed.has(entry.key)) entry.value = saved[entry.key];
    }
    available = true;
  }).catch(() => {
    error = 'Could not read page controls. Reopen WebGrenade to retry.';
  }).finally(render);
  render();
  return render;
}
