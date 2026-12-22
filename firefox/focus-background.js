// Keep this file identical in both distribution roots.
(() => {
  const api = globalThis.browser ?? chrome;
  const alarmName = 'wg-focus-transition';
  const stateKey = 'focusTimerState';
  const sitesKey = 'focusBlockedSites';
  const minute = 60_000;
  const ruleId = 3000;
  const maxSites = 200;
  const dnr = api.declarativeNetRequest;
  let pending = Promise.resolve();
  let legacyRulesChecked = false;

  function duration(value, max, fallback) {
    return Number.isInteger(value) && value >= 1 && value <= max ? value : fallback;
  }

  function phaseLength(state, phase = state.phase) {
    return (phase === 'break' ? state.breakMinutes : state.focusMinutes) * minute;
  }

  function restore(saved, now) {
    const state = {
      version: 1,
      status: 'idle',
      phase: 'focus',
      deadline: null,
      remainingMs: 0,
      focusMinutes: duration(saved?.focusMinutes, 120, 25),
      breakMinutes: duration(saved?.breakMinutes, 60, 5)
    };
    if (!['focus', 'break'].includes(saved?.phase)) return state;

    const maxRemaining = phaseLength(state, saved.phase);
    if (saved.version === 1 && saved.status === 'running' &&
        Number.isSafeInteger(saved.deadline) && saved.deadline > 0 &&
        saved.deadline <= now + maxRemaining) {
      return { ...state, status: 'running', phase: saved.phase, deadline: saved.deadline };
    }

    // A legacy paused snapshot has no deadline but does have an explicit remainder.
    // An active legacy snapshot cannot tell us how much time elapsed after it was saved.
    const paused = saved.version === 1 ? saved.status === 'paused'
      : saved.version === undefined && saved.isRunning === true && saved.isPaused === true;
    if (paused && Number.isSafeInteger(saved.remainingMs) &&
        saved.remainingMs > 0 && saved.remainingMs <= maxRemaining) {
      return { ...state, status: 'paused', phase: saved.phase, remainingMs: saved.remainingMs };
    }
    return state;
  }

  function advance(state, now) {
    if (state.status !== 'running' || now < state.deadline) return state;

    // Anchor cycles to the previous deadline and skip whole cycles in constant time.
    const next = state.phase === 'focus' ? 'break' : 'focus';
    const nextLength = phaseLength(state, next);
    const cycle = nextLength + phaseLength(state);
    const elapsed = now - state.deadline;
    const cycleStart = now - (elapsed % cycle);
    if (now < cycleStart + nextLength) {
      return { ...state, phase: next, deadline: cycleStart + nextLength };
    }
    return { ...state, deadline: cycleStart + cycle };
  }

  function normalizeHost(entry) {
    if (typeof entry !== 'string') return null;
    const value = entry.trim().replace(/^\*\./, '');
    if (!value || /[\s\\]/.test(value) || /^(?!https?:)[a-z][a-z0-9+.-]*:\/\//i.test(value)) return null;
    try {
      const url = new URL(/^https?:\/\//i.test(value) ? value : 'https://' + value);
      const host = url.hostname.replace(/\.$/, '');
      if (url.username || url.password || host.length > 253 ||
          !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
        return null;
      }
      return host;
    } catch {
      return null;
    }
  }

  function normalizeSites(entries) {
    return Array.isArray(entries)
      ? [...new Set(entries.map(normalizeHost).filter(Boolean))].slice(0, maxSites)
      : [];
  }

  async function removeLegacyRules() {
    if (legacyRulesChecked) return;
    const rules = await dnr.getDynamicRules();
    const removeRuleIds = rules.filter(rule =>
      rule.id >= ruleId && rule.id < ruleId + maxSites &&
      rule.priority === 10 && rule.action.type === 'block' &&
      rule.condition.urlFilter?.startsWith('||') && rule.condition.urlFilter.endsWith('^') &&
      rule.condition.resourceTypes?.length === 2 &&
      rule.condition.resourceTypes.includes('main_frame') &&
      rule.condition.resourceTypes.includes('sub_frame')
    ).map(rule => rule.id);
    if (removeRuleIds.length) await dnr.updateDynamicRules({ removeRuleIds });
    legacyRulesChecked = true;
  }

  async function reconcileBlocking(sites) {
    const rules = await dnr.getSessionRules();
    // This ID is reserved for Focus. Other session and dynamic rules are independent.
    const rule = rules.find(candidate => candidate.id === ruleId);
    const desired = sites.slice().sort();
    if (rule?.action.type === 'block' && rule.priority === 10 &&
        rule.condition.resourceTypes?.length === 2 &&
        rule.condition.resourceTypes.includes('main_frame') &&
        rule.condition.resourceTypes.includes('sub_frame') &&
        JSON.stringify(rule.condition.requestDomains?.slice().sort()) === JSON.stringify(desired)) {
      return;
    }
    if (!rule && !desired.length) return;

    await dnr.updateSessionRules({
      removeRuleIds: rule ? [ruleId] : [],
      addRules: desired.length ? [{
        id: ruleId,
        priority: 10,
        action: { type: 'block' },
        condition: { requestDomains: desired, resourceTypes: ['main_frame', 'sub_frame'] }
      }] : []
    });
  }

  async function notifyTransition(phase) {
    const isBreak = phase === 'break';
    try {
      await api.notifications.create('wg-focus-phase', {
        type: 'basic',
        iconUrl: 'icons/icon-128.png',
        title: isBreak ? 'WebGrenade Focus: Break Time' : 'WebGrenade Focus: Focus Time',
        message: isBreak ? 'Focus session finished. Time for a break.' : 'Break finished. Back to focus.'
      });
    } catch (error) {
      console.warn('Focus notification delivery failed:', error.message);
    }
  }

  async function reconcile(command, payload) {
    const data = await api.storage.local.get([stateKey, sitesKey]);
    const saved = data[stateKey];
    const changes = {};
    let sites = normalizeSites(data[sitesKey]);
    const now = Date.now();
    const restored = restore(saved, now);
    let state = advance(restored, now);
    const transitioned = state !== restored;

    switch (command) {
      case 'start':
        if (state.status !== 'idle') break;
        state.focusMinutes = duration(payload?.focusMinutes, 120, state.focusMinutes);
        state.breakMinutes = duration(payload?.breakMinutes, 60, state.breakMinutes);
        state.status = 'running';
        state.deadline = now + phaseLength(state);
        break;
      case 'pause':
        if (state.status !== 'running') break;
        state.status = 'paused';
        state.remainingMs = state.deadline - now;
        state.deadline = null;
        break;
      case 'resume':
        if (state.status !== 'paused') break;
        state.status = 'running';
        state.deadline = now + state.remainingMs;
        state.remainingMs = 0;
        break;
      case 'reset':
        state = { ...state, status: 'idle', phase: 'focus', deadline: null, remainingMs: 0 };
        break;
      case 'saveSites': {
        if (typeof payload?.sites !== 'string' || payload.sites.length > 65_536) {
          return { success: false, error: 'Block list is too long.' };
        }
        const hosts = payload.sites.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(normalizeHost);
        sites = [...new Set(hosts)];
        if (sites.includes(null) || sites.length > maxSites) {
          return { success: false, error: 'Enter up to 200 valid hosts, one per line.' };
        }
        if (JSON.stringify(data[sitesKey]) !== JSON.stringify(sites)) changes[sitesKey] = sites;
        break;
      }
      case 'getState':
        break;
      default:
        return { success: false, error: 'Unknown Focus command.' };
    }

    if ((saved !== undefined || state.status !== 'idle') &&
        (Object.keys(saved ?? {}).length !== Object.keys(state).length ||
         Object.entries(state).some(([key, value]) => saved?.[key] !== value))) {
      changes[stateKey] = state;
    }

    const alarm = await api.alarms.get(alarmName);
    const running = state.status === 'running';
    // Schedule before persisting a running state so an interrupted write can be reconciled.
    if (running && (alarm?.scheduledTime !== state.deadline || alarm.periodInMinutes)) {
      await api.alarms.create(alarmName, { when: state.deadline });
    }
    if (Object.keys(changes).length) await api.storage.local.set(changes);
    await removeLegacyRules();
    await reconcileBlocking(running && state.phase === 'focus' ? sites : []);
    if (!running && alarm) await api.alarms.clear(alarmName);

    // The advanced deadline is persisted first. Duplicate wakeups won't replay it.
    if (transitioned && running) await notifyTransition(state.phase);
    if (command === 'reset') {
      try {
        await api.notifications.clear('wg-focus-phase');
      } catch (error) {
        console.warn('Could not clear Focus notification:', error.message);
      }
    }
    return { success: true, state, sites };
  }

  function queue(command = 'getState', payload) {
    const result = pending.then(() => reconcile(command, payload));
    pending = result.catch(async error => {
      console.error('Focus reconciliation failed:', error.message);
      // A transient API failure must not leave stale blocking until the next popup.
      try {
        await api.alarms.create(alarmName, { when: Date.now() + minute });
      } catch (retryError) {
        console.error('Could not schedule Focus recovery:', retryError.message);
      }
    });
    return result;
  }

  function wake() {
    queue().catch(() => {});
  }

  api.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === alarmName) wake();
  });
  api.runtime.onStartup.addListener(wake);
  api.runtime.onMessage.addListener((request, sender, respond) => {
    if (request?.action !== 'focusTimerCommand' ||
        sender.url?.split(/[?#]/, 1)[0] !== api.runtime.getURL('popup.html')) return;
    queue(request.command, request.payload).then(respond, error => {
      respond({ success: false, error: error.message });
    });
    return true;
  });
  wake();
})();
