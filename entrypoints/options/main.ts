/* Options-page controller: loads and saves Muse Ember settings. */
import './style.css';
import { DEFAULT_CLASSIFIER_PROMPT, STORAGE_KEYS as K } from '../../lib/defaults';
import { $, send } from '../../lib/panel';

// Marker class so error styling can be found via DOM queries.
const INVALID_CLASS = 'field-error-input';

// Show the API-key error text and flag the input as invalid for styling/a11y.
function showApiKeyError(message: string): void {
  const input = $('apiKey') as HTMLInputElement;
  const errorEl = $('apiKeyError');
  errorEl.textContent = message;
  errorEl.hidden = false;
  input.setAttribute('aria-invalid', 'true');
  input.classList.add(INVALID_CLASS);
}

// Hide the API-key error text and clear the invalid flag from the input.
function hideApiKeyError(): void {
  const input = $('apiKey') as HTMLInputElement;
  const errorEl = $('apiKeyError');
  errorEl.textContent = '';
  errorEl.hidden = true;
  input.setAttribute('aria-invalid', 'false');
  input.classList.remove(INVALID_CLASS);
}

// Validate the required API key: empty/whitespace-only is an error, so block save.
function validateApiKey(): boolean {
  const input = $('apiKey') as HTMLInputElement;
  if (!input.value.trim()) {
    // Why: required field must be filled before settings can be saved.
    showApiKeyError('Muse API key is required.');
    return false;
  }
  hideApiKeyError();
  return true;
}

// Load settings from the background into the form; key stays on-device per storage policy.
function loadSettings(): void {
  // chrome.runtime.sendMessage loads chrome.storage.local settings via the background.
  send({ type: 'GET_SETTINGS' })
    .then((r: PanelResponse) => {
      const s = (r && r.settings) || {};
      ($('apiKey') as HTMLInputElement).value = s[K.apiKey] || '';
      // Start with no error shown; validation runs on save/test, not on load.
      hideApiKeyError();
      ($('classifierPrompt') as HTMLTextAreaElement).value =
        s[K.classifierPrompt] || DEFAULT_CLASSIFIER_PROMPT;
      $('settingsStatus').textContent =
        'Settings loaded. Key stays on this device (local storage).';
    })
    .catch((e: Error) => {
      $('settingsStatus').textContent = e.message;
    });
}

// Toggle the API key between masked and plain text so the user can check their entry.
function toggleApiKeyVisibility(): void {
  const input = $('apiKey') as HTMLInputElement;
  const toggle = $('toggleApiKeyVisibility') as HTMLButtonElement;
  const show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  toggle.textContent = show ? 'Hide' : 'Show';
  toggle.setAttribute('aria-pressed', String(show));
  toggle.setAttribute('aria-label', show ? 'Hide Muse API key' : 'Show Muse API key');
}

// Wire Save / Restore / Test buttons to background settings calls.
function bind(): void {
  ($('toggleApiKeyVisibility') as HTMLButtonElement).addEventListener('click', () => {
    toggleApiKeyVisibility();
  });
  const apiKeyInput = $('apiKey') as HTMLInputElement;
  // Clear the error as soon as the user types a non-empty key.
  apiKeyInput.addEventListener('input', () => {
    if (apiKeyInput.value.trim()) hideApiKeyError();
  });
  // Re-show the error on blur if the field was left empty after interaction.
  apiKeyInput.addEventListener('blur', () => {
    if (apiKeyInput.getAttribute('aria-invalid') === 'true' && !apiKeyInput.value.trim()) {
      showApiKeyError('Muse API key is required.');
    }
  });
  ($('saveSettings') as HTMLButtonElement).addEventListener('click', () => {
    // Block saving an empty required API key and surface the field error.
    if (!validateApiKey()) {
      $('settingsStatus').textContent = 'Please enter your Muse API key.';
      apiKeyInput.focus();
      return;
    }
    // chrome.runtime.sendMessage persists settings via the background worker.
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
    // Require a key before testing so the failure is field-level, not a silent error.
    if (!validateApiKey()) {
      $('settingsStatus').textContent = 'Please enter your Muse API key.';
      apiKeyInput.focus();
      return;
    }
    $('settingsStatus').textContent = 'Testing…';
    // chrome.runtime.sendMessage checks the stored key in the background worker.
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
