// Shared model types for the extension. Type-only: never loaded at runtime.
// Keeps background, side panel, and lib files on one shape for storage, classification, and messages.

/* Storage keys: literal values double as chrome.storage.local property names. */
interface StorageKeys {
  readonly apiKey: 'apiKey';
  readonly classifierPrompt: 'classifierPrompt';
  readonly pending: 'pendingVerification';
  readonly fallbackFolder: 'fallbackFolder';
  readonly highlight: 'highlightBookmarkId';
}

/* Folder as the classifier sees it; includes nested folders via path. */
interface Category {
  id: string;
  title: string;
  parentId?: string;
  path?: string;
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
  /* 0-based position within destination (or current) folder; omitted = append to end. */
  index?: number;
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
  /* 0-based position within destination (or current) folder; omitted = append to end. */
  index?: number;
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

/* Flat bookmark summary the chat planner sees (up to 300 per preview); mirrors Chrome fields. */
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
  /* Sync bucket tag so duplicate grouping never spans buckets. */
  bucket?: 'account' | 'device';
}

/* Verify ticket stashed after auto-move: Keep / Move elsewhere / Undo. */
// Extended with duplicate info so capture can notify "already bookmarked" with its location.
interface PendingVerification {
  bookmarkId: string;
  title: string;
  url: string;
  previousParentId: string | null;
  targetParentId: string;
  targetParentName: string;
  reason: string;
  source: string;
  /* Epoch ms when the bookmark save succeeded; Saved toast auto-dismisses 15s after this. */
  timestamp: number;
  /* Sync bucket the bookmark landed in; toast shows it next to the folder. */
  bucket?: 'account' | 'device';
  /* Full folder path (e.g. Bookmarks bar / Learning); toast shows the hierarchy. */
  targetParentPath?: string;
  /* True when the URL was already bookmarked before capture; shows "already bookmarked" toast. */
  wasDuplicate?: boolean;
  /* Folder name where the duplicate already lived; shown in the duplicate toast. */
  existingParentName?: string;
  /* Full folder path where the duplicate already lived; shown in the duplicate toast. */
  existingParentPath?: string;
}

/* chrome.storage.local shape; all fields optional so empty storage is valid. */
interface StoredSettings {
  apiKey?: string;
  classifierPrompt?: string;
  fallbackFolder?: string;
  pendingVerification?: PendingVerification | null;
  /* One-shot highlight id set by "View more"; side panel consumes and clears it. */
  highlightBookmarkId?: string | null;
}

/* Folder entry in the flattened hierarchy list used for Move-to dropdowns. */
interface FolderOption {
  id: string;
  title: string;
  depth: number;
  path: string;
}

/* Audit — deterministic scan of the bookmark tree. */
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
  | 'deep'
  | 'domains';
type BrokenTier = 'unsafe' | 'device-only' | 'broken';
/* Why a bookmark is flagged untitled: no title, placeholder text, or URL as title. */
type UntitledReason = 'empty' | 'generic' | 'url-as-title';
interface AuditItem {
  id: string;
  title: string;
  url?: string;
  path?: string;
  extra?: string;
  tier?: BrokenTier;
  dateAdded?: number;
  dateLastUsed?: number;
  reasonCode?: string;
  cleanedUrl?: string;
  removedParams?: string[];
  /* Sync bucket the item lives in; duplicate findings set this. */
  bucket?: 'account' | 'device';
  /* Untitled only: why it was flagged so UI can group and badge it. */
  untitledReason?: UntitledReason;
  /* Untitled only: editable suggestion derived from the URL. */
  suggestedTitle?: string;
}
/* One copy in an audit duplicate group; UI uses this to show keep/delete. */
interface DuplicateAuditCopy {
  id: string;
  title: string;
  url?: string;
  path?: string;
  bucket?: 'account' | 'device';
  dateAdded?: number;
}
/* One normalized-URL duplicate group; copies newest-first, keeper first. */
interface DuplicateAuditGroup {
  normalizedUrl: string;
  bucket?: 'account' | 'device';
  keeperId: string;
  copies: DuplicateAuditCopy[];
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
  /* Duplicates only: total URL groups (count stores extra copies). */
  groupCount?: number;
  /* Duplicates only: full groups incl. keeper for grouped review UI. */
  duplicateGroups?: DuplicateAuditGroup[];
}
interface DomainStat {
  domain: string;
  count: number;
  pct: number;
}
type AuditBucket = 'all' | 'account' | 'device';
interface BookmarkAudit {
  scannedAt: number;
  totals: AuditTotals;
  findings: AuditFinding[];
  domains: DomainStat[];
  summary: string;
  bucket?: AuditBucket;
}
interface AuditFolderInfo {
  id: string;
  title: string;
  /* Parent folder id (Chrome node parentId); used to scope duplicate-folder checks. */
  parentId?: string;
  path: string;
  depth: number;
  childCount: number;
  bookmarkCount: number;
  /* Sync bucket tag; folder-name duplicates never span buckets. */
  bucket?: 'account' | 'device';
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
  | { type: 'TEST_CONNECTION' }
  | { type: 'GET_BOOKMARK_TREE' }
  | {
      type: 'MOVE_BOOKMARK';
      bookmarkId: string;
      newParentId?: string;
      index?: number;
    }
  | { type: 'DELETE_BOOKMARK'; bookmarkId: string }
  | { type: 'DELETE_FOLDER'; folderId: string }
  | { type: 'RENAME_BOOKMARK'; bookmarkId: string; title?: string; url?: string }
  | { type: 'RENAME_FOLDER'; folderId: string; title: string }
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
  | { type: 'RUN_AUDIT'; bucket?: AuditBucket }
  | { type: 'OPEN_PANEL_HIGHLIGHT'; bookmarkId: string };

/* Background -> panel notification after capture/verify changes pending state. */
interface BackgroundNotification {
  type: 'PENDING_UPDATED' | 'TREE_CHANGED' | 'BOOKMARKS_CHANGED' | 'HIGHLIGHT_BOOKMARK';
  /* Bookmark to reveal when type is HIGHLIGHT_BOOKMARK. */
  bookmarkId?: string;
}

/* Single reply envelope for every panel request; payload fields are optional. */
interface PanelResponse {
  ok: boolean;
  error?: string;
  pending?: PendingVerification | null;
  settings?: StoredSettings;
  categories?: Category[];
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
  /* Sync bucket the copy lives in; a group never spans buckets. */
  bucket?: 'account' | 'device';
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

/* Input for the bookmark chat — history plus a compact bookmark-tree snapshot. */
interface PlanChatInput {
  history: BookmarkChatTurn[];
  userMessage: string;
  folders: {
    id: string;
    title: string;
    path: string;
    index?: number;
    bucket?: 'account' | 'device';
  }[];
  bookmarks: BookmarkSummary[];
  duplicateInfo?: DuplicateInfo;
  bucket?: AuditBucket;
}

/* Public Muse client surface used by the background service worker. */
interface MuseClientInstance {
  isConfigured(): boolean;
  classify(input: ClassifyInput, classifierPrompt: string): Promise<ClassifyResult>;
  planChat(input: PlanChatInput): Promise<BookmarkChatPlan>;
  testConnection(): Promise<{ ok: true }>;
}
