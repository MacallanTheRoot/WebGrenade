// Keep this file identical in both distribution roots.
(() => {
  const api = globalThis.browser ?? chrome;
  const legacyAlarmName = 'wg-focus-transition';
  const alarmPrefix = legacyAlarmName + ':';
  const runIdPattern = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
  const recoveryName = 'wg-focus-recovery';
  const stateKey = 'focusTimerState';
  const sitesKey = 'focusBlockedSites';
  // Published versions through 4.2.0 kept the chosen durations here.
  const legacyConfigKey = 'focusTimerConfig';
  const minute = 60_000;
  const maxTimestamp = 8_640_000_000_000_000;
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

  function running(state, startedAt, length) {
    return { ...state, status: 'running', startedAt, deadline: startedAt + length, remainingMs: 0 };
  }

  function timestamp(value) {
    return Number.isSafeInteger(value) && value > 0 && value <= maxTimestamp;
  }

  function transitionAlarmName(state) {
    return alarmPrefix + state.runId;
  }

  function ownsTransitionAlarm(name) {
    return name === legacyAlarmName || name.startsWith(alarmPrefix) &&
      runIdPattern.test(name.slice(alarmPrefix.length));
  }

  function restore(saved, now, legacyConfig) {
    const durations = saved?.version === undefined && legacyConfig || saved;
    const state = {
      version: 2,
      status: 'idle',
      phase: 'focus',
      runId: null,
      startedAt: null,
      deadline: null,
      remainingMs: 0,
      focusMinutes: duration(durations?.focusMinutes, 120, 25),
      breakMinutes: duration(durations?.breakMinutes, 60, 5)
    };
    if (!['focus', 'break'].includes(saved?.phase)) return state;

    const maxRemaining = phaseLength(state, saved.phase);
    const versioned = saved.version === 1 || saved.version === 2;
    if (versioned && saved.status === 'running' && timestamp(saved.deadline)) {
      const legacy = saved.version === 1;
      // V1 has no phase anchor. Limit migration of implausibly distant future deadlines.
      const startedAt = legacy ? saved.deadline - maxRemaining : saved.startedAt;
      const recognized = legacy ? saved.deadline <= now + maxRemaining + 24 * 60 * minute
        : typeof saved.runId === 'string' && runIdPattern.test(saved.runId);
      if (recognized && timestamp(startedAt) && startedAt < saved.deadline &&
          saved.deadline - startedAt <= maxRemaining) {
        const runId = legacy ? crypto.randomUUID() : saved.runId;
        return running({ ...state, phase: saved.phase, runId }, startedAt, saved.deadline - startedAt);
      }
    }

    // A legacy paused snapshot has no deadline but does have an explicit remainder.
    // An active legacy snapshot cannot tell us how much time elapsed after it was saved.
    const paused = versioned ? saved.status === 'paused'
      : saved.version === undefined && saved.isRunning === true && saved.isPaused === true;
    if (paused && Number.isSafeInteger(saved.remainingMs) &&
        saved.remainingMs > 0 && saved.remainingMs <= maxRemaining) {
      return { ...state, status: 'paused', phase: saved.phase, remainingMs: saved.remainingMs };
    }
    return state;
  }

  function advance(state, now) {
    // Anchor cycles to the previous deadline and skip whole cycles in constant time.
    const next = state.phase === 'focus' ? 'break' : 'focus';
    const nextLength = phaseLength(state, next);
    const cycle = nextLength + phaseLength(state);
    const elapsed = now - state.deadline;
    const cycleStart = now - (elapsed % cycle);
    if (now < cycleStart + nextLength) {
      return running({ ...state, phase: next }, cycleStart, nextLength);
    }
    return running(state, cycleStart + nextLength, cycle - nextLength);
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
      rule.priority === 10 && rule.action?.type === 'block' &&
      rule.condition?.urlFilter?.startsWith('||') && rule.condition.urlFilter.endsWith('^') &&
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
    if (rule?.action?.type === 'block' && rule.priority === 10 &&
        Object.keys(rule.condition ?? {}).every(key => ['requestDomains', 'resourceTypes'].includes(key)) &&
        rule.condition?.resourceTypes?.length === 2 &&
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

  async function reconcileNotification(reset, phase) {
    try {
      if (!api.notifications || !await WGAccess.contains('notifications')) return;
      if (reset) {
        await api.notifications.clear('wg-focus-phase');
        return;
      }
      const isBreak = phase === 'break';
      await api.notifications.create('wg-focus-phase', {
        type: 'basic',
        iconUrl: 'icons/icon-128.png',
        title: isBreak ? 'WebGrenade Focus: Break Time' : 'WebGrenade Focus: Focus Time',
        message: isBreak ? 'Focus session finished. Time for a break.' : 'Break finished. Back to focus.'
      });
    } catch {
      console.warn('Focus notification operation failed.');
    }
  }

  async function reconcileAlarm(state) {
    const desired = state.status === 'running' ? transitionAlarmName(state) : null;
    const alarms = (await api.alarms.getAll()).filter(alarm => ownsTransitionAlarm(alarm.name));
    for (const alarm of alarms) {
      if (alarm.name !== desired) await api.alarms.clear(alarm.name);
    }
    const current = alarms.find(alarm => alarm.name === desired);
    if (desired && (current?.scheduledTime !== state.deadline || current.periodInMinutes)) {
      await api.alarms.create(desired, { when: state.deadline });
    }
  }

  async function attempt(label, operation) {
    try {
      await operation();
      return true;
    } catch {
      console.warn(`Focus ${label} failed.`);
      return false;
    }
  }

  async function scheduleRecovery() {
    if (!await api.alarms.get(recoveryName)) {
      await api.alarms.create(recoveryName, { when: Date.now() + minute });
    }
  }

  function sameState(saved, state) {
    return Object.keys(saved ?? {}).length === Object.keys(state).length &&
      Object.entries(state).every(([key, value]) => saved?.[key] === value);
  }

  async function reconcile(command, payload, alarm) {
    const data = await api.storage.local.get([stateKey, sitesKey, legacyConfigKey]);
    const saved = data[stateKey];
    const changes = {};
    let sites = normalizeSites(data[sitesKey]);
    let ignoredSites = 0;
    let inputError;
    const now = Date.now();
    const restored = restore(saved, now, data[legacyConfigKey]);
    let state = restored;
    let transitioned = false;
    const recovery = alarm?.name === recoveryName;
    const currentWake = !alarm ||
      alarm.name === transitionAlarmName(restored) && alarm.scheduledTime === restored.deadline;
    if (state.status === 'running' && !recovery && currentWake) {
      if (now < state.startedAt) {
        state = running({ ...state, runId: crypto.randomUUID() }, now, state.deadline - state.startedAt);
      } else if (now >= state.deadline) {
        state = advance(state, now);
        transitioned = true;
      }
    }

    switch (command) {
      case 'start':
        if (state.status !== 'idle') break;
        state = {
          ...state,
          runId: crypto.randomUUID(),
          focusMinutes: duration(payload?.focusMinutes, 120, state.focusMinutes),
          breakMinutes: duration(payload?.breakMinutes, 60, state.breakMinutes)
        };
        state = running(state, now, phaseLength(state));
        break;
      case 'pause':
        if (state.status !== 'running') break;
        state.status = 'paused';
        state.remainingMs = state.deadline - now;
        state.runId = null;
        state.startedAt = null;
        state.deadline = null;
        break;
      case 'resume':
        if (state.status !== 'paused') break;
        state = running({ ...state, runId: crypto.randomUUID() }, now, state.remainingMs);
        break;
      case 'reset':
        state = { ...state, status: 'idle', phase: 'focus', runId: null, startedAt: null, deadline: null, remainingMs: 0 };
        break;
      case 'saveSites': {
        if (typeof payload?.sites !== 'string' || payload.sites.length > 65_536) {
          inputError = 'Block list is too long.';
          break;
        }
        const hosts = payload.sites.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(normalizeHost);
        const valid = [...new Set(hosts.filter(Boolean))];
        if ((!valid.length && hosts.length) || valid.length > maxSites) {
          inputError = 'Enter up to 200 valid hosts, one per line.';
          break;
        }
        ignoredSites = hosts.filter(host => host === null).length;
        sites = valid;
        break;
      }
      case 'getState':
        break;
      default:
        return { success: false, error: 'Unknown Focus command.' };
    }

    if ((saved !== undefined || state.status !== 'idle') && !sameState(saved, state)) {
      changes[stateKey] = state;
    }
    if ((data[sitesKey] !== undefined || command === 'saveSites' && !inputError) &&
        JSON.stringify(data[sitesKey]) !== JSON.stringify(sites)) {
      changes[sitesKey] = sites;
    }

    if (Object.keys(changes).length) {
      // An interrupted update can leave browser effects behind after storage commits.
      if (!recovery) await attempt('recovery scheduling', scheduleRecovery);
      await api.storage.local.set(changes);
    }
    const alarmReady = await attempt('transition scheduling', () => reconcileAlarm(state));
    const legacyReady = await attempt('legacy block cleanup', removeLegacyRules);
    const blockingReady = await attempt('site blocking', () =>
      reconcileBlocking(state.status === 'running' && state.phase === 'focus' ? sites : []));
    const repaired = alarmReady && legacyReady && blockingReady;

    if (repaired) {
      await attempt('recovery cleanup', async () => {
        if (await api.alarms.get(recoveryName)) await api.alarms.clear(recoveryName);
      });
    } else if (!recovery) {
      await attempt('recovery scheduling', scheduleRecovery);
    }
    // Notification delivery is best effort after committing the transition.
    if (command === 'reset' || transitioned && state.status === 'running') {
      await reconcileNotification(command === 'reset', state.phase);
    }

    if (inputError) return { success: false, error: inputError, state, sites };
    if (!repaired) {
      return { success: false, code: 'FOCUS_EFFECTS_PENDING',
        error: 'Focus state saved. Alarm or site blocking needs recovery.', state, sites };
    }
    return { success: true, state, sites, ignoredSites };
  }

  function queue(command, payload, alarm) {
    const result = pending.then(() => reconcile(command, payload, alarm)).catch(async () => {
      console.warn('Focus state could not be read or saved.');
      if (alarm?.name !== recoveryName) await attempt('recovery scheduling', scheduleRecovery);
      return { success: false, code: 'FOCUS_STORAGE_FAILED', error: 'Could not read or save Focus state. Try again.' };
    });
    pending = result;
    return result;
  }

  function wake(alarm) {
    return queue('getState', undefined, alarm);
  }

  api.alarms.onAlarm.addListener(alarm => {
    if (ownsTransitionAlarm(alarm.name) || alarm.name === recoveryName) return wake(alarm);
  });
  api.runtime.onStartup.addListener(() => wake());
  api.runtime.onInstalled.addListener(() => wake());
  globalThis.wgFocusCommand = (command, payload) => queue(command, payload);
})();
