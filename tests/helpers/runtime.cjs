const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const root = join(__dirname, '../../src');
const mapping = require('../../src/build-map.json');

function sharedPath(name) {
  return join(root, 'shared', name);
}

function readShared(name) {
  return readFileSync(sharedPath(name), 'utf8');
}

function runFile(filename, context) {
  return vm.runInContext(readFileSync(filename, 'utf8'), context, { filename });
}

function loadShared(name, context) {
  return runFile(sharedPath(name), context);
}

function manifest(browser) {
  return require(join(root, 'browsers', browser, 'manifest.json'));
}

function loadBackground(browser, context, load = name => loadShared(name, context)) {
  if (browser === 'firefox') {
    manifest(browser).background.scripts.forEach(load);
  } else {
    // The Chromium worker clears data of the media provider it no longer has.
    context.chrome.storage.local.remove ??= async () => {};
    context.importScripts = (...names) => names.forEach(load);
    runFile(join(root, 'browsers/chrome/background-imports.js'), context);
    load('background.js');
  }
}

function isSharedRuntimeFile(name) {
  return mapping.shared.includes(name) &&
    Object.values(mapping.browsers).every(overlays => !Object.hasOwn(overlays, name));
}

module.exports = { sharedPath, readShared, loadShared, manifest, loadBackground, isSharedRuntimeFile };
