// Shared model types for the extension. Type-only: never loaded at runtime.
// Keeps background, side panel, and lib files on one shape for storage, classification, and messages.

/* Storage keys: literal values double as chrome.storage.local property names. */
interface StorageKeys {
  readonly apiKey: 'apiKey';
  readonly apiBaseUrl: 'apiBaseUrl';
  readonly museModel: 'museModel';
  readonly classifierPrompt: 'classifierPrompt';
  readonly pending: 'pendingVerification';
  readonly fallbackFolder: 'fallbackFolder';
}

/* One-level bookmark category as the classifier sees it (folder id + name). */
interface Category {
  id: string;
  title: string;
  parentId?: string;
}

/* Minimal bookmark-tree node; adds the `type` flag the original code checked. */
interface ChromeBookmarkNode {
  id: string;
  parentId?: string;
  title: string;
  url?: string;
  type?: string;
  children?: ChromeBookmarkNode[];
}

/* Rich capture input: title/url/excerpt plus the category list to choose from. */
interface ClassifyInput {
  title: string;
  url: string;
  excerpt: string;
  categories: Category[];
}

/* Placement suggestion: existing folderId or newCategoryName, never a rejection. */
interface ClassifyResult {
  folderId: string | null;
  newCategoryName: string | null;
  reason: string;
  confidence: number;
  source: 'muse' | 'fallback';
}

/* Bulk organize ops the model may propose; applied in order after preview. */
interface CreateFolderOp {
  op: 'create_folder';
  name: string;
  clientName?: string;
}
interface RenameFolderOp {
  op: 'rename_folder';
  folderId: string;
  newName: string;
}
interface MoveBookmarkOp {
  op: 'move_bookmark';
  bookmarkId: string;
  toFolderId?: string;
  toFolderRef?: string;
}
type OrganizeOp = CreateFolderOp | RenameFolderOp | MoveBookmarkOp;

/* Previewed organize plan: operations plus an advisory note for the UI. */
interface OrganizePlan {
  operations: OrganizeOp[];
  note?: string;
  source?: string;
}

/* Flat bookmark summary the organize planner sees (up to 200 per preview). */
interface BookmarkSummary {
  id: string;
  title: string;
  url?: string;
  parentId?: string;
}

/* Verify ticket stashed after auto-move: Keep / Move elsewhere / Undo. */
interface PendingVerification {
  bookmarkId: string;
  title: string;
  url: string;
  previousParentId: string | null;
  targetParentId: string;
  targetParentName: string;
  reason: string;
  source: string;
  timestamp: number;
}

/* chrome.storage.local shape; all fields optional so empty storage is valid. */
interface StoredSettings {
  apiKey?: string;
  apiBaseUrl?: string;
  museModel?: string;
  classifierPrompt?: string;
  fallbackFolder?: string;
  pendingVerification?: PendingVerification | null;
}

/* Panel -> background requests; discriminated on `type` in the message router. */
type PanelRequest =
  | { type: 'CAPTURE' }
  | { type: 'GET_SETTINGS' }
  | { type: 'SAVE_SETTINGS'; settings: Record<string, string> }
  | { type: 'GET_CATEGORIES' }
  | { type: 'GET_PENDING' }
  | { type: 'KEEP_PENDING' }
  | { type: 'UNDO_PENDING' }
  | { type: 'MOVE_PENDING'; toFolderId: string }
  | { type: 'ORGANIZE_PREVIEW'; userPrompt: string }
  | { type: 'APPLY_ORGANIZE'; plan: OrganizePlan }
  | { type: 'TEST_CONNECTION' };

/* Background -> panel notification after capture/verify changes pending state. */
interface BackgroundNotification {
  type: 'PENDING_UPDATED';
}

/* Single reply envelope for every panel request; payload fields are optional. */
interface PanelResponse {
  ok: boolean;
  error?: string;
  pending?: PendingVerification | null;
  settings?: StoredSettings;
  categories?: Category[];
  plan?: OrganizePlan;
  result?: { applied: number };
}

/* Muse Ember client construction options; missing fields mean fallback, not crash. */
interface MuseClientOptions {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
}

/* Organize planning input: prompt plus current folders and a bookmark sample. */
interface PlanOrganizeInput {
  userPrompt: string;
  categories: Category[];
  bookmarks: BookmarkSummary[];
}

/* Public Muse client surface used by the background service worker. */
interface MuseClientInstance {
  isConfigured(): boolean;
  classify(input: ClassifyInput, classifierPrompt: string): Promise<ClassifyResult>;
  planOrganize(input: PlanOrganizeInput): Promise<OrganizePlan>;
  testConnection(): Promise<{ ok: true }>;
}

/* Global namespaces attached by each lib script; declare-only, assigned in .ts files. */
interface SmartBookmarksDefaultsApi {
  STORAGE_KEYS: StorageKeys;
  DEFAULT_API_BASE_URL: string;
  DEFAULT_MODEL: string;
  FALLBACK_FOLDER: string;
  DEFAULT_CLASSIFIER_PROMPT: string;
}
interface SmartBookmarksFallbackApi {
  classifyByRules(input: ClassifyInput): ClassifyResult;
  planOrganizeFallback(userPrompt: string): OrganizePlan;
}
interface SmartBookmarksMuseApi {
  MuseClient: new (opts: MuseClientOptions) => MuseClientInstance;
}
interface SmartBookmarksExcerptApi {
  extractExcerpt: (maxChars?: number) => string;
}

/* eslint-disable no-var */
declare var SmartBookmarksDefaults: SmartBookmarksDefaultsApi;
declare var SmartBookmarksFallback: SmartBookmarksFallbackApi;
declare var SmartBookmarksMuse: SmartBookmarksMuseApi;
declare var SmartBookmarksExcerpt: SmartBookmarksExcerptApi;
/* eslint-enable no-var */
