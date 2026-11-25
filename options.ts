/* Options-page controller: loads and saves Muse Ember settings. */
// Scoped so page helpers stay local; mirrors the lib IIFE style.
(function optionsController(): void {
  // var needed for classic script scope shared across page files
  /* eslint-disable no-var */
  var K = SmartBookmarksDefaults.STORAGE_KEYS;
  var D = SmartBookmarksDefaults;
  /* eslint-enable no-var */

  // Shorthand for getElementById; keeps UI wiring terse.
  function $(id: string): HTMLElement {
    return document.getElementById(id) as HTMLElement;
  }

  // Send a message to the background worker and unwrap its reply as a Promise.
  function send(msg: PanelRequest): Promise<PanelResponse> {
    return new Promise<PanelResponse>((resolve, reject) => {
      try {
        // chrome.runtime.sendMessage talks to the MV3 service worker for storage/settings.
        chrome.runtime.sendMessage(msg, (resp: PanelResponse) => {
          if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
          resolve(resp || { ok: false, error: 'No response.' });
        });
      } catch (e) {
        reject(e);
      }
    });
  }

  // Load settings from the background into the form; key stays on-device per storage policy.
  function loadSettings(): void {
    send({ type: 'GET_SETTINGS' })
      .then((r: PanelResponse) => {
        const s = (r && r.settings) || {};
        ($('apiKey') as HTMLInputElement).value = s[K.apiKey] || '';
        ($('apiBaseUrl') as HTMLInputElement).value = s[K.apiBaseUrl] || D.DEFAULT_API_BASE_URL;
        ($('museModel') as HTMLInputElement).value = s[K.museModel] || D.DEFAULT_MODEL;
        ($('classifierPrompt') as HTMLTextAreaElement).value =
          s[K.classifierPrompt] || D.DEFAULT_CLASSIFIER_PROMPT;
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
          [K.apiBaseUrl]: ($('apiBaseUrl') as HTMLInputElement).value.trim(),
          [K.museModel]: ($('museModel') as HTMLInputElement).value.trim(),
          [K.classifierPrompt]: ($('classifierPrompt') as HTMLTextAreaElement).value,
        },
      }).then((r: PanelResponse) => {
        $('settingsStatus').textContent = r.ok ? 'Saved.' : 'Error: ' + (r.error || 'save failed');
      });
    });
    ($('resetPrompt') as HTMLButtonElement).addEventListener('click', () => {
      ($('classifierPrompt') as HTMLTextAreaElement).value = D.DEFAULT_CLASSIFIER_PROMPT;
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
})();
