// Background classification helpers: active tab lookup, excerpt, Muse/rules pick.
import { DEFAULT_CLASSIFIER_PROMPT, STORAGE_KEYS as K } from '../../lib/defaults';
import { extractExcerpt } from '../../lib/excerpt';
import { classifyByRules } from '../../lib/fallback';
import { getMuseClient } from '../../lib/muse_client';

// Query the active tab; used by getActiveTab with current/last-focused fallback.
function queryActiveTab(useCurrentWindow: boolean): Promise<chrome.tabs.Tab | null> {
  return new Promise<chrome.tabs.Tab | null>((resolve, reject) => {
    // chrome.tabs.query needs the window the tab belongs to; currentWindow can miss
    // when invoked from the side panel, so callers retry with lastFocusedWindow.
    const props: chrome.tabs.QueryInfo = useCurrentWindow
      ? { active: true, currentWindow: true }
      : { active: true, lastFocusedWindow: true };
    chrome.tabs.query(props, (tabs: chrome.tabs.Tab[]) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve(tabs && tabs[0] ? tabs[0] : null);
    });
  });
}

// Get the foreground tab so shortcut capture has something to bookmark.
export function getActiveTab(): Promise<chrome.tabs.Tab | null> {
  return queryActiveTab(true).then((tab) => {
    if (tab && tab.url) return tab;
    return queryActiveTab(false).then((fallback) => {
      if (fallback && fallback.url) return fallback;
      return tab || fallback;
    });
  });
}

// Get page text for richer classification; restricted pages yield empty excerpt by design.
export function getExcerpt(tab: chrome.tabs.Tab | null): Promise<string> {
  if (!tab || typeof tab.id !== 'number') return Promise.resolve('');
  if (/^(chrome:\/\/|chrome-extension:\/\/|about:)/.test(tab.url || '')) return Promise.resolve('');
  // chrome.scripting runs the excerpt fn in the tab; fail quietly to title/URL-only.
  return chrome.scripting
    .executeScript({ target: { tabId: tab.id }, func: extractExcerpt, args: [3000] })
    .then((results) => {
      return (results && results[0] && results[0].result) || '';
    })
    .catch(() => {
      return '';
    });
}

// Classify with Muse when configured; always resolve to a placement suggestion, never reject.
// baseUrl and model come from build-time env constants, not per-user storage.
export function classify(input: ClassifyInput, settings: StoredSettings): Promise<ClassifyResult> {
  // Reuse the shared client (rebuilt only when the API key changes).
  const client = getMuseClient({ apiKey: settings[K.apiKey] });
  if (!client.isConfigured()) return Promise.resolve(classifyByRules(input));
  const prompt = settings[K.classifierPrompt] || DEFAULT_CLASSIFIER_PROMPT;
  return client.classify(input, prompt).catch((err: Error) => {
    const fb = classifyByRules(input);
    fb.reason = 'Muse error (' + err.message + '); ' + fb.reason;
    return fb;
  });
}
