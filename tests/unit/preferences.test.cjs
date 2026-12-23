const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const filename = resolve(__dirname, '../../src/shared/popup-support.js');

function preferences(initial) {
  const stored = structuredClone(initial);
  const fields = new Map();
  const sent = [];
  const context = vm.createContext({
    chrome: {
      storage: { local: {
        get: async keys => Object.fromEntries([keys].flat().filter(key => key in stored).map(key => [key, stored[key]])),
        set: async data => Object.assign(stored, data),
        remove: async key => { delete stored[key]; },
      } },
      runtime: { sendMessage: async data => { sent.push(data); return { success: true }; } },
    },
    document: { getElementById: id => {
      if (!fields.has(id)) fields.set(id, {
        value: '', checked: false, disabled: false, handlers: {},
        addEventListener(name, handler) { this.handlers[name] = handler; },
      });
      return fields.get(id);
    } },
    requestFeatureAccess: async () => true,
    isInjectableUrl: () => false,
    state: {},
    showToast: () => {},
  });
  vm.runInContext(readFileSync(filename, 'utf8'), context, { filename });
  return { context, stored, fields, sent };
}

test('invalid stored UA falls back to the default without updating rules or unrelated preferences', async () => {
  const fixture = preferences({ selectedUA: 'invalid profile', quickNotes: 'untouched' });
  await vm.runInContext('initializeUserAgentSettings()', fixture.context);
  assert.equal(fixture.fields.get('ua-switcher').value, 'default');
  assert.equal(fixture.fields.get('apply-user-agent-btn').disabled, false);
  assert.equal(fixture.stored.quickNotes, 'untouched');
  assert.deepEqual(fixture.sent, []);
});

test('empty notes initialize and a save can be read by a new popup without changing UA storage', async () => {
  const fixture = preferences({ selectedUA: 'safari-ios' });
  await vm.runInContext('initializeNotes()', fixture.context);
  const notes = fixture.fields.get('quick-notes-textarea');
  assert.equal(notes.value, '');
  notes.value = 'Synthetic note';
  await fixture.fields.get('quick-notes-save-btn').handlers.click();
  assert.equal(fixture.stored.selectedUA, 'safari-ios');
  const reopened = preferences(fixture.stored);
  await vm.runInContext('initializeNotes()', reopened.context);
  assert.equal(reopened.fields.get('quick-notes-textarea').value, 'Synthetic note');
});

test('notes saved by 4.2.0 move to the current key once without replacing newer text', async () => {
  const editor = fixture => fixture.fields.get('quick-notes-textarea').value;
  const load = async stored => {
    const fixture = preferences(stored);
    await vm.runInContext('initializeNotes()', fixture.context);
    return fixture;
  };
  const upgraded = await load({ quickNotesText: 'Published note\nالعربية' });
  assert.equal(editor(upgraded), 'Published note\nالعربية');
  assert.deepEqual(upgraded.stored, { quickNotes: 'Published note\nالعربية' });
  assert.equal(editor(await load(upgraded.stored)), 'Published note\nالعربية');
  assert.equal(editor(await load({ quickNotes: 'Newer', quickNotesText: 'Published' })), 'Newer\n\nPublished');
  // An interrupted upgrade can leave both keys behind.
  assert.equal(editor(await load({ quickNotes: 'Published', quickNotesText: 'Published' })), 'Published');
});

test('text typed before notes finish loading follows the saved text and is stored', async () => {
  const fixture = preferences({ quickNotes: 'Saved' });
  const loading = vm.runInContext('initializeNotes()', fixture.context);
  fixture.fields.get('quick-notes-textarea').value = '!';
  await loading;
  await fixture.fields.get('quick-notes-save-btn').handlers.click();
  assert.equal(fixture.stored.quickNotes, 'Saved!');
});
