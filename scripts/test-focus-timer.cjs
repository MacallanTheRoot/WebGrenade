const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const sources = ['chrome', 'firefox'].map(browser =>
  readFileSync(join(__dirname, '..', browser, 'focus-background.js'), 'utf8'));
const minute = 60_000;
const alarmName = 'wg-focus-transition';
const extensionRoot = 'chrome-extension://fixture/';
const popupSender = { id: 'fixture', url: extensionRoot + 'popup.html' };

function fixture(initial = {}) {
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
  let failUpdate = false;
  let notificationsGranted = true;

  function boot() {
    listeners = {};
    const event = name => ({ addListener: listener => {
      if (name === 'installed' || name === 'startup') {
        const previous = listeners[name];
        listeners[name] = (...args) => { previous?.(...args); listener(...args); };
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
        get: async keys => structuredClone(Object.fromEntries(keys.map(key => [key, storage[key]]))),
        set: async changes => {
          counts.writes++;
          Object.assign(storage, structuredClone(changes));
        }
      } },
      permissions: { contains: async rule => rule.permissions ? notificationsGranted : true },
      alarms: {
        get: async name => alarms.get(name),
        create: async (name, { when }) => {
          counts.alarmCreates++;
          alarms.set(name, { name, scheduledTime: when });
        },
        clear: async name => alarms.delete(name),
        onAlarm: event('alarm')
      },
      notifications: {
        create: async (id, options) => notifications.push({ id, title: options.title }),
        clear: async () => {}
      },
      declarativeNetRequest: {
        getDynamicRules: async () => [...dynamic.values()],
        updateDynamicRules: async changes => update(dynamic, changes),
        getSessionRules: async () => [...session.values()],
        updateSessionRules: async changes => {
          if (failUpdate) {
            failUpdate = false;
            throw new Error('Synthetic DNR failure');
          }
          counts.sessionUpdates++;
          update(session, changes);
        }
      },
      contextMenus: { onClicked: event('menu') },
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
      Date: class extends Date { static now() { return now; } },
      console: { error: (_message, error) => warnings.push(error), warn: () => {} }
    });
    context.importScripts = (...names) => {
      for (const name of names) vm.runInContext(readFileSync(join(__dirname, '..', 'chrome', name), 'utf8'), context, { filename: join(__dirname, '..', 'chrome', name) });
    };
    vm.runInContext(readFileSync(join(__dirname, '..', 'chrome', 'background.js'), 'utf8'), context, { filename: join(__dirname, '..', 'chrome', 'background.js') });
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

  function fire(time) {
    now = time;
    alarms.delete(alarmName);
    listeners.alarm({ name: alarmName });
  }

  return {
    boot, command, fire, storage, dynamic, session, alarms, notifications, counts, warnings,
    time: () => now,
    failNextUpdate: () => { failUpdate = true; },
    setNotifications: value => { notificationsGranted = value; },
    invoke
  };
}

test('both distribution roots use the same Focus timer implementation', () => {
  assert.equal(sources[0], sources[1]);
});

test('real persisted state transitions remain idempotent across clock jumps and background recreation', async () => {
  const f = fixture();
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
  assert.equal(f.alarms.get(alarmName).scheduledTime, current.deadline);
  assert.equal(f.session.size, 1);
  assert.equal(f.invoke({ action: 'focusTimerCommand', command: 'reset' },
    { id: 'fixture', url: 'https://foo.example/', tab: { id: 1 }, frameId: 0 },
    response => assert.equal(response.code, 'UNAUTHORIZED_SENDER')), false);
});

test('pausing, resuming and resetting isolate Focus rules and retain preferences', async () => {
  const f = fixture({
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

test('legacy migration clears legacy blocking and safely repairs invalid data', async () => {
  const f = fixture({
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

test('an interrupted blocking update is reconciled by the one named recovery alarm', async () => {
  const f = fixture({ focusBlockedSites: ['blocked.example'] });
  f.boot();
  await f.command('start');
  f.failNextUpdate();
  assert.equal((await f.command('pause')).success, false);
  assert.equal(f.storage.focusTimerState.status, 'paused');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.alarms.size, 1);
  assert.equal(f.alarms.get(alarmName).scheduledTime, f.time() + minute);
  f.fire(f.time() + minute);
  await f.command();
  assert.equal(f.alarms.size, 0);
  assert.equal(f.session.size, 0);
  assert.deepEqual(f.warnings, ['Synthetic DNR failure']);
});

test('Focus keeps its alarm and blocking when notifications are revoked', async () => {
  const f = fixture();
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
