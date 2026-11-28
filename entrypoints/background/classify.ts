// Background classification helpers: active tab lookup, excerpt, Muse/rules pick.
import {
  API_BASE_URL,
  DEFAULT_CLASSIFIER_PROMPT,
  MUSE_MODEL,
  STORAGE_KEYS as K,
} from '../../lib/defaults';
import { extractExcerpt } from '../../lib/excerpt';
import { classifyByRules } from '../../lib/fallback';
import { MuseClient } from '../../lib/muse_client';

// Get the foreground tab so shortcut capture has something to bookmark.
export function getActiveTab(): Promise<chrome.tabs.Tab | null> {
  return new Promise<chrome.tabs.Tab | null>((resolve, reject) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs: chrome.tabs.Tab[]) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve(tabs && tabs[0] ? tabs[0] : null);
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
  const client = new MuseClient({
    apiKey: settings[K.apiKey],
    baseUrl: API_BASE_URL,
    model: MUSE_MODEL,
  });
  if (!client.isConfigured()) return Promise.resolve(classifyByRules(input));
  const prompt = settings[K.classifierPrompt] || DEFAULT_CLASSIFIER_PROMPT;
  return client.classify(input, prompt).catch((err: Error) => {
    const fb = classifyByRules(input);
    fb.reason = 'Muse error (' + err.message + '); ' + fb.reason;
    return fb;
  });
}
