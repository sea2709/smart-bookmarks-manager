/* Options-page controller: loads and saves Muse Ember settings. */
import './style.css';
import { DEFAULT_CLASSIFIER_PROMPT, STORAGE_KEYS as K } from '../../lib/defaults';
import { $, send } from '../../lib/panel';

// Load settings from the background into the form; key stays on-device per storage policy.
function loadSettings(): void {
  send({ type: 'GET_SETTINGS' })
    .then((r: PanelResponse) => {
      const s = (r && r.settings) || {};
      ($('apiKey') as HTMLInputElement).value = s[K.apiKey] || '';
      ($('classifierPrompt') as HTMLTextAreaElement).value =
        s[K.classifierPrompt] || DEFAULT_CLASSIFIER_PROMPT;
      $('settingsStatus').textContent =
        'Settings loaded. Key stays on this device (local storage).';
    })
    .catch((e: Error) => {
      $('settingsStatus').textContent = e.message;
    });
}

// Wire Save / Restore / Test buttons to background settings calls.
function bind(): void {
  ($('saveSettings') as HTMLButtonElement).addEventListener('click', () => {
    send({
      type: 'SAVE_SETTINGS',
      settings: {
        [K.apiKey]: ($('apiKey') as HTMLInputElement).value.trim(),
        [K.classifierPrompt]: ($('classifierPrompt') as HTMLTextAreaElement).value,
      },
    }).then((r: PanelResponse) => {
      $('settingsStatus').textContent = r.ok ? 'Saved.' : 'Error: ' + (r.error || 'save failed');
    });
  });
  ($('resetPrompt') as HTMLButtonElement).addEventListener('click', () => {
    ($('classifierPrompt') as HTMLTextAreaElement).value = DEFAULT_CLASSIFIER_PROMPT;
  });
  ($('testConn') as HTMLButtonElement).addEventListener('click', () => {
    $('settingsStatus').textContent = 'Testing…';
    send({ type: 'TEST_CONNECTION' }).then((r: PanelResponse) => {
      $('settingsStatus').textContent = r.ok
        ? 'Connection ok.'
        : 'Connection failed: ' + (r.error || 'unknown');
    });
  });
}

// Initial load: fill the settings form, then enable the buttons.
loadSettings();
bind();
