/* Full dashboard chrome and the shared popup navigation renderer. */
const WGDashboard = (() => {
  'use strict';

  const svgNamespace = 'http://www.w3.org/2000/svg';
  const sprite = 'assets/icons/line.svg#';
  const byId = id => document.getElementById(id);
  const full = () => document.documentElement.classList.contains('wg-fullview');
  const href = route => `?view=full&module=${route}`;
  const routeFromLocation = () => new URLSearchParams(location.search).get('module');
  let activate;

  function icon(name) {
    const svg = document.createElementNS(svgNamespace, 'svg');
    svg.setAttribute('class', 'wg-icon');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.setAttribute('viewBox', '0 0 24 24');
    const use = document.createElementNS(svgNamespace, 'use');
    use.setAttribute('href', sprite + name);
    svg.append(use);
    return svg;
  }

  function populateNavigation() {
    const routes = full() ? WGRoutes.routes : WGRoutes.routes.filter(route => route.popup)
      .sort((a, b) => a.popup[0] - b.popup[0]);
    for (const route of routes) {
      const control = document.createElement(full() ? 'a' : 'button');
      const label = document.createElement('span');
      control.className = 'sidebar-btn wg-nav-item';
      control.dataset.module = route.id;
      control.setAttribute('aria-label', full() ? route.label : route.popup[1]);
      if (full()) {
        control.href = href(route.id);
        control.dataset.route = route.id;
      } else {
        control.type = 'button';
        control.title = route.popup[1];
      }
      label.className = 'wg-nav-label';
      label.textContent = route.label;
      control.append(icon(route.icon), label);
      byId(full() && route.id === 'settings' ? 'wg-nav-system' : 'wg-nav-tools').append(control);
    }
  }

  function setupSidebar(saved) {
    const sidebar = byId('wg-sidebar');
    const toggle = byId('wg-sidebar-toggle');
    const tooltip = byId('wg-sidebar-tooltip');
    const narrow = matchMedia('(max-width: 56rem)');
    let preference = WGRoutes.sidebarPreference(saved);
    let hovered;
    let focused;
    let hideTimeout;
    let suppressed;

    function updateTip() {
      clearTimeout(hideTimeout);
      const trigger = hovered || focused;
      if (sidebar.dataset.collapsed === 'true' && trigger && trigger !== suppressed) {
        const bounds = trigger.getBoundingClientRect();
        tooltip.textContent = trigger.getAttribute('aria-label');
        tooltip.style.left = `${bounds.right - 1}px`;
        tooltip.style.top = `${bounds.top + bounds.height / 2}px`;
        tooltip.hidden = false;
      } else {
        hideTimeout = setTimeout(() => { tooltip.hidden = true; }, 90);
      }
    }

    function render() {
      const collapsed = narrow.matches || preference === 'collapsed';
      sidebar.dataset.collapsed = String(collapsed);
      toggle.setAttribute('aria-expanded', String(!collapsed));
      toggle.setAttribute('aria-label', collapsed ? 'Expand navigation' : 'Collapse navigation');
      toggle.replaceChildren(icon(collapsed ? 'expand' : 'collapse'));
      if (narrow.matches && document.activeElement === toggle) {
        (sidebar.querySelector('[aria-current]') || byId('wg-tool-search')).focus();
      }
      toggle.hidden = narrow.matches;
      tooltip.hidden = true;
    }

    for (const control of sidebar.querySelectorAll('.sidebar-btn')) {
      control.addEventListener('pointerenter', () => { hovered = control; suppressed = null; updateTip(); });
      control.addEventListener('pointerleave', () => { hovered = null; updateTip(); });
      control.addEventListener('focus', () => { focused = control; suppressed = null; updateTip(); });
      control.addEventListener('blur', () => { focused = null; updateTip(); });
    }
    tooltip.addEventListener('pointerenter', () => clearTimeout(hideTimeout));
    tooltip.addEventListener('pointerleave', updateTip);
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !tooltip.hidden && !document.querySelector('dialog[open]')) {
        suppressed = hovered || focused;
        tooltip.hidden = true;
        event.stopPropagation();
      }
    });
    sidebar.addEventListener('scroll', () => { tooltip.hidden = true; }, true);
    toggle.addEventListener('click', () => {
      preference = preference === 'collapsed' ? 'expanded' : 'collapsed';
      render();
      chrome.storage.local.set({ [WGRoutes.preferenceKey]: preference }).catch(() => {
        showToast('Could not save navigation preference', 'warning');
      });
    });
    narrow.addEventListener('change', render);
    render();
  }

  function navigate(route, target, updateHistory = true) {
    if (updateHistory && full() && routeFromLocation() !== route) {
      history.pushState(null, '', href(route));
    }
    const panel = activate(route);
    if (!full() || !panel) return;
    const heading = panel.querySelector('.module-header h1');
    const destination = target && byId(target);
    const focus = destination && panel.contains(destination) ? destination : heading;
    focus?.focus({ preventScroll: true });
    if (focus !== heading) focus?.scrollIntoView({ block: 'nearest' });
  }

  function setupCommandPalette() {
    const dialog = byId('wg-command-palette');
    const trigger = byId('wg-tool-search');
    const input = byId('wg-command-input');
    const list = byId('wg-command-results');
    const status = byId('wg-command-status');
    let results = [];
    let selected = -1;
    let invoker;
    const mac = /mac/i.test(navigator.platform);
    byId('wg-search-key').textContent = mac ? '⌘ K' : 'Ctrl K';
    trigger.setAttribute('aria-keyshortcuts', mac ? 'Meta+K' : 'Control+K');

    function select(index) {
      list.children[selected]?.setAttribute('aria-selected', 'false');
      selected = index;
      const option = list.children[selected];
      if (option) {
        option.setAttribute('aria-selected', 'true');
        input.setAttribute('aria-activedescendant', option.id);
        option.scrollIntoView({ block: 'nearest' });
      } else {
        input.removeAttribute('aria-activedescendant');
      }
    }

    function render() {
      results = WGRoutes.search(input.value);
      const options = results.map((entry, index) => {
        const item = document.createElement('li');
        const title = document.createElement('span');
        const context = document.createElement('small');
        item.id = `wg-command-result-${index}`;
        item.dataset.index = String(index);
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', 'false');
        title.textContent = entry.label;
        context.textContent = entry.target ? WGRoutes.get(entry.id).label : '';
        item.append(icon(entry.icon), title, context);
        return item;
      });
      list.replaceChildren(...options);
      list.hidden = !results.length;
      input.setAttribute('aria-expanded', String(Boolean(results.length)));
      status.textContent = results.length ? `${results.length} tools found` : 'No tools found';
      status.classList.toggle('wg-visually-hidden', Boolean(results.length));
      selected = -1;
      select(WGRoutes.move(selected, 1, results.length));
    }

    function open(from) {
      if (dialog.open) return;
      invoker = from;
      input.value = '';
      dialog.showModal();
      trigger.setAttribute('aria-expanded', 'true');
      render();
      input.focus();
    }

    function close() {
      dialog.close();
      trigger.setAttribute('aria-expanded', 'false');
      input.value = '';
      list.replaceChildren();
      status.textContent = '';
      input.removeAttribute('aria-activedescendant');
      input.setAttribute('aria-expanded', 'false');
      if (invoker instanceof HTMLElement && invoker !== document.body && invoker.isConnected &&
          invoker.getClientRects().length) invoker.focus();
      else trigger.focus();
    }

    function choose() {
      const entry = results[selected];
      if (!entry) return;
      close();
      navigate(entry.id, entry.target);
    }

    trigger.addEventListener('click', () => open(trigger));
    byId('wg-command-close').addEventListener('click', close);
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
    input.addEventListener('input', render);
    input.addEventListener('keydown', event => {
      if (event.isComposing) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        select(WGRoutes.move(selected, event.key === 'ArrowDown' ? 1 : -1, results.length));
      } else if (event.key === 'Enter') {
        event.preventDefault();
        choose();
      }
    });
    list.addEventListener('mousedown', event => event.preventDefault());
    list.addEventListener('click', event => {
      const option = event.target.closest('[role="option"]');
      if (!option) return;
      select(Number(option.dataset.index));
      choose();
    });
    document.addEventListener('keydown', event => {
      if (document.querySelector('dialog[open]') || event.defaultPrevented || event.repeat || event.altKey || event.shiftKey ||
          event.key.toLowerCase() !== 'k' || !(mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) ||
          [...document.querySelectorAll('.modal-overlay')].some(overlay => overlay.getClientRects().length)) return;
      event.preventDefault();
      open(document.activeElement);
    });
  }

  function initialize(onRoute, saved) {
    if (activate) return;
    activate = onRoute;
    populateNavigation();
    if (!full()) {
      byId('wg-module-nav').addEventListener('click', event => {
        const button = event.target.closest('.sidebar-btn');
        if (button) activate(button.dataset.module);
      });
      return;
    }
    setupSidebar(saved);
    setupCommandPalette();
    document.addEventListener('click', event => {
      const link = event.target.closest('a[data-route]');
      if (!link || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey ||
          event.altKey || event.shiftKey) return;
      event.preventDefault();
      navigate(link.dataset.route, link.dataset.target);
    });
    window.addEventListener('popstate', () => {
      navigate(WGRoutes.initial(true, routeFromLocation()), null, false);
    });
    byId('wg-shell-version').textContent = `v${chrome.runtime.getManifest().version}`;
  }

  function ready(route) {
    if (full() && routeFromLocation() !== route) history.replaceState(null, '', href(route));
    byId('wg-shell-loading').hidden = true;
    byId('wg-main').removeAttribute('aria-busy');
    for (const id of ['wg-sidebar', 'wg-toolbar']) byId(id).removeAttribute('inert');
    byId('wg-workspace').dataset.ready = 'true';
  }

  function show(route) {
    for (const control of document.querySelectorAll('.sidebar-btn')) {
      const selected = control.dataset.module === route;
      control.classList.toggle('active', selected);
      if (selected) control.setAttribute('aria-current', 'page');
      else control.removeAttribute('aria-current');
    }
    if (full()) {
      const host = byId(route === 'overview' ? 'wg-overview-focus' : 'wg-utilities-focus');
      const face = byId('wg-focus-face');
      const overview = route === 'overview';
      if (face.parentElement !== host) {
        host.prepend(face);
        const controls = byId('wg-focus-overview-actions');
        if (overview) face.insertBefore(controls, byId('focus-progress-ruler'));
        else byId('wg-overview-focus').append(controls);
      }
      byId('wg-customize').hidden = !overview;
      if (!overview && byId('wg-customize-dialog').open) byId('wg-customize-dialog').close();
      document.title = `${WGRoutes.get(route).label} · WebGrenade`;
    }
  }

  function fail() {
    const loading = byId('wg-shell-loading');
    loading.querySelector('p').textContent = 'Could not load WebGrenade. Reload to try again.';
    const retry = byId('wg-shell-retry');
    retry.hidden = false;
    retry.addEventListener('click', () => location.reload(), { once: true });
    byId('wg-main').removeAttribute('aria-busy');
  }

  return Object.freeze({ initialize, navigate, ready, show, fail, icon });
})();
