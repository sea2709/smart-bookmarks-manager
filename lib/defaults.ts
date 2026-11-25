// Shared defaults and storage keys for background and UI entries.
// Single source of truth for API defaults and the editable classifier prompt.
export const STORAGE_KEYS: StorageKeys = {
  apiKey: 'apiKey',
  apiBaseUrl: 'apiBaseUrl',
  museModel: 'museModel',
  classifierPrompt: 'classifierPrompt',
  pending: 'pendingVerification',
  fallbackFolder: 'fallbackFolder',
};

export const DEFAULT_API_BASE_URL = 'https://api.muse-ember.example/v1';
export const DEFAULT_MODEL = 'muse-ember';
export const FALLBACK_FOLDER = 'Inbox';

// Editable classifier prompt; instructs Muse to create a new category when none fit.
export const DEFAULT_CLASSIFIER_PROMPT = [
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
