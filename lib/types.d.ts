// Shared model types for the extension. Type-only: never loaded at runtime.
// Keeps background, side panel, and lib files on one shape for storage, classification, and messages.

/* Storage keys: literal values double as chrome.storage.local property names. */
interface StorageKeys {
  readonly apiKey: 'apiKey';
  readonly classifierPrompt: 'classifierPrompt';
  readonly pending: 'pendingVerification';
  readonly fallbackFolder: 'fallbackFolder';
  readonly auditHistory: 'auditHistory';
}

/* One-level bookmark category as the classifier sees it (folder id + name). */
interface Category {
  id: string;
  title: string;
  parentId?: string;
}

/* Full chrome.bookmarks.BookmarkTreeNode + synthetic `type` flag; keeps all Chrome fields. */
interface ChromeBookmarkNode {
  id: string;
  parentId?: string;
  index?: number;
  title: string;
  url?: string;
  dateAdded?: number;
  dateGroupModified?: number;
  dateLastUsed?: number;
  folderType?: string;
  syncing?: boolean;
  unmodifiable?: string;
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
  parentId?: string;
  parentRef?: string;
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

/* Chat ops — full CRUD for folders and bookmarks, applied in order after preview. */
interface ChatCreateFolderOp {
  op: 'create_folder';
  name: string;
  clientName?: string;
  parentId?: string;
  parentRef?: string;
}
interface ChatRenameFolderOp {
  op: 'rename_folder';
  folderId: string;
  newName: string;
}
interface ChatMoveBookmarkOp {
  op: 'move_bookmark';
  bookmarkId: string;
  toFolderId?: string;
  toFolderRef?: string;
}
interface ChatRenameBookmarkOp {
  op: 'rename_bookmark';
  bookmarkId: string;
  newTitle?: string;
  newUrl?: string;
}
interface ChatMoveFolderOp {
  op: 'move_folder';
  folderId: string;
  toFolderId?: string;
  toFolderRef?: string;
}
interface ChatCreateBookmarkOp {
  op: 'create_bookmark';
  title: string;
  url: string;
  toFolderId?: string;
  toFolderRef?: string;
  clientName?: string;
}
interface ChatDeleteBookmarkOp {
  op: 'delete_bookmark';
  bookmarkId: string;
}
interface ChatDeleteFolderOp {
  op: 'delete_folder';
  folderId: string;
}
type ChatOp =
  | ChatCreateFolderOp
  | ChatRenameFolderOp
  | ChatMoveBookmarkOp
  | ChatRenameBookmarkOp
  | ChatMoveFolderOp
  | ChatCreateBookmarkOp
  | ChatDeleteBookmarkOp
  | ChatDeleteFolderOp;

/* One turn of the bookmark chat thread. */
interface BookmarkChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

/* Chat reply: natural-language answer plus a previewable list of actions. */
interface BookmarkChatPlan {
  answer: string;
  actions: ChatOp[];
  note?: string;
  source?: string;
}

/* Previewed organize plan: operations plus an advisory note for the UI. */
interface OrganizePlan {
  operations: OrganizeOp[];
  note?: string;
  source?: string;
}

/* Flat bookmark summary the organize planner sees (up to 200 per preview); mirrors Chrome fields. */
interface BookmarkSummary {
  id: string;
  title: string;
  url?: string;
  parentId?: string;
  index?: number;
  dateAdded?: number;
  dateGroupModified?: number;
  dateLastUsed?: number;
  folderType?: string;
  syncing?: boolean;
  unmodifiable?: string;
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
  classifierPrompt?: string;
  fallbackFolder?: string;
  pendingVerification?: PendingVerification | null;
  auditHistory?: AuditHistoryEntry[];
}

/* Folder entry in the flattened hierarchy list used for Move-to dropdowns. */
interface FolderOption {
  id: string;
  title: string;
  depth: number;
  path: string;
}

/* Audit / cleanup analysis types — deterministic health scan plus AI cleanup planning. */
interface AuditTotals {
  bookmarks: number;
  folders: number;
  emptyFolders: number;
  duplicateGroups: number;
  duplicateBookmarks: number;
  orphanBookmarks: number;
  avgPerFolder: number;
  maxDepth: number;
  oldestAdded: number | null;
  newestAdded: number | null;
}
type AuditFindingKind =
  | 'duplicates'
  | 'empty_folders'
  | 'orphans'
  | 'duplicate_folders'
  | 'stale'
  | 'untitled'
  | 'broken'
  | 'tracking'
  | 'long_titles'
  | 'deep'
  | 'domains';
type BrokenTier = 'unsafe' | 'device-only' | 'broken';
interface AuditItem {
  id: string;
  title: string;
  url?: string;
  path?: string;
  extra?: string;
  tier?: BrokenTier;
  reasonCode?: string;
}
interface AuditFinding {
  id: string;
  kind: AuditFindingKind;
  title: string;
  description: string;
  severity: 'high' | 'medium' | 'low';
  count: number;
  items: AuditItem[];
  sampleOps: ChatOp[];
}
interface DomainStat {
  domain: string;
  count: number;
  pct: number;
}
interface AuditSuggestionStep {
  id: string;
  title: string;
  description: string;
  severity: 'high' | 'medium' | 'low';
}
type AuditBucket = 'all' | 'account' | 'device';
interface AuditHealthBreakdown {
  label: string;
  deduction: number;
}
interface AuditHistoryEntry {
  scannedAt: number;
  healthScore: number;
  grade: string;
  bucket: AuditBucket;
  bookmarks: number;
  folders: number;
}
interface BookmarkAudit {
  scannedAt: number;
  totals: AuditTotals;
  healthScore: number;
  grade: 'Excellent' | 'Good' | 'Fair' | 'Needs work';
  findings: AuditFinding[];
  domains: DomainStat[];
  suggestions: AuditSuggestionStep[];
  summary: string;
  bucket?: AuditBucket;
  breakdown?: AuditHealthBreakdown[];
  hasTwoBuckets?: boolean;
}
interface CleanupPlanInput {
  audit: BookmarkAudit;
  folders: { id: string; title: string; path: string }[];
  bookmarks: BookmarkSummary[];
  userNote?: string;
}
interface AuditFolderInfo {
  id: string;
  title: string;
  path: string;
  depth: number;
  childCount: number;
  bookmarkCount: number;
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
  | { type: 'TEST_CONNECTION' }
  | { type: 'GET_BOOKMARK_TREE' }
  | { type: 'MOVE_BOOKMARK'; bookmarkId: string; newParentId: string }
  | { type: 'DELETE_BOOKMARK'; bookmarkId: string }
  | { type: 'DELETE_FOLDER'; folderId: string }
  | { type: 'CREATE_FOLDER'; title: string; parentId: string }
  | { type: 'GET_FOLDER_OPTIONS' }
  | {
      type: 'CHAT_PREVIEW';
      history: BookmarkChatTurn[];
      userMessage: string;
      queryHint?: string;
      bucket?: AuditBucket;
    }
  | { type: 'APPLY_CHAT_PLAN'; plan: BookmarkChatPlan }
  | { type: 'AI_CLEANUP_PREVIEW'; userNote?: string; bucket?: AuditBucket }
  | { type: 'RUN_AUDIT'; bucket?: AuditBucket };

/* Background -> panel notification after capture/verify changes pending state. */
interface BackgroundNotification {
  type: 'PENDING_UPDATED' | 'TREE_CHANGED' | 'BOOKMARKS_CHANGED';
}

/* Single reply envelope for every panel request; payload fields are optional. */
interface PanelResponse {
  ok: boolean;
  error?: string;
  pending?: PendingVerification | null;
  settings?: StoredSettings;
  categories?: Category[];
  plan?: OrganizePlan;
  chatPlan?: BookmarkChatPlan;
  result?: { applied: number; errors?: string[] };
  tree?: ChromeBookmarkNode[];
  folderOptions?: FolderOption[];
  audit?: BookmarkAudit;
}

/* Muse Ember client construction options; missing fields mean fallback, not crash. */
interface MuseClientOptions {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
}

/* One copy inside a duplicate group; resolved folder path for display. */
interface DuplicateCopy {
  id: string;
  title: string;
  url: string;
  parentId?: string;
  folderPath?: string;
  dateAdded?: number;
}

/* One normalized-URL group with >1 bookmarks; newest copy first. */
interface DuplicateGroup {
  normalizedUrl: string;
  copies: DuplicateCopy[];
}

/* Precomputed duplicate stats computed on full tree via normalizeUrl; authoritative for chat. */
interface DuplicateInfo {
  totalGroups: number;
  totalExtra: number;
  groups: DuplicateGroup[];
}

/* Organize planning input: prompt plus current folders and a bookmark sample. */
interface PlanOrganizeInput {
  userPrompt: string;
  categories: Category[];
  bookmarks: BookmarkSummary[];
}

/* Input for the bookmark chat — history plus a compact bookmark-tree snapshot. */
interface PlanChatInput {
  history: BookmarkChatTurn[];
  userMessage: string;
  folders: { id: string; title: string; path: string }[];
  bookmarks: BookmarkSummary[];
  duplicateInfo?: DuplicateInfo;
  bucket?: AuditBucket;
}

/* Public Muse client surface used by the background service worker. */
interface MuseClientInstance {
  isConfigured(): boolean;
  classify(input: ClassifyInput, classifierPrompt: string): Promise<ClassifyResult>;
  planOrganize(input: PlanOrganizeInput): Promise<OrganizePlan>;
  planChat(input: PlanChatInput): Promise<BookmarkChatPlan>;
  planCleanup(input: CleanupPlanInput): Promise<BookmarkChatPlan>;
  testConnection(): Promise<{ ok: true }>;
}
