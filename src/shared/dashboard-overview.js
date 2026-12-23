/* Overview presentation. Page access stays with the existing popup controllers. */
const WGOverview = (() => {
  'use strict';

  const byId = id => document.getElementById(id);
  const element = (tag, text) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  let initialized = false;
  let shownTools;

  function renderNotes(value, failed = false) {
    if (!document.documentElement.classList.contains('wg-fullview')) return;
    const preview = byId('wg-overview-notes-text');
    const empty = byId('wg-overview-notes-empty');
    preview.textContent = value.length > 480 ? value.slice(0, 480) + '…' : value;
    preview.hidden = !value.trim();
    empty.hidden = !preview.hidden;
    empty.textContent = failed ? 'Could not load notes' : 'No notes yet';
  }

  function setupContext() {
    const form = byId('wg-context-form');
    const input = byId('wg-context-url');
    const result = byId('wg-context-code');
    const status = byId('wg-context-status');

    function clear() {
      result.replaceChildren();
      result.hidden = true;
      status.textContent = '';
      input.removeAttribute('aria-invalid');
    }

    function address() {
      const value = input.value.trim();
      const url = WGUrls.web(value);
      if (!url) {
        input.setAttribute('aria-invalid', 'true');
        status.textContent = value ? 'Enter a valid HTTP or HTTPS address' : 'Paste a web address first';
        input.focus();
      }
      return url;
    }

    input.addEventListener('input', clear);
    byId('wg-context-copy').addEventListener('click', async () => {
      const url = address();
      if (!url) return;
      const submitted = input.value;
      try {
        await navigator.clipboard.writeText(url.href);
        if (input.value === submitted) status.textContent = `Link copied · ${url.hostname}`;
      } catch {
        if (input.value === submitted) status.textContent = 'Could not copy the link';
      }
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      const url = address();
      if (!url) return;
      try {
        result.replaceChildren(WGQR.render(url.href));
        result.hidden = false;
        status.textContent = `QR code for ${url.hostname}`;
      } catch (error) {
        status.textContent = error instanceof WGQR.InputError ? error.message : 'Could not generate a QR code';
      }
    });
    return clear;
  }

  function renderLayout(layout, animate = false) {
    const grid = byId('wg-overview-grid');
    const before = animate && WGMotion.measure(grid);
    const panels = new Map([...grid.children].map(panel => [panel.dataset.widget, panel]));
    layout.widgets.forEach(({ id, visible, size }, index) => {
      const panel = panels.get(id);
      // Keep focused controls and the live timer node in place when their position did not change.
      if (grid.children[index] !== panel) grid.insertBefore(panel, grid.children[index]);
      panel.hidden = !visible;
      panel.dataset.size = size;
      delete panel.dataset.pair;
    });
    // Pair adjacent, visible cards only. A lone card fills its row without reordering the DOM.
    let pending;
    for (const panel of grid.children) {
      if (panel.hidden) continue;
      if (panel.dataset.size === 'pair') {
        if (pending) {
          panel.dataset.pair = pending.dataset.pair = 'true';
          pending = null;
        } else pending = panel;
      } else pending = null;
    }

    const signature = layout.tools.join(' ');
    if (signature === shownTools) {
      if (before) WGMotion.reposition(grid, before);
      return;
    }
    shownTools = signature;
    const strip = byId('wg-quick-tools');
    const links = layout.tools.map(key => {
      const tool = WGLayout.favorites.find(entry => entry.key === key);
      const link = element('a');
      link.href = `?view=full&module=${tool.id}`;
      link.dataset.route = tool.id;
      if (tool.target) link.dataset.target = tool.target;
      link.append(WGDashboard.icon(tool.icon), element('span', tool.label));
      return link;
    });
    if (!links.length) {
      const button = element('button', 'Add shortcuts');
      button.type = 'button';
      button.addEventListener('click', openCustomize);
      links.push(button);
    }
    strip.dataset.count = String(links.length);
    strip.replaceChildren(...links);
    if (before) WGMotion.reposition(grid, before);
  }

  function action(label, command, id, icon, disabled = false) {
    const button = element('button');
    button.type = 'button';
    button.className = 'wg-icon-button';
    button.dataset.command = command;
    button.dataset.item = id;
    button.setAttribute('aria-label', label);
    button.title = label;
    button.disabled = disabled;
    button.append(WGDashboard.icon(icon));
    return button;
  }

  let openCustomize;

  function setupCustomize(clearContext) {
    const trigger = byId('wg-customize');
    const dialog = byId('wg-customize-dialog');
    const widgets = byId('wg-customize-widgets');
    const tools = byId('wg-customize-tools');
    const choices = byId('wg-customize-tool-option');
    const add = byId('wg-customize-add-tool');
    const apply = byId('wg-customize-apply');
    const status = byId('wg-customize-status');
    let saved = WGLayout.defaults();
    let draft;
    let dragged;
    let saving = false;
    let readError = false;
    let invoker;

    const widgetKey = row => row.dataset.widgetRow;
    const shortcutKey = row => row.dataset.shortcut;

    function renderDraft(animate = false) {
      const widgetPositions = animate && WGMotion.measure(widgets, widgetKey);
      const toolPositions = animate && WGMotion.measure(tools, shortcutKey);
      widgets.replaceChildren(...draft.widgets.map((item, index) => {
        const definition = WGLayout.widgets.find(widget => widget.id === item.id);
        const row = element('li');
        row.dataset.widgetRow = item.id;
        const label = element('label');
        const checkbox = element('input');
        checkbox.type = 'checkbox';
        checkbox.checked = item.visible;
        checkbox.disabled = Boolean(definition.required);
        checkbox.addEventListener('change', () => { item.visible = checkbox.checked; });
        label.append(checkbox, element('span', definition.label));
        const handle = element('span');
        handle.className = 'wg-drag-handle';
        handle.draggable = true;
        handle.setAttribute('aria-hidden', 'true');
        handle.append(WGDashboard.icon('drag'));
        const controls = element('div');
        controls.className = 'wg-customize-row-actions';
        if (definition.size === 'pair') {
          const size = element('select');
          size.className = 'input-field';
          size.setAttribute('aria-label', `${definition.label} width`);
          for (const [value, title] of [['pair', 'Side by side'], ['full', 'Full width']]) {
            const option = element('option', title);
            option.value = value;
            size.append(option);
          }
          size.value = item.size;
          size.addEventListener('change', () => { item.size = size.value; });
          controls.append(size);
        }
        controls.append(
          action(`Move ${definition.label} up`, 'up', item.id, 'expand', index === 0),
          action(`Move ${definition.label} down`, 'down', item.id, 'expand', index === draft.widgets.length - 1)
        );
        row.append(handle, label, controls);
        return row;
      }));
      tools.replaceChildren(...draft.tools.map((key, index) => {
        const tool = WGLayout.favorites.find(entry => entry.key === key);
        const row = element('li');
        row.dataset.shortcut = key;
        const controls = element('div');
        controls.className = 'wg-customize-row-actions';
        controls.append(
          action(`Move ${tool.label} up`, 'up', key, 'expand', index === 0),
          action(`Move ${tool.label} down`, 'down', key, 'expand', index === draft.tools.length - 1),
          action(`Remove ${tool.label}`, 'remove', key, 'trash')
        );
        row.append(element('span', tool.label), controls);
        return row;
      }));
      const full = draft.tools.length >= WGLayout.maximumTools;
      const selected = choices.value;
      const prompt = element('option', full ? 'Four shortcuts selected' : 'Choose a shortcut');
      prompt.value = '';
      choices.replaceChildren(prompt, ...WGLayout.favorites.filter(tool => !draft.tools.includes(tool.key)).map(tool => {
        const option = element('option', tool.label);
        option.value = tool.key;
        return option;
      }));
      if ([...choices.options].some(option => option.value === selected)) choices.value = selected;
      choices.disabled = full;
      add.disabled = full || !choices.value;
      if (widgetPositions) WGMotion.reposition(widgets, widgetPositions, widgetKey);
      if (toolPositions) WGMotion.reposition(tools, toolPositions, shortcutKey);
    }

    function close() {
      if (saving) return;
      WGMotion.dialogClose(dialog);
    }

    function focusAction(list, id, command) {
      const matches = [...list.querySelectorAll('button:not(:disabled)')].filter(button => button.dataset.item === id);
      (matches.find(button => button.dataset.command === command) || matches[0] ||
        list.querySelector('button:not(:disabled)') || choices).focus();
    }

    function manage(list, items, event) {
      const button = event.target.closest('button[data-command]');
      if (!button) return;
      const { item, command } = button.dataset;
      const index = items.findIndex(value => (value.id ?? value) === item);
      if (index < 0) return;
      const label = button.getAttribute('aria-label');
      if (command === 'remove') {
        items.splice(index, 1);
        renderDraft(true);
        (tools.children[Math.min(index, items.length - 1)]?.querySelector('[data-command="remove"]') || choices).focus();
        status.textContent = `${label.replace('Remove ', '')} removed`;
        return;
      }
      const destination = index + (command === 'up' ? -1 : 1);
      if (WGLayout.move(items, index, destination)) {
        renderDraft(true);
        focusAction(list, item, command);
        status.textContent = `${label.replace(/^Move | (up|down)$/g, '')} moved to position ${destination + 1}`;
      }
    }

    async function load() {
      try {
        const values = await chrome.storage.local.get(WGLayout.key);
        saved = WGLayout.normalize(values[WGLayout.key]);
        readError = false;
        renderLayout(saved);
      } catch {
        readError = true;
        byId('wg-layout-status').textContent = 'Could not load the saved Overview layout';
      }
    }

    const initialLoad = load();
    openCustomize = async event => {
      const control = event.currentTarget;
      await initialLoad;
      if (readError) await load();
      if (dialog.open || trigger.hidden) return;
      status.textContent = readError ? 'Could not load preferences. Close and reopen to retry' : '';
      apply.disabled = readError;
      draft = WGLayout.normalize(saved);
      renderDraft();
      invoker = control;
      WGMotion.dialogOpen(dialog);
      trigger.setAttribute('aria-expanded', 'true');
    };
    trigger.addEventListener('click', openCustomize);
    byId('wg-customize-close').addEventListener('click', close);
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
    dialog.addEventListener('close', () => {
      if (dialog.open) return;
      WGMotion.measure(widgets);
      WGMotion.measure(tools);
      draft = undefined;
      dragged = undefined;
      trigger.setAttribute('aria-expanded', 'false');
      if (!trigger.hidden) (invoker?.isConnected ? invoker : trigger).focus();
    });
    widgets.addEventListener('click', event => manage(widgets, draft.widgets, event));
    tools.addEventListener('click', event => manage(tools, draft.tools, event));
    widgets.addEventListener('dragstart', event => {
      if (!event.target.closest('.wg-drag-handle')) return;
      dragged = event.target.closest('li');
      event.dataTransfer.setData('text/plain', dragged.dataset.widgetRow);
      event.dataTransfer.effectAllowed = 'move';
    });
    widgets.addEventListener('dragend', () => { dragged = undefined; });
    widgets.addEventListener('dragover', event => {
      if (!dragged || !event.target.closest('li')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
    });
    widgets.addEventListener('drop', event => {
      const target = event.target.closest('li');
      if (!dragged || !target) return;
      event.preventDefault();
      const from = draft.widgets.findIndex(widget => widget.id === dragged.dataset.widgetRow);
      const to = draft.widgets.findIndex(widget => widget.id === target.dataset.widgetRow);
      if (WGLayout.move(draft.widgets, from, to)) {
        renderDraft(true);
        status.textContent = `Widget moved to position ${to + 1}`;
      }
      dragged = undefined;
    });
    choices.addEventListener('change', () => { add.disabled = !choices.value; });
    add.addEventListener('click', () => {
      if (!choices.value || draft.tools.includes(choices.value) || draft.tools.length >= WGLayout.maximumTools) return;
      const key = choices.value;
      draft.tools.push(key);
      renderDraft(true);
      focusAction(tools, key, 'remove');
      status.textContent = 'Shortcut added';
    });
    byId('wg-customize-reset-tools').addEventListener('click', () => {
      draft.tools = [...WGLayout.defaultTools];
      renderDraft(true);
      status.textContent = 'Default shortcuts ready to apply';
    });
    byId('wg-customize-reset').addEventListener('click', () => {
      draft = WGLayout.defaults();
      renderDraft(true);
      status.textContent = 'Default layout ready to apply';
    });
    apply.addEventListener('click', async () => {
      if (saving || readError) return;
      const next = WGLayout.normalize(draft);
      if (JSON.stringify(next) === JSON.stringify(saved)) {
        close();
        return;
      }
      saving = true;
      apply.setAttribute('aria-disabled', 'true');
      byId('wg-customize-close').setAttribute('aria-disabled', 'true');
      const body = dialog.querySelector('.wg-customize-body');
      body.inert = true;
      byId('wg-customize-reset').disabled = true;
      status.textContent = 'Saving layout…';
      try {
        await chrome.storage.local.set({ [WGLayout.key]: next });
        saved = next;
        renderLayout(saved, true);
        if (saved.widgets.find(widget => widget.id === 'context').visible === false) clearContext();
        byId('wg-layout-status').textContent = 'Overview layout saved';
        WGMotion.dialogClose(dialog);
      } catch {
        status.textContent = 'Could not save the layout. Try again or cancel';
      } finally {
        saving = false;
        apply.removeAttribute('aria-disabled');
        byId('wg-customize-close').removeAttribute('aria-disabled');
        body.inert = false;
        byId('wg-customize-reset').disabled = false;
      }
    });
  }

  function initialize() {
    if (initialized) return;
    initialized = true;
    renderLayout(WGLayout.defaults());
    setupCustomize(setupContext());
  }

  return Object.freeze({ initialize, renderNotes });
})();
