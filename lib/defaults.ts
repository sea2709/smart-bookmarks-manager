// Shared defaults and storage keys for background and UI entries.
// Single source of truth for API defaults and the editable classifier prompt.
// API base URL and model come from build-time env vars
// (WXT_API_BASE_URL / VITE_API_BASE_URL and WXT_MUSE_MODEL / VITE_MUSE_MODEL),
// baked in by WXT/Vite — never from chrome.storage.

export const STORAGE_KEYS: StorageKeys = {
  apiKey: 'apiKey',
  classifierPrompt: 'classifierPrompt',
  pending: 'pendingVerification',
  fallbackFolder: 'fallbackFolder',
  highlight: 'highlightBookmarkId',
};

// Read a build-time env var from import.meta.env; returns undefined when unset.
// WXT/Vite only exposes vars prefixed WXT_ or VITE_, so this stays build-time only.
function readEnv(name: string): string | undefined {
  try {
    const env = (import.meta as any).env as Record<string, string | undefined> | undefined;
    const v = env ? env[name] : undefined;
    return typeof v === 'string' && v.trim() ? v.trim() : undefined;
  } catch {
    return undefined;
  }
}

// API base URL from WXT_API_BASE_URL (preferred) or VITE_API_BASE_URL at build time.
// Falls back to the example endpoint so local dev works without env setup.
export const API_BASE_URL: string = (
  readEnv('WXT_API_BASE_URL') ||
  readEnv('VITE_API_BASE_URL') ||
  'https://api.meta.ai/v1'
).replace(/\/$/, '');

// Backwards-compat alias; new code should use API_BASE_URL.
export const DEFAULT_API_BASE_URL: string = API_BASE_URL;

// Model from WXT_MUSE_MODEL (preferred) or VITE_MUSE_MODEL at build time.
// Falls back to the default model so local dev works without env setup.
export const MUSE_MODEL: string =
  readEnv('WXT_MUSE_MODEL') || readEnv('VITE_MUSE_MODEL') || 'muse-ember-1.0';

// Backwards-compat alias; new code should use MUSE_MODEL.
export const DEFAULT_MODEL: string = MUSE_MODEL;
export const FALLBACK_FOLDER = 'Inbox';

// Editable classifier hint; the input block is appended in buildClassifyUser() so basic prompts never lose the data. Invariant rules live in the classify() instruction.
export const DEFAULT_CLASSIFIER_PROMPT = 'Classify this bookmark.';

// Placeholder default kept only to migrate stored settings that still hold it.
export const PREVIOUS_CLASSIFIER_PROMPT = [
  'Classify this bookmark.',
  '',
  'Title: {{title}}',
  'URL: {{url}}',
  'Excerpt: {{excerpt}}',
  'Existing categories: {{categories}}',
].join('\n');

// Previous default kept only to migrate stored settings that still hold it.
export const LEGACY_CLASSIFIER_PROMPT = [
  'You classify web bookmarks into categories for a Chrome extension.',
  'You are given: title, URL, a short content excerpt (may be empty on restricted pages), and a list of existing categories (id + name).',
  'Rules:',
  '1. If one existing category clearly fits, return its id as folderId and newCategoryName null.',
  '2. If nothing fits, propose a short new category name (1-3 words, Title Case) as newCategoryName and folderId null. Do not invent when a fit exists.',
  '3. Never return both folderId and newCategoryName. Never return null for both unless the excerpt and title are empty.',
  '4. Keep reason to one short sentence. Confidence is a number 0..1.',
  'Respond with JSON only: {"folderId": "id|null", "newCategoryName": "string|null", "reason": "string", "confidence": 0.0}.',
  '',
  'Inputs:',
  'Title: {{title}}',
  'URL: {{url}}',
  'Excerpt: {{excerpt}}',
  'Existing categories: {{categories}}',
].join('\n');
