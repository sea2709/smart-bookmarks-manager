// Background storage helpers: defaults seeding and side-panel notifications.
import {
  DEFAULT_CLASSIFIER_PROMPT,
  FALLBACK_FOLDER,
  LEGACY_CLASSIFIER_PROMPT,
  PREVIOUS_CLASSIFIER_PROMPT,
  STORAGE_KEYS as K,
} from '../../lib/defaults';

// Read keys from local storage (API key stays device-only, never synced).
export function storageGet(keys: string[]): Promise<StoredSettings> {
  return chrome.storage.local.get(keys).then((r: { [key: string]: any }) => r || {});
}

// Write keys to local storage; used for settings and the pending-verify ticket.
export function storageSet(obj: Record<string, unknown>): Promise<void> {
  return chrome.storage.local.set(obj);
}

// Seed missing settings from defaults so first run works without manual setup.
// Also upgrades stored settings still holding the previous default prompt.
export function ensureDefaults(): Promise<Record<string, string>> {
  return storageGet([K.classifierPrompt, K.fallbackFolder]).then((s: StoredSettings) => {
    const next: Record<string, string> = {};
    if (!s[K.classifierPrompt]) next[K.classifierPrompt] = DEFAULT_CLASSIFIER_PROMPT;
    else if (
      s[K.classifierPrompt] === LEGACY_CLASSIFIER_PROMPT ||
      s[K.classifierPrompt] === PREVIOUS_CLASSIFIER_PROMPT
    )
      next[K.classifierPrompt] = DEFAULT_CLASSIFIER_PROMPT;
    if (!s[K.fallbackFolder]) next[K.fallbackFolder] = FALLBACK_FOLDER;
    if (Object.keys(next).length) return storageSet(next).then(() => next);
    return {};
  });
}

// Tell the side panel to re-read pending state; harmless when the panel is closed.
export function notifyPanel(
  type: BackgroundNotification['type'] = 'PENDING_UPDATED',
  bookmarkId?: string,
): void {
  try {
    const msg: BackgroundNotification =
      bookmarkId != null ? { type: type, bookmarkId: bookmarkId } : { type: type };
    chrome.runtime.sendMessage(msg).catch(() => {});
  } catch {
    /* side panel may be closed */
  }
}
