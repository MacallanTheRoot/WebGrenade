async (step, value) => {
  const focus = (command, payload) => chrome.runtime.sendMessage({ action: 'focusTimerCommand', command, payload });
  const fail = message => { throw new Error(message); };
  const stored = async () => (await chrome.storage.local.get('focusTimerState')).focusTimerState;
  const alarm = state => chrome.alarms.get('wg-focus-transition:' + state.runId);
  const rules = () => chrome.declarativeNetRequest.getSessionRules();
  switch (step) {
    case 'start': {
      if (!(await focus('reset')).success ||
          !(await focus('saveSites', { sites: 'localhost' })).success ||
          !(await focus('start', { focusMinutes: 1, breakMinutes: 2 })).success) {
        fail('Could not start synthetic Focus timer');
      }
      const state = await stored();
      if ((await alarm(state))?.scheduledTime !== state.deadline) fail('Browser transition alarm did not match storage');
      if (!(await rules()).some(rule => rule.id === 3000)) fail('Browser Focus rule missing');
      return state;
    }
    case 'remove-effects': {
      const state = await stored();
      await chrome.alarms.clear('wg-focus-transition:' + state.runId);
      await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [3000] });
      return state.deadline;
    }
    case 'shorten': {
      const state = await stored();
      // Change a synthetic profile's persisted deadline, while keeping the real extension and real alarms.
      state.startedAt = Date.now() - 1000;
      state.deadline = Date.now() + value;
      await chrome.storage.local.set({ focusTimerState: state });
      if (!(await focus('getState')).success || (await alarm(state))?.scheduledTime !== state.deadline) {
        fail('Controlled deadline did not schedule a real alarm');
      }
      return state.deadline;
    }
    case 'observe': {
      // The settings-only page reads browser storage and never asks Focus to reconcile.
      const state = await stored();
      const currentRules = await rules();
      return {
        state, alarm: await alarm(state),
        focusRule: currentRules.some(rule => rule.id === 3000),
        unrelatedRule: currentRules.some(rule => rule.id === 42),
        permission: (await chrome.permissions.getAll()).permissions.includes('notifications'),
        sites: (await chrome.storage.local.get('focusBlockedSites')).focusBlockedSites
      };
    }
    case 'sentinel':
      await chrome.declarativeNetRequest.updateSessionRules({ addRules: [{
        id: 42, priority: 1, action: { type: 'allow' },
        condition: { requestDomains: ['unrelated.example'], resourceTypes: ['main_frame'] }
      }] });
      return true;
    case 'reset':
      return (await focus('reset')).success;
    default:
      fail('Unexpected Focus test step');
  }
}
