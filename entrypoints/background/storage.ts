// Background storage helpers: defaults seeding and side-panel notifications.
import { DEFAULT_CLASSIFIER_PROMPT, FALLBACK_FOLDER, STORAGE_KEYS as K } from '../../lib/defaults';

// Read keys from local storage (API key stays device-only, never synced).
export function storageGet(keys: string[]): Promise<StoredSettings> {
  return chrome.storage.local.get(keys).then((r: { [key: string]: any }) => r || {});
}

// Write keys to local storage; used for settings and the pending-verify ticket.
export function storageSet(obj: Record<string, unknown>): Promise<void> {
  return chrome.storage.local.set(obj);
}

// Remove legacy apiBaseUrl/museModel left by older versions; they now live in build-time env vars.
// chrome.storage.local.remove deletes keys without touching other settings.
export function cleanupLegacyEnvSettings(): void {
  try {
    chrome.storage.local.remove(['apiBaseUrl', 'museModel']);
  } catch {
    /* ignore: keys may not exist on fresh installs */
  }
}

// Seed missing settings from defaults so first run works without manual setup.
export function ensureDefaults(): Promise<Record<string, string>> {
  cleanupLegacyEnvSettings();
  return storageGet([K.classifierPrompt, K.fallbackFolder]).then((s: StoredSettings) => {
    const next: Record<string, string> = {};
    if (!s[K.classifierPrompt]) next[K.classifierPrompt] = DEFAULT_CLASSIFIER_PROMPT;
    if (!s[K.fallbackFolder]) next[K.fallbackFolder] = FALLBACK_FOLDER;
    if (Object.keys(next).length) return storageSet(next).then(() => next);
    return {};
  });
}

// Tell the side panel to re-read pending state; harmless when the panel is closed.
export function notifyPanel(type: BackgroundNotification['type'] = 'PENDING_UPDATED'): void {
  try {
    chrome.runtime.sendMessage({ type: type }).catch(() => {});
  } catch {
    /* side panel may be closed */
  }
}
