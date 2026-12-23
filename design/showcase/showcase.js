'use strict';

const byId = id => document.getElementById(id);
const rootStyle = getComputedStyle(document.body);
const svgNS = 'http://www.w3.org/2000/svg';

for (const token of document.querySelectorAll('[data-token]')) {
  token.textContent = rootStyle.getPropertyValue(token.dataset.token).trim();
}

const titles = {
  qr: 'QR code', pip: 'Picture-in-picture', dark: 'Dark mode', blocker: 'Popup blocker',
  notes: 'Quick Notes', drag: 'Drag handle', color: 'Color Studio', picker: 'Color picker',
};
for (const symbol of document.querySelectorAll('svg[data-icon-library] symbol')) {
  const item = document.createElement('li');
  const icon = document.createElementNS(svgNS, 'svg');
  const use = document.createElementNS(svgNS, 'use');
  icon.classList.add('wg-icon');
  icon.setAttribute('aria-hidden', 'true');
  icon.setAttribute('viewBox', '0 0 24 24');
  use.setAttribute('href', '#' + symbol.id);
  icon.append(use);
  const label = titles[symbol.id] || symbol.id[0].toUpperCase() + symbol.id.slice(1);
  item.append(icon, label);
  byId('icon-inventory').append(item);
}

const exampleRuler = document.querySelector('#artwork .wg-ruler');

function updateRulers(value) {
  WGDesign.setRulerProgress(byId('input-ruler'), value / 100);
  byId('progress-output').value = value + '%';
  if (byId('focus-preview').dataset.paused !== 'true') WGDesign.setRulerProgress(exampleRuler, value / 100);
}

for (const ruler of document.querySelectorAll('[data-progress]')) {
  WGDesign.setRulerProgress(ruler, Number(ruler.dataset.progress));
}

for (const percentage of [0, 1, 25, 50, 75, 99, 100]) {
  const sample = document.createElement('div');
  const label = document.createElement('span');
  const ruler = byId('input-ruler').cloneNode(true);
  sample.className = 'ruler-sample';
  label.className = 'wg-technical wg-small';
  label.textContent = percentage + '%';
  ruler.removeAttribute('id');
  ruler.querySelector('progress').setAttribute('aria-label', percentage + '% sample progress');
  WGDesign.setRulerProgress(ruler, percentage / 100);
  sample.append(label, ruler);
  byId('ruler-samples').append(sample);
}

byId('progress-value').addEventListener('input', event => updateRulers(event.target.value));
byId('focus-preview').addEventListener('click', event => {
  const button = event.currentTarget;
  const paused = button.dataset.paused !== 'true';
  button.dataset.paused = paused;
  button.querySelector('span').textContent = paused ? 'Resume preview' : 'Pause preview';
  button.querySelector('use').setAttribute('href', paused ? '#play' : '#pause');
  updateRulers(byId('progress-value').value);
});
byId('reset-preview').addEventListener('click', () => {
  byId('progress-value').value = 0;
  updateRulers(0);
  WGDesign.setRulerProgress(exampleRuler, 0);
});

const dialog = byId('sample-dialog');
const feedback = byId('button-feedback');

function showStatus(message) {
  const toast = document.createElement('p');
  toast.className = 'wg-toast';
  toast.textContent = message;
  feedback.replaceChildren(toast);
}

function showDialog(reset) {
  byId('dialog-heading').textContent = reset ? 'Reset the example?' : 'Example dialog';
  byId('dialog-message').textContent = reset ? 'The sample progress returns to 25%.' : 'Dismiss with Escape or the Close button.';
  byId('confirm-reset').hidden = !reset;
  dialog.returnValue = '';
  dialog.showModal();
}

byId('show-toast').addEventListener('click', () => showStatus('Sample applied'));
byId('clear-sample').addEventListener('click', () => feedback.replaceChildren());
byId('open-dialog').addEventListener('click', () => showDialog(false));
byId('open-reset').addEventListener('click', () => showDialog(true));
byId('copy-sample').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText('https://example.test');
    showStatus('Sample URL copied');
  } catch {
    showStatus('Sample URL: https://example.test');
  }
});
byId('show-status').addEventListener('click', () => {
  const status = byId('permission-example');
  const granted = status.dataset.granted !== 'true';
  status.dataset.granted = granted;
  status.querySelector('span').textContent = granted ? 'Permission granted' : 'Permission needed';
  showStatus(granted ? 'Example permission granted' : 'Example permission needed');
});
dialog.addEventListener('close', () => {
  if (dialog.returnValue !== 'reset') return;
  byId('progress-value').value = 25;
  updateRulers(25);
  WGDesign.setRulerProgress(exampleRuler, .25);
  showStatus('Example reset');
});

const tooltip = document.querySelector('.wg-tooltip-anchor');
tooltip.addEventListener('keydown', event => {
  if (event.key === 'Escape') tooltip.dataset.dismissed = '';
});
tooltip.addEventListener('focusout', () => delete tooltip.dataset.dismissed);
tooltip.addEventListener('pointerleave', () => delete tooltip.dataset.dismissed);
