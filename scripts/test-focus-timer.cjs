const assert = require('node:assert/strict');
const { loadBackground, loadShared, isSharedRuntimeFile } = require('../tests/helpers/runtime.cjs');
const { test } = require('node:test');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');

const minute = 60_000;
const alarmName = 'wg-focus-transition:';
const recoveryName = 'wg-focus-recovery';

function fixture(initial = {}, distribution = 'chrome') {
  const extensionRoot = (distribution === 'chrome' ? 'chrome' : 'moz') + '-extension://fixture/';
  const popupSender = { id: 'fixture', url: extensionRoot + 'popup.html' };
  const delays = new Map();
  const failures = new Map();
  const storage = structuredClone(initial);
  const alarms = new Map();
  const dynamic = new Map();
  const session = new Map();
  const notifications = [];
  const counts = { writes: 0, alarmCreates: 0, sessionUpdates: 0 };
  const warnings = [];
  let now = 1_800_000_000_000;
  let listeners;
  let context;
  let notificationsAvailable = true;
  const operations = { reads: 0, alarmClears: 0, notifications: 0, recoveryCreates: 0 };
  async function before(operation) {
    const delay = delays.get(operation);
    if (delay) {
      delays.delete(operation);
      await delay();
    }
    if (failures.get(operation) > 0) {
      failures.set(operation, failures.get(operation) - 1);
      throw new Error('Failure in ' + operation);
    }
  }
  let notificationsGranted = true;

  function boot() {
    listeners = {};
    const event = name => ({ addListener: listener => {
      if (name === 'installed' || name === 'startup') {
        const previous = listeners[name];
        listeners[name] = (...args) => Promise.all([previous?.(...args), listener(...args)]);
      } else {
        assert.ok(!listeners[name], `Duplicate ${name} listener`);
        listeners[name] = listener;
      }
    } });
    const update = (rules, { removeRuleIds = [], addRules = [] }) => {
      for (const id of removeRuleIds) rules.delete(id);
      for (const rule of addRules) rules.set(rule.id, structuredClone(rule));
    };
    const chrome = {
      storage: { local: {
        get: async keys => {
          if (keys.includes('focusTimerState')) {
            operations.reads++;
            await before('read');
          }
          return structuredClone(Object.fromEntries(keys.map(key => [key, storage[key]])));
        },
        set: async changes => {
          await before('write');
          counts.writes++;
          Object.assign(storage, structuredClone(changes));
        }
      } },
      permissions: { contains: async rule => {
        if (!rule.permissions?.includes('notifications')) return true;
        await before('notificationPermission');
        return notificationsGranted;
      } },
      alarms: {
        get: async name => alarms.get(name),
        getAll: async () => [...alarms.values()],
        create: async (name, { when }) => {
          await before(name === recoveryName ? 'recoveryAlarm' : 'transitionAlarm');
          if (name === recoveryName) operations.recoveryCreates++;
          else counts.alarmCreates++;
          alarms.set(name, { name, scheduledTime: when });
        },
        clear: async name => {
          await before('alarmClear');
          operations.alarmClears++;
          return alarms.delete(name);
        },
        onAlarm: event('alarm')
      },
      notifications: notificationsAvailable ? {
        create: async (id, options) => {
          operations.notifications++;
          await before('notify');
          notifications.push({ id, title: options.title });
        },
        clear: async () => {}
      } : undefined,
      declarativeNetRequest: {
        getDynamicRules: async () => [...dynamic.values()],
        updateDynamicRules: async changes => update(dynamic, changes),
        getSessionRules: async () => [...session.values()],
        updateSessionRules: async changes => {
          await before('dnr');
          counts.sessionUpdates++;
          update(session, changes);
        }
      },
      contextMenus: { onClicked: event('menu'), removeAll: callback => callback(), create: () => {} },
      runtime: {
        id: 'fixture',
        onInstalled: event('installed'),
        onMessage: event('message'),
        onStartup: event('startup'),
        getURL: name => extensionRoot + name
      }
    };
    context = vm.createContext({
      chrome,
      URL,
      crypto: { randomUUID },
      Date: class extends Date { static now() { return now; } },
      console: { error: (_message, error) => warnings.push(error), warn: message => warnings.push(message) }
    });
    loadBackground(distribution, context);
  }

  function invoke(message, sender, respond) {
    const copied = vm.runInContext(`JSON.parse(${JSON.stringify(JSON.stringify(message))})`, context);
    return listeners.message(copied, sender, result => respond(structuredClone(result)));
  }

  function command(command = 'getState', payload) {
    return new Promise(resolve => {
      assert.equal(invoke({ action: 'focusTimerCommand', command, payload }, popupSender, resolve), true);
    });
  }

  const transition = () => [...alarms.values()].find(alarm => alarm.name.startsWith(alarmName));

  function fire(time, alarm = transition()) {
    now = time;
    if (alarms.get(alarm.name) === alarm) alarms.delete(alarm.name);
    return listeners.alarm(alarm);
  }

  return {
    boot, command, fire, storage, dynamic, session, alarms, notifications, counts, operations, warnings,
    transition, time: () => now, setTime: value => { now = value; },
    wake: name => listeners[name]({ reason: 'update' }),
    fail: (operation, count = 1) => failures.set(operation, count),
    hold(operation) {
      let entered;
      let release;
      const waiting = new Promise(resolve => { entered = resolve; });
      const barrier = new Promise(resolve => { release = resolve; });
      delays.set(operation, () => { entered(); return barrier; });
      return { waiting, release };
    },
    setNotifications: value => { notificationsGranted = value; },
    hideNotificationApi: () => { notificationsAvailable = false; },
    invoke
  };
}

test('both distribution roots use the same Focus timer implementation', () => {
  assert.ok(isSharedRuntimeFile('focus-background.js'));
});

for (const distribution of ['chrome', 'firefox']) {
  const run = (name, fn) => test(`${distribution}: ${name}`, fn);
  const setup = initial => fixture(initial, distribution);

  run('real persisted state transitions remain idempotent across clock jumps and background recreation', async () => {
    const f = setup();
    f.boot();
    assert.equal((await f.command()).state.status, 'idle');
    assert.deepEqual(f.counts, { writes: 0, alarmCreates: 0, sessionUpdates: 0 });
    await f.command('saveSites', { sites: 'Foo.example\nhttps://bar.example/path\n*.foo.example' });
    assert.deepEqual(f.storage.focusBlockedSites, ['foo.example', 'bar.example']);
    assert.equal((await f.command('saveSites', { sites: 'ftp://incorrect.example' })).success, false);
    const initial = (await f.command('start', { focusMinutes: 2, breakMinutes: 1 })).state;
    assert.equal(initial.deadline, f.time() + 2 * minute);
    assert.deepEqual(f.session.get(3000).condition.requestDomains, ['bar.example', 'foo.example']);
    const before = { ...f.counts };
    await Promise.all([f.command(), f.command(), f.command('start')]);
    assert.deepEqual(f.counts, before);
    assert.equal(f.alarms.size, 1);
    assert.equal(f.notifications.length, 0);

    f.fire(initial.deadline);
    const firstBreak = (await f.command()).state;
    assert.equal(firstBreak.phase, 'break');
    assert.equal(firstBreak.deadline, initial.deadline + minute);
    assert.equal(f.session.size, 0);
    assert.equal(f.notifications.length, 1);

    // Skip two complete cycles and wake 20 seconds into focus.
    f.fire(firstBreak.deadline + 6 * minute + 20_000);
    const current = (await f.command()).state;
    assert.equal(current.phase, 'focus');
    assert.equal(current.deadline, firstBreak.deadline + 8 * minute);
    assert.equal(f.alarms.size, 1);
    assert.equal(f.notifications.length, 2);
    assert.equal(f.session.size, 1);
    f.alarms.clear();
    f.session.clear();
    f.boot();
    assert.deepEqual((await f.command()).state, current);
    assert.equal(f.notifications.length, 2);
    assert.equal(f.transition().scheduledTime, current.deadline);
    assert.equal(f.session.size, 1);
    assert.equal(f.invoke({ action: 'focusTimerCommand', command: 'reset' },
      { id: 'fixture', url: 'https://foo.example/', tab: { id: 1 }, frameId: 0 },
      response => assert.equal(response.code, 'UNAUTHORIZED_SENDER')), false);
  });

  run('pausing, resuming and resetting isolate Focus rules and retain preferences', async () => {
    const f = setup({
      focusBlockedSites: ['site.example'], selectedUA: 'synthetic', wgUAEnabled: true, customUA: 'Synthetic UA'
    });
    const unrelated = { id: 2001, priority: 2,
      action: { type: 'modifyHeaders', requestHeaders: [{ header: 'User-Agent', operation: 'set', value: 'Synthetic UA' }] }
    };
    f.dynamic.set(2001, unrelated);
    f.session.set(42, { id: 42, action: { type: 'allow' } });
    f.boot();
    await f.command('start', { focusMinutes: 2, breakMinutes: 3 });
    const paused = (await f.command('pause')).state;
    assert.equal(paused.status, 'paused');
    assert.equal(paused.remainingMs, 2 * minute);
    assert.equal(f.alarms.size, 0);
    assert.equal(f.session.has(3000), false);
    f.boot();
    const resumed = (await f.command('resume')).state;
    assert.equal(resumed.deadline, f.time() + paused.remainingMs);
    assert.equal(f.session.has(3000), true);
    const reset = (await f.command('reset')).state;
    assert.equal(reset.status, 'idle');
    assert.equal(reset.focusMinutes, 2);
    assert.equal(reset.breakMinutes, 3);
    assert.equal(f.alarms.size, 0);
    assert.deepEqual([...f.session.keys()], [42]);
    assert.equal(f.dynamic.get(2001), unrelated);
    assert.equal(f.storage.selectedUA, 'synthetic');
    assert.deepEqual(f.storage.focusBlockedSites, ['site.example']);
    assert.equal(f.notifications.length, 0);
  });

  run('legacy migration clears legacy blocking and safely repairs invalid data', async () => {
    const f = setup({
      focusTimerState: { isRunning: true, phase: 'focus', remainingMs: 1000, focusMinutes: 38, breakMinutes: 12 },
      focusBlockedSites: ['ignored.example']
    });
    f.dynamic.set(3010, {
      id: 3010, priority: 10, action: { type: 'block' },
      condition: { urlFilter: '||old.example^', resourceTypes: ['main_frame', 'sub_frame'] }
    });
    f.dynamic.set(3100, { id: 3100, priority: 4, action: { type: 'allow' } });
    f.boot();
    const migrated = (await f.command()).state;
    assert.equal(migrated.status, 'idle');
    assert.equal(migrated.focusMinutes, 38);
    assert.equal(migrated.breakMinutes, 12);
    assert.deepEqual([...f.dynamic.keys()], [3100]);
    f.storage.focusTimerState = {
      isRunning: true, isPaused: true, phase: 'break', remainingMs: 1000,
      focusMinutes: 38, breakMinutes: 12
    };
    assert.equal((await f.command()).state.remainingMs, 1000);
    assert.equal((await f.command()).state.status, 'paused');

    f.storage.focusTimerState = { version: 1, status: 'running', phase: 'focus', deadline: NaN };
    assert.equal((await f.command()).state.status, 'idle');
    assert.equal(f.alarms.size, 0);
  });

  run('durations saved by 4.2.0 replace its default state and yield to later choices', async () => {
    for (const focusTimerState of [undefined, { isRunning: false, isPaused: false, phase: 'idle', remainingMs: 0,
      focusMinutes: 25, breakMinutes: 5 }]) {
      const f = setup({ focusTimerConfig: { focusMinutes: 50, breakMinutes: 10 }, ...(focusTimerState && { focusTimerState }) });
      f.boot();
      const { state } = await f.command();
      assert.deepEqual([state.focusMinutes, state.breakMinutes], [50, 10]);
      await f.command('start', { focusMinutes: 30, breakMinutes: 6 });
      const later = (await f.command('reset')).state;
      assert.deepEqual([later.focusMinutes, later.breakMinutes], [30, 6]);
    }
  });

  run('an interrupted blocking update is reconciled by the one named recovery alarm', async () => {
    const f = setup({ focusBlockedSites: ['blocked.example'] });
    f.boot();
    await f.command('start');
    f.fail('dnr');
    assert.equal((await f.command('pause')).success, false);
    assert.equal(f.storage.focusTimerState.status, 'paused');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.alarms.size, 1);
    assert.equal(f.alarms.get(recoveryName).scheduledTime, f.time() + minute);
    await f.fire(f.time() + minute, f.alarms.get(recoveryName));
    await f.command();
    assert.equal(f.alarms.size, 0);
    assert.equal(f.session.size, 0);
    assert.deepEqual(f.warnings, ['Focus site blocking failed.']);
  });

  run('Focus keeps its alarm and blocking when notifications are revoked', async () => {
    const f = setup();
    f.boot();
    await f.command('saveSites', { sites: 'site.example' });
    const { state } = await f.command('start', { focusMinutes: 1, breakMinutes: 1 });
    f.setNotifications(false);
    f.fire(state.deadline);
    const { state: breakState } = await f.command();
    assert.equal(breakState.phase, 'break');
    assert.equal(f.notifications.length, 0);
    assert.equal(f.alarms.size, 1);
    f.fire(breakState.deadline);
    await f.command();
    assert.equal(f.session.has(3000), true);
    assert.equal(f.notifications.length, 0);
    assert.deepEqual(f.warnings, []);
  });

  run('startup and update reconstruct missing effects without changing running or paused time', async () => {
    const f = setup({ focusBlockedSites: ['localhost'] });
    f.alarms.set('unrelated', { name: 'unrelated', scheduledTime: 1800000001000 });
    f.boot();
    const { state } = await f.command('start', { focusMinutes: 3 });
    f.alarms.delete(f.transition().name);
    f.session.clear();
    f.setTime(f.time() + 20_000);
    f.boot();
    await f.wake('startup');
    assert.equal(f.transition().scheduledTime, state.deadline);
    assert.ok(f.session.has(3000));
    const resetEffects = { ...f.counts };
    await f.wake('installed');
    assert.deepEqual(f.counts, resetEffects);

    const paused = (await f.command('pause')).state;
    f.boot();
    f.setTime(state.deadline + 80 * minute);
    await f.wake('startup');
    assert.deepEqual((await f.command()).state, paused);
    assert.deepEqual([...f.alarms.keys()], ['unrelated']);
    assert.equal(f.session.size, 0);
  });

  run('late expiry and decades of elapsed time use one write and one notification', async () => {
    const f = setup();
    f.boot();
    const start = (await f.command('start', { focusMinutes: 2, breakMinutes: 1 })).state;
    const cycles = 10_000_000;
    const now = start.deadline + cycles * 3 * minute + minute + 1234;
    const counts = { ...f.counts };
    const old = f.transition();
    f.setTime(now);
    f.alarms.clear();
    f.boot();
    await f.wake('startup');
    const { state } = await f.command();
    assert.equal(state.phase, 'focus');
    assert.equal(state.deadline - now, 2 * minute - 1234);
    assert.equal(f.counts.writes - counts.writes, 1);
    assert.equal(f.counts.alarmCreates - counts.alarmCreates, 1);
    assert.equal(f.notifications.length, 1);
    await f.fire(now + 5, old);
    assert.equal(f.notifications.length, 1);
    assert.equal(f.counts.writes - counts.writes, 1);
  });

  run('backward clock movement is bounded and survives recreation', async () => {
    const f = setup();
    f.boot();
    const started = (await f.command('start', { focusMinutes: 1 })).state;
    f.setTime(f.time() + 30_250);
    assert.equal((await f.command('pause')).state.remainingMs, 29_750);
    await f.command('pause');
    const resumed = (await f.command('resume')).state;
    await f.command('resume');
    const old = f.transition();
    f.setTime(started.startedAt - 24 * 60 * minute);
    f.boot();
    await f.wake('startup');
    const rebased = (await f.command()).state;
    assert.equal(rebased.deadline - f.time(), 29_750);
    assert.notEqual(rebased.runId, resumed.runId);
    assert.equal(f.notifications.length, 0);
    await f.fire(rebased.deadline, old);
    assert.equal(f.storage.focusTimerState.phase, 'focus');
    await f.fire(rebased.deadline);
    assert.equal(f.storage.focusTimerState.phase, 'break');
  });

  run('a reset queued during a storage read invalidates an older run with an identical deadline', async () => {
    const f = setup({ focusBlockedSites: ['localhost'] });
    f.boot();
    await Promise.all([f.command('start', { focusMinutes: 2 }), f.command('start', { focusMinutes: 1 })]);
    const old = f.transition();
    const held = f.hold('read');
    const read = f.command();
    await held.waiting;
    const reset = f.command('reset');
    const newStart = f.command('start', { focusMinutes: 1 });
    f.setTime(old.scheduledTime - minute);
    held.release();
    await Promise.all([read, reset, newStart]);
    const current = f.transition();
    assert.notEqual(current.name, old.name);
    assert.equal(current.scheduledTime, old.scheduledTime);
    await f.fire(current.scheduledTime, old);
    assert.equal(f.storage.focusTimerState.phase, 'focus');
    assert.equal(f.notifications.length, 0);
    await f.fire(current.scheduledTime, current);
    assert.equal(f.storage.focusTimerState.phase, 'break');
    assert.equal(f.notifications.length, 1);
  });

  run('pause before the deadline and reset queued during a delayed commit cannot be undone by an alarm', async () => {
    const f = setup({ focusBlockedSites: ['localhost'] });
    f.boot();
    await f.command('start', { focusMinutes: 1 });
    const old = f.transition();
    f.setTime(old.scheduledTime - 1);
    const held = f.hold('write');
    const pause = f.command('pause');
    await held.waiting;
    const reset = f.command('reset');
    const delivery = f.fire(old.scheduledTime, old);
    held.release();
    assert.equal((await pause).state.remainingMs, 1);
    await Promise.all([reset, delivery]);
    assert.equal(f.storage.focusTimerState.status, 'idle');
    assert.equal(f.alarms.size, 0);
    assert.equal(f.session.size, 0);
    assert.equal(f.notifications.length, 0);
  });

  run('storage failures are reported and a subsequent valid command can commit', async () => {
    const f = setup({ focusBlockedSites: ['localhost'] });
    f.boot();
    f.fail('read');
    assert.equal((await f.command('start')).code, 'FOCUS_STORAGE_FAILED');
    f.fail('write');
    const failed = await f.command('start');
    assert.equal(failed.code, 'FOCUS_STORAGE_FAILED');
    assert.equal(failed.state, undefined);
    assert.equal(f.storage.focusTimerState, undefined);
    assert.equal(f.transition(), undefined);
    assert.equal(f.session.size, 0);
    await f.fire(f.alarms.get(recoveryName).scheduledTime, f.alarms.get(recoveryName));
    assert.equal(f.alarms.size, 0);
    assert.equal((await f.command('start')).state.status, 'running');
  });

  run('alarm scheduling and DNR fail independently and repair does not retry forever', async () => {
    const f = setup({ focusBlockedSites: ['localhost'] });
    f.boot();
    f.fail('transitionAlarm');
    const response = await f.command('start', { focusMinutes: 2 });
    assert.equal(response.code, 'FOCUS_EFFECTS_PENDING');
    assert.equal(f.storage.focusTimerState.status, 'running');
    assert.ok(f.session.has(3000));
    let retry = f.alarms.get(recoveryName);
    await f.fire(retry.scheduledTime, retry);
    const deadline = f.transition().scheduledTime;
    assert.equal(deadline, response.state.deadline);

    f.setTime(deadline - 1000);
    f.fail('dnr', 2);
    assert.equal((await f.command('saveSites', { sites: 'other.example' })).code, 'FOCUS_EFFECTS_PENDING');
    assert.equal(f.transition().scheduledTime, deadline);
    retry = f.alarms.get(recoveryName);
    await f.fire(retry.scheduledTime, retry);
    assert.equal(f.alarms.has(recoveryName), false);
    assert.equal(f.transition().scheduledTime, deadline);
    await f.fire(f.time());
    assert.equal(f.storage.focusTimerState.phase, 'break');
    assert.equal(f.session.size, 0);
    assert.equal(f.notifications.length, 1);
  });

  run('canonicalizes stored and mixed-input domains and replaces an over-constrained stale rule', async () => {
    const f = setup({ focusBlockedSites: ['LOCALHOST', null, '*.localhost', 'https://safe.example/path', 'ftp://bad.example'] });
    f.boot();
    await f.command('start');
    assert.deepEqual(f.storage.focusBlockedSites, ['localhost', 'safe.example']);
    const rule = f.session.get(3000);
    rule.condition.excludedRequestDomains = ['localhost'];
    await f.wake('installed');
    assert.deepEqual(f.session.get(3000).condition, {
      requestDomains: ['localhost', 'safe.example'], resourceTypes: ['main_frame', 'sub_frame']
    });
    const mixed = await f.command('saveSites', { sites: 'New.example\nftp://bad.example\n*.new.example' });
    assert.equal(mixed.ignoredSites, 1);
    assert.deepEqual(f.session.get(3000).condition.requestDomains, ['new.example']);
    await f.command('saveSites', { sites: '' });
    assert.equal(f.session.size, 0);
  });

  run('v1 and malformed storage migration preserve valid preferences and are idempotent', async () => {
    const f = setup();
    f.storage.focusTimerState = {
      version: 1, status: 'running', phase: 'focus', deadline: f.time() + 19_000,
      remainingMs: 0, focusMinutes: 5, breakMinutes: 6
    };
    f.alarms.set('wg-focus-transition', { name: 'wg-focus-transition', scheduledTime: f.time() + 19_000 });
    f.boot();
    const migrated = (await f.command()).state;
    assert.equal(migrated.version, 2);
    assert.equal(migrated.deadline, f.time() + 19_000);
    assert.equal(f.alarms.has('wg-focus-transition'), false);
    const writes = f.counts.writes;
    assert.deepEqual((await f.command()).state, migrated);
    assert.equal(f.counts.writes, writes);
    for (const record of [
      {}, { ...migrated, startedAt: Infinity }, { ...migrated, deadline: Number.MAX_SAFE_INTEGER },
      { ...migrated, phase: 'unknown' }, { ...migrated, runId: null }, { ...migrated, status: 'paused', remainingMs: -1 }
    ]) {
      f.storage.focusTimerState = { ...record, focusMinutes: 5, breakMinutes: 6 };
      const { state } = await f.command();
      assert.equal(state.status, 'idle');
      assert.equal(state.focusMinutes, 5);
      assert.equal(state.breakMinutes, 6);
    }
  });

  run('notification refusal, failure and missing API do not interrupt committed cleanup', async () => {
    const f = setup({ focusBlockedSites: ['localhost'] });
    f.boot();
    await f.command('start', { focusMinutes: 1, breakMinutes: 1 });
    f.fail('dnr');
    f.fail('notify');
    const expiry = f.transition();
    await f.fire(expiry.scheduledTime, expiry);
    assert.equal(f.storage.focusTimerState.phase, 'break');
    assert.equal(f.operations.notifications, 1);
    await f.fire(expiry.scheduledTime, expiry);
    assert.equal(f.operations.notifications, 1);
    assert.equal(f.session.size, 0);
    f.fail('notificationPermission');
    await f.fire(f.transition().scheduledTime);
    assert.equal(f.session.has(3000), true);
    f.hideNotificationApi();
    f.boot();
    await f.fire(f.transition().scheduledTime);
    assert.equal(f.storage.focusTimerState.phase, 'break');
    assert.equal(f.session.size, 0);
    assert.equal(f.operations.notifications, 1);
  });

  run('deadline arithmetic crosses DST boundaries using elapsed milliseconds', async () => {
    const f = setup();
    f.setTime(Date.UTC(2026, 2, 8, 6, 59, 45));
    f.boot();
    const { state } = await f.command('start', { focusMinutes: 1 });
    assert.equal(state.deadline, Date.UTC(2026, 2, 8, 7, 0, 45));
    f.setTime(Date.UTC(2026, 2, 8, 7, 0, 15));
    assert.equal((await f.command('pause')).state.remainingMs, 30_000);
  });

  run('a replacement background can clean up DNR after reset commits but its effects are interrupted', async () => {
    const original = setup({ focusBlockedSites: ['localhost'] });
    original.boot();
    await original.command('start');
    const held = original.hold('dnr');
    const reset = original.command('reset');
    await held.waiting;
    assert.equal(original.storage.focusTimerState.status, 'idle');
    assert.ok(original.session.has(3000));
    const recovery = original.alarms.get(recoveryName);
    assert.ok(recovery, 'Recovery alarm must precede the durable write');

    // A new context adopts the persisted snapshot and surviving browser effects.
    const restarted = setup(original.storage);
    restarted.session.set(3000, original.session.get(3000));
    restarted.alarms.set(recoveryName, recovery);
    restarted.boot();
    await restarted.fire(recovery.scheduledTime, recovery);
    assert.equal(restarted.storage.focusTimerState.status, 'idle');
    assert.equal(restarted.session.size, 0);
    assert.equal(restarted.alarms.size, 0);
    held.release();
    await reset;
  });

  run('elapsed-time reads do not persist or mutate browser effects during an unchanged phase', async () => {
    const f = setup({ focusBlockedSites: ['localhost'] });
    f.boot();
    await f.command('start', { focusMinutes: 2 });
    const counts = { ...f.counts };
    const operations = { ...f.operations };
    for (let second = 1; second <= 60; second++) {
      f.setTime(f.time() + 1000);
      await f.command();
    }
    assert.deepEqual(f.counts, counts);
    assert.equal(f.operations.reads - operations.reads, 60);
    assert.equal(f.operations.alarmClears, operations.alarmClears);
    assert.equal(f.operations.recoveryCreates, operations.recoveryCreates);
    assert.equal(f.operations.notifications, operations.notifications);
  });
}

function popupFixture() {
  const fields = new Map();
  const timers = new Map();
  const events = new Map();
  const requests = [];
  const toasts = [];
  const nativeProgress = {};
  let now = 1_800_000_000_000;
  let nextTimer = 0;
  const listen = (name, callback) => {
    assert.ok(!events.has(name), 'Duplicate listener: ' + name);
    events.set(name, callback);
  };
  const document = {
    hidden: false,
    addEventListener: listen,
    getElementById(id) {
      if (!fields.has(id)) fields.set(id, {
        value: '', disabled: true,
        style: { setProperty() {} },
        toggleAttribute() {},
        removeAttribute() {},
        querySelector: () => nativeProgress,
        addEventListener: (name, callback) => listen(id + ':' + name, callback)
      });
      return fields.get(id);
    }
  };
  const context = vm.createContext({
    WGDesign: require('../src/shared/design-primitives.js'),
    WGMotion: { cancel() {}, play() {} },
    chrome: {
      storage: { onChanged: { addListener: callback => listen('storage', callback) } },
      runtime: { sendMessage: message => new Promise((resolve, reject) => requests.push({ message, resolve, reject })) }
    },
    document,
    window: { addEventListener: listen },
    Date: class extends Date { static now() { return now; } },
    setTimeout: (callback, delay) => { timers.set(++nextTimer, { callback, delay }); return nextTimer; },
    clearTimeout: id => timers.delete(id),
    showToast: (text, kind) => toasts.push({ text, kind })
  });
  loadShared('popup-support.js', context);
  return {
    activate: vm.runInContext('initializeFocusTimer()', context), fields, timers, events, requests, toasts, document,
    text() {
      const label = fields.get('focus-phase-label').textContent;
      const time = fields.get('focus-time');
      return label === undefined || time.hidden ? label : label + time.textContent;
    },
    progress: () => nativeProgress.value,
    runTimer() {
      assert.equal(timers.size, 1);
      const [id, { callback, delay }] = [...timers][0];
      timers.delete(id);
      now += delay;
      callback();
    },
    snapshot(status, ms = 0) {
      return {
        success: true, sites: ['localhost'],
        state: {
          version: 2, status, phase: 'focus', focusMinutes: 25, breakMinutes: 5,
          startedAt: status === 'running' ? now - 10_000 : null,
          deadline: status === 'running' ? now + ms : null, remainingMs: status === 'paused' ? ms : 0
        }
      };
    }
  };
}

const settlePopup = () => new Promise(resolve => setImmediate(resolve));

for (const distribution of ['chrome', 'firefox']) {
  test(`${distribution}: Focus popup uses one timer, rounds up, and refreshes on route and reopen`, async () => {
    const first = popupFixture();
    assert.equal(first.requests.length, 0);
    first.activate(true);
    first.requests.shift().resolve(first.snapshot('running', 1001));
    await settlePopup();
    assert.equal(first.text(), 'Focus 00:02');
    assert.equal(first.fields.get('focus-time').dateTime, 'PT2S');
    assert.equal(first.timers.size, 1);
    first.runTimer();
    assert.equal(first.text(), 'Focus 00:01');
    first.activate(false);
    assert.equal(first.timers.size, 0);
    first.activate(true);
    first.requests.shift().resolve(first.snapshot('running', 900));
    await settlePopup();
    first.document.hidden = true;
    first.events.get('visibilitychange')();
    assert.equal(first.timers.size, 0);
    const reopened = popupFixture();
    reopened.activate(true);
    reopened.requests.shift().resolve(reopened.snapshot('paused', 850));
    await settlePopup();
    assert.equal(reopened.text(), 'Focus (paused) 00:01');
    assert.equal(reopened.fields.get('focus-pause-btn').textContent, 'Resume');
    assert.equal(reopened.timers.size, 0);
    first.document.hidden = false;
    first.events.get('visibilitychange')();
    first.requests.shift().resolve(first.snapshot('running', 1));
    await settlePopup();
    first.events.get('pagehide')();
    assert.equal(first.timers.size, 0);

    const resumed = popupFixture();
    const halfPhase = 12.5 * 60_000;
    resumed.activate(true);
    resumed.requests.shift().resolve(resumed.snapshot('paused', halfPhase));
    await settlePopup();
    assert.equal(resumed.progress(), .5);
    resumed.events.get('focus-pause-btn:click')();
    const reply = resumed.snapshot('running', halfPhase);
    // The authoritative background resumes with a new startedAt.
    reply.state.startedAt = reply.state.deadline - halfPhase;
    resumed.requests.shift().resolve(reply);
    await settlePopup();
    assert.equal(resumed.text(), 'Focus 12:30');
    assert.equal(resumed.progress(), .5);
  });

  test(`${distribution}: Focus popup discards outdated state replies and preserves a draft list`, async () => {
    const f = popupFixture();
    f.activate(true);
    const first = f.requests.shift();
    f.events.get('storage')({ focusTimerState: { newValue: { deadline: Infinity } } }, 'local');
    first.resolve(f.snapshot('running', 3999));
    await settlePopup();
    assert.equal(f.text(), undefined);
    assert.equal(f.requests.length, 1);
    f.requests.shift().resolve(f.snapshot('paused', 501));
    await settlePopup();
    const sites = f.fields.get('focus-blocked-sites');
    sites.value = 'unfinished draft';
    f.events.get('storage')({ focusBlockedSites: { newValue: ['other.example'] } }, 'local');
    f.requests.shift().resolve({ ...f.snapshot('paused', 501), sites: ['other.example'] });
    await settlePopup();
    assert.equal(f.text(), 'Focus (paused) 00:01');
    assert.equal(sites.value, 'unfinished draft');
    assert.equal(f.timers.size, 0);
  });

  test(`${distribution}: Focus popup retries a temporary error once and recovers after switching modules`, async () => {
    const f = popupFixture();
    f.activate(true);
    f.requests.shift().reject(new Error('Synthetic disconnection'));
    await settlePopup();
    assert.match(f.text(), /unavailable/);
    assert.equal(f.fields.get('focus-time').hidden, true);
    assert.equal(f.fields.get('focus-start-btn').disabled, true);
    f.runTimer();
    f.requests.shift().reject(new Error('Still unavailable'));
    await settlePopup();
    assert.equal(f.timers.size, 0);
    f.activate(false);
    f.activate(true);
    f.requests.shift().resolve(f.snapshot('idle'));
    await settlePopup();
    assert.equal(f.text(), 'Focus 25:00');
    assert.equal(f.fields.get('focus-start-btn').disabled, false);
  });
}
