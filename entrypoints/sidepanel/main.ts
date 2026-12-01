/* Side-panel controller: browse+chat merged (1) + analyze (2). */
import './style.css';
import { STORAGE_KEYS as K } from '../../lib/defaults';
import {
  analyzeTree,
  buildBucketOf,
  buildDuplicateInfo,
  cleanUrlWithNoTracking,
  filterTreeByBucket,
  suggestedTitleFromUrl,
  trackingParamsInUrl,
  untitledReasonFor,
} from '../../lib/analysis';
import { planChatFallback } from '../../lib/fallback';
import {
  isProtectedFolderNode,
  isReservedFolderName,
  reservedFolderNameError,
} from '../../lib/protected';
import { $, send } from '../../lib/panel';

// --- Hierarchy browser state ---
// Full bookmark tree as returned by background GET_BOOKMARK_TREE.
let lastTree: ChromeBookmarkNode[] = [];
// Flattened folder options for Move-to dropdowns; rebuilt on each tree refresh.
let folderOptions: FolderOption[] = [];
// Expanded folder ids in the hierarchy view; drives collapse/expand.
const expandedFolders = new Set<string>();
// Current filter text from treeSearch; empty means show all.
let treeFilter = '';
// Bucket filter for the two bookmark stores: all | account (synced) | device (local).
// Defaults to device (local) so Browse opens scoped to the local bucket.
let bucketFilter: 'all' | 'account' | 'device' = 'device';
// Dragged bookmark id during HTML5 drag-and-drop (folder drag uses same field for folder id).
let dragId: string | null = null;
// Type of dragged node ('bookmark' | 'folder') so dragover/drop can validate.
let dragType: 'bookmark' | 'folder' | null = null;
// True after first tree is applied; prevents re-seeding expanded set on later refreshes.
let hasInitializedTree = false;
// Snapshot of expandedFolders before filtering; restored when filter clears.
let preFilterExpanded: Set<string> | null = null;
// Pending create-folder parent id for the dialog flow.
let pendingCreateParentId: string | null = null;
// Pending delete snapshot for custom confirm flow.
let pendingDeleteNode: ChromeBookmarkNode | null = null;
// Pending rename node for the rename-dialog flow.
let pendingRenameNode: ChromeBookmarkNode | null = null;
// Kebab trigger that opened the shared node menu, for focus return.
let nodeMenuTrigger: HTMLButtonElement | null = null;
// Node that triggered the move picker for focus restoration.
let movePickerTrigger: HTMLElement | null = null;
// Move-picker kind for the open picker: folders exclude self/descendants as destinations.
let movePickerNodeType: 'bookmark' | 'folder' = 'bookmark';
// --- Bookmark chat state ---
// Conversation thread; history is sent to Muse on each turn for follow-ups.
let chatHistory: BookmarkChatTurn[] = [];
// Previewed chat plan awaiting confirmation; cleared after apply/discard.
let pendingChatPlan: BookmarkChatPlan | null = null;
// True while a chat request is in flight; disables the send button to prevent doubles.
let chatBusy = false;
// True when chat log is scrolled near bottom; auto-scroll only in this state.
let chatNearBottom = true;
// True when last chat plan came from offline fallback (shows offline badge).
let chatOffline = false;
// --- Analyze & Cleanup state ---
// Latest audit result from analyzeTree; drives summary and findings list.
let lastAudit: BookmarkAudit | null = null;
// Selected audit bucket: all | account (synced) | device (local) — scoped analysis.
// Defaults to device (local) so Analyze & Cleanup opens scoped to the local bucket.
let auditBucket: 'all' | 'account' | 'device' = 'device';
// True while an audit is running; disables buttons to prevent doubles.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
let auditBusy = false;
// True after first audit completes; controls empty-state vs results.
let hasAuditedOnce = false;
// Collapsed findings by kind.
const auditCollapsed = new Set<string>();
// Empty-folder review state: per-folder exclusions and collapsed list.
const emptyFolderExcluded = new Set<string>();
let emptyFolderExpanded = false;
const EMPTY_PREVIEW_N = 8;
// Broken tier metadata and per-tier expanded state for grouped triage.
// Bucket scope is already chosen in Analyze header (All/Account/Device) before analysis,
// so the Broken section shows all tiers from that scoped bucket without a second bucket filter.
const BROKEN_TIER_ORDER: BrokenTier[] = ['unsafe', 'device-only', 'broken'];
const BROKEN_TIER_META: Record<BrokenTier, { label: string; icon: string; color: string }> = {
  unsafe: { label: 'Unsafe', icon: '⛔', color: '#b3261e' },
  'device-only': { label: 'Device-only', icon: '🔒', color: '#1a73e8' },
  broken: { label: 'Broken', icon: '❌', color: '#b06000' },
};
const brokenExpandedByTier = new Map<BrokenTier, boolean>();
// Default: unsafe collapsed a bit more, others expanded — encourages selective review.
brokenExpandedByTier.set('unsafe', true);
brokenExpandedByTier.set('device-only', true);
brokenExpandedByTier.set('broken', true);
const brokenSeededFor = new Map<string, number>();
// Stale is a single flat list (no tiers/groups) — bucket scope is fixed in Analyze header.
// Expanded flag drives Show all / Show less for the single list preview.
let staleExpanded = false;
// Armed bulk-delete state (two-step confirm); timeout id to auto-disarm.
let staleDeleteArmTimer: number | null = null;
// Tracking preview state — collapsed shows 8, expanded shows all visible (60 max).
let trackingExpanded = false;
// Untitled reason groups: empty vs placeholder vs URL-as-title. Bucket scope is fixed in Analyze header.
const UNTITLED_REASON_ORDER: UntitledReason[] = ['empty', 'generic', 'url-as-title'];
const UNTITLED_REASON_META: Record<UntitledReason, { label: string; icon: string; help: string }> =
  {
    empty: { label: 'Empty', icon: '⭕', help: 'No title at all — rename or delete.' },
    generic: {
      label: 'Generic',
      icon: '🏷️',
      help: 'Placeholder like Bookmark — rename to something searchable.',
    },
    'url-as-title': {
      label: 'URL as title',
      icon: '🔗',
      help: 'Title is the URL — rename to something searchable.',
    },
  };

// Untitled preview state — collapsed shows 8, expanded shows all visible (50 max).
let untitledExpanded = false;
// User-edited suggested titles keyed by bookmark id; survives collapse like duplicate keepers.
const untitledSuggestedEdits = new Map<string, string>();
// Duplicate group state — keeper choice per normalized URL + bucket; persists across re-renders.
const dupKeeperByGroup = new Map<string, string>();
// Pending duplicate delete awaiting confirm dialog; cleared on apply/cancel.
let pendingDupPlan: { finding: AuditFinding; plan: BookmarkChatPlan } | null = null;

// Generic per-item exclusions for other findings that support per-item checkboxes (duplicates, broken, tracking).
// Empty folders reuses emptyFolderExcluded for backward compat via helper.
const auditItemExcluded = new Map<string, Set<string>>();
// Get the mutable exclusion set for a finding kind, creating it on first use.
function excludedFor(kind: string): Set<string> {
  if (!auditItemExcluded.has(kind)) {
    // Empty folders shares the legacy set so existing selection logic stays in sync.
    if (kind === 'empty_folders') auditItemExcluded.set(kind, emptyFolderExcluded);
    else auditItemExcluded.set(kind, new Set<string>());
  }
  return auditItemExcluded.get(kind) as Set<string>;
}

/* ---------- Direct chrome.bookmarks fallback (avoids "unknown message" when background is stale) ---------- */

// Fetch tree directly from this page context — side panel has the bookmarks permission.
function directGetTree(): Promise<ChromeBookmarkNode[]> {
  return new Promise<ChromeBookmarkNode[]>((resolve, reject) => {
    // chrome.bookmarks.getTree works from any extension page.
    chrome.bookmarks.getTree((tree: chrome.bookmarks.BookmarkTreeNode[]) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve((tree as unknown as ChromeBookmarkNode[]) || []);
    });
  });
}

// Move directly via chrome.bookmarks.move when background lacks the handler; parentId/index map to the API destination.
function directMove(id: string, parentId?: string, index?: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const destination: chrome.bookmarks.MoveDestination = {};
    if (parentId) destination.parentId = parentId;
    if (index !== undefined) destination.index = index;
    chrome.bookmarks.move(id, destination, () => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve();
    });
  });
}

// Delete a bookmark directly when background is stale.
function directDeleteBookmark(id: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    chrome.bookmarks.remove(id, () => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve();
    });
  });
}

// Delete a folder subtree directly when background is stale.
function directDeleteFolder(id: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    chrome.bookmarks.removeTree(id, () => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve();
    });
  });
}

// Create a folder directly when background is stale.
function directCreateFolder(title: string, parentId: string): Promise<void> {
  // chrome.bookmarks.create is skipped for reserved names to match the background guard.
  if (isReservedFolderName(title)) return Promise.reject(new Error(reservedFolderNameError(title)));
  return new Promise<void>((resolve, reject) => {
    chrome.bookmarks.create({ title: title, parentId: parentId }, () => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve();
    });
  });
}

// Create a bookmark directly when background is stale or for undo restore.
function directCreateBookmark(title: string, url: string, parentId: string): Promise<string> {
  const props: chrome.bookmarks.CreateDetails =
    parentId != null && String(parentId).length > 0
      ? { title, url, parentId: String(parentId) }
      : ({ title, url } as chrome.bookmarks.CreateDetails);
  return new Promise<string>((resolve, reject) => {
    // chrome.bookmarks.create creates a bookmark when url is present.
    chrome.bookmarks.create(props, (created) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve(created ? created.id : '');
    });
  });
}

// Create a folder directly without requiring a parent when called from chat.
function directCreateFolderAny(title: string, parentId?: string): Promise<string> {
  // chrome.bookmarks.create is skipped for reserved names to match the background guard.
  if (isReservedFolderName(title)) return Promise.reject(new Error(reservedFolderNameError(title)));
  const props: chrome.bookmarks.CreateDetails =
    parentId != null && String(parentId).length > 0
      ? { title, parentId: String(parentId) }
      : ({ title } as chrome.bookmarks.CreateDetails);
  return new Promise<string>((resolve, reject) => {
    chrome.bookmarks.create(props, (created) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve(created ? created.id : '');
    });
  });
}

// Rename a bookmark directly for chat apply fallback (no background).
function directUpdateBookmark(id: string, patch: { title?: string; url?: string }): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    chrome.bookmarks.update(id, patch as chrome.bookmarks.UpdateChanges, () => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve();
    });
  });
}

// Rename a folder directly for chat apply fallback.
function directUpdateFolder(id: string, title: string): Promise<void> {
  // chrome.bookmarks.update is skipped for reserved names to match the background guard.
  if (isReservedFolderName(title)) return Promise.reject(new Error(reservedFolderNameError(title)));
  return new Promise<void>((resolve, reject) => {
    chrome.bookmarks.update(id, { title }, () => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve();
    });
  });
}

/* ---------- Helpers for the hierarchy browser ---------- */

// Chrome creates a top-level sync folder for phones (usually "Mobile bookmarks" / id 3) that
// is hidden from the built-in bookmarks UI. The id varies by profile/locale, so we never rely
// on it alone — we check title substrings in several languages and top-level position.
// Hide it always (not just when empty) to match Chrome UI; never hide bar/other.
function isEmptyMobileFolder(n: ChromeBookmarkNode): boolean {
  if (!n) return false;
  // Hide regardless of empty — your profile's folder has content via sync but still
  // shouldn't appear in the hierarchy browser.
  // Only top-level folders can be the system sync folder.
  const isTopLevel = !n.parentId || n.parentId === '0';
  if (!isTopLevel) return false;
  if (n.id === '1' || n.id === '2') return false;
  const tLow = (n.title || '').toLowerCase();
  if (tLow === 'bookmarks bar' || tLow === 'other bookmarks') return false;
  if (n.id === '3' || tLow === 'mobile bookmarks') return true;
  if (
    tLow.includes('mobile') ||
    tLow.includes('di động') ||
    tLow.includes('dấu trang') ||
    tLow.includes('mobil')
  )
    return true;
  // Fallback for unfamiliar locale title: any top-level non-bar/other folder is the sync folder.
  return true;
}

// Does a node or any descendant match the filter query? Used to prune the tree.
function subtreeMatches(node: ChromeBookmarkNode, q: string): boolean {
  const lower = q.toLowerCase();
  if (node.title && node.title.toLowerCase().includes(lower)) return true;
  if (node.url && node.url.toLowerCase().includes(lower)) return true;
  // Check children recursively so folders containing a match stay visible.
  return (node.children || []).some((c: ChromeBookmarkNode) => subtreeMatches(c, q));
}

// Count matching bookmarks for the search-count hint.
function countMatches(tree: ChromeBookmarkNode[], q: string): number {
  const lower = q.trim().toLowerCase();
  if (!lower) return 0;
  let n = 0;
  const walk = (node: ChromeBookmarkNode): void => {
    if (isEmptyMobileFolder(node)) return;
    if (isFolderNode(node)) {
      (node.children || []).forEach(walk);
      return;
    }
    const t = (node.title || '').toLowerCase();
    const u = (node.url || '').toLowerCase();
    if (t.includes(lower) || u.includes(lower)) n++;
  };
  (tree || []).forEach((root: ChromeBookmarkNode) => {
    (root.children || []).forEach(walk);
    if (isFolderNode(root) && !isEmptyMobileFolder(root)) walk(root);
  });
  // Fallback: also check top-level directly when shape is flat.
  if (n === 0 && (tree || []).length) {
    const walk2 = (x: ChromeBookmarkNode): void => {
      if (isEmptyMobileFolder(x)) return;
      if (!isFolderNode(x)) {
        const t = (x.title || '').toLowerCase();
        const u = (x.url || '').toLowerCase();
        if (t.includes(lower) || u.includes(lower)) n++;
      }
      (x.children || []).forEach(walk2);
    };
    (tree || []).forEach(walk2);
  }
  return n;
}

// Count total bookmarks/folders for the Section 1 header hint.
// Counts url-less folders and url-bearing bookmarks even when type is missing.
// Excludes empty "Mobile bookmarks" so the header matches the visible tree.
function countNodes(tree: ChromeBookmarkNode[]): { folders: number; bookmarks: number } {
  let folders = 0,
    bookmarks = 0;
  const walk = (n: ChromeBookmarkNode): void => {
    if (isEmptyMobileFolder(n)) return;
    if (n.type === 'folder' || (n.children && !n.url)) folders++;
    else if (n.type === 'bookmark' || n.url) bookmarks++;
    (n.children || []).forEach(walk);
  };
  (tree || []).forEach(walk);
  return { folders, bookmarks };
}

// Find the Bookmarks bar id (usually "1") so New folder defaults there.
function findBookmarksBarId(tree: ChromeBookmarkNode[]): string {
  let found = '1';
  const walk = (n: ChromeBookmarkNode): void => {
    if (n.id === '1' || n.title === 'Bookmarks bar') found = n.id;
    (n.children || []).forEach(walk);
  };
  (tree || []).forEach(walk);
  return found;
}

// True when node should be treated as a folder (children without url when type missing).
function isFolderNode(n: ChromeBookmarkNode): boolean {
  if (n.type === 'folder') return true;
  if (n.type === 'bookmark') return false;
  // No type: presence of children and absence of url indicates a folder.
  return Boolean(n.children && !n.url);
}

// Build flattened FolderOption list client-side so Move selects stay in sync.
// Uses children/url fallback when Chrome omits `type` on some nodes.
function buildFolderOptions(tree: ChromeBookmarkNode[]): FolderOption[] {
  const out: FolderOption[] = [];
  const walk = (node: ChromeBookmarkNode, path: string, depth: number): void => {
    if (isEmptyMobileFolder(node)) return;
    if (isFolderNode(node) && node.id !== '0') {
      const p = path ? path + ' / ' + node.title : node.title;
      out.push({ id: node.id, title: node.title, depth, path: p });
      (node.children || []).forEach((c: ChromeBookmarkNode) => {
        if (isFolderNode(c) && !isEmptyMobileFolder(c)) walk(c, p, depth + 1);
      });
    } else {
      (node.children || []).forEach((c: ChromeBookmarkNode) => {
        if (!isEmptyMobileFolder(c)) walk(c, path, depth);
      });
    }
  };
  (tree || []).forEach((n: ChromeBookmarkNode) => {
    if (!isEmptyMobileFolder(n)) walk(n, '', 0);
  });
  return out;
}

// Update the "N folders · M bookmarks" hint at the top of the browse section.
function updateTreeCount(): void {
  const c = countNodes(lastTree);
  const el = $('treeCount');
  if (el)
    el.textContent = c.bookmarks ? c.folders + ' folders · ' + c.bookmarks + ' bookmarks' : '';
}

// Update search-count hint and clear-button visibility.
function updateSearchCount(): void {
  const el = $('searchCount') as HTMLElement | null;
  const clearBtn = $('clearSearchBtn') as HTMLButtonElement | null;
  if (clearBtn) clearBtn.hidden = !treeFilter;
  if (!el) return;
  if (!treeFilter) {
    el.textContent = '';
    return;
  }
  const n = countMatches(lastTree, treeFilter);
  el.textContent = n + (n === 1 ? ' match' : ' matches');
}

// Append text to el with case-insensitive <mark> highlighting for the active filter.
// Uses TextNode insertion so bookmark titles never inject markup.
function appendHighlighted(el: HTMLElement, text: string, q: string): void {
  const query = (q || '').trim();
  if (!query) {
    el.textContent = text;
    return;
  }
  const lowerText = text.toLowerCase();
  const lowerQ = query.toLowerCase();
  let idx = 0;
  let cursor = 0;
  while (true) {
    const found = lowerText.indexOf(lowerQ, cursor);
    if (found === -1) break;
    if (found > cursor) el.appendChild(document.createTextNode(text.slice(cursor, found)));
    const mark = document.createElement('mark');
    mark.textContent = text.slice(found, found + query.length);
    el.appendChild(mark);
    cursor = found + query.length;
    idx++;
    if (idx > 50) break;
  }
  if (cursor < text.length) el.appendChild(document.createTextNode(text.slice(cursor)));
  if (el.childNodes.length === 0) el.textContent = text;
}

// Deep-clone a node snapshot so undo can recreate it after chrome.bookmarks.remove; keeps all Chrome fields.
function cloneNode(node: ChromeBookmarkNode): ChromeBookmarkNode {
  return {
    id: node.id,
    parentId: node.parentId,
    index: node.index,
    title: node.title,
    url: node.url,
    dateAdded: node.dateAdded,
    dateGroupModified: node.dateGroupModified,
    dateLastUsed: node.dateLastUsed,
    folderType: node.folderType,
    syncing: node.syncing,
    unmodifiable: node.unmodifiable,
    type: node.type,
    children: node.children
      ? node.children.map((c: ChromeBookmarkNode) => cloneNode(c))
      : undefined,
  };
}

/* ---------- Tree actions (background with direct fallback) ---------- */

// Move via background; falls back to direct chrome.bookmarks when background is stale.
// newParentId re-parents (omit to reorder in place); index sets the 0-based sibling slot.
function moveNode(id: string, newParentId?: string, index?: number): Promise<void> {
  // chrome.bookmarks.move is skipped for protected system folders (background rejects too).
  const moving = findNode(lastTree, id);
  if (moving && isProtectedFolderNode(moving)) {
    return Promise.reject(
      new Error('Cannot move "' + (moving.title || id) + '". It is a protected system folder.'),
    );
  }
  // chrome.bookmarks.move cannot re-parent a folder into itself or its descendant.
  if (newParentId && moving && isFolderNode(moving) && isDescendant(lastTree, id, newParentId)) {
    return Promise.reject(
      new Error('Cannot move "' + (moving.title || id) + '" into itself or its subfolder.'),
    );
  }
  return send({ type: 'MOVE_BOOKMARK', bookmarkId: id, newParentId: newParentId, index: index })
    .then((r: PanelResponse) => {
      if (!r.ok) {
        if (r.error === 'unknown message') return directMove(id, newParentId, index);
        throw new Error(r.error || 'move failed');
      }
    })
    .catch((e: Error) => {
      // send() rejects on lastError; also fall back to direct.
      if (e.message && e.message.includes('unknown message'))
        return directMove(id, newParentId, index);
      throw e;
    });
}

// Delete a bookmark via background; fallback to direct when background lacks the handler.
function deleteBookmark(id: string): Promise<void> {
  return send({ type: 'DELETE_BOOKMARK', bookmarkId: id })
    .then((r: PanelResponse) => {
      if (!r.ok) {
        if (r.error === 'unknown message') return directDeleteBookmark(id);
        throw new Error(r.error || 'delete failed');
      }
    })
    .catch((e: Error) => {
      if (e.message && e.message.includes('unknown message')) return directDeleteBookmark(id);
      throw e;
    });
}

// Delete a folder subtree via background; fallback to direct when background is stale.
function deleteFolder(id: string): Promise<void> {
  // chrome.bookmarks.removeTree is skipped for protected system folders (background rejects too).
  const target = findNode(lastTree, id);
  if (target && isProtectedFolderNode(target)) {
    return Promise.reject(
      new Error('Cannot delete "' + (target.title || id) + '". It is a protected system folder.'),
    );
  }
  return send({ type: 'DELETE_FOLDER', folderId: id })
    .then((r: PanelResponse) => {
      if (!r.ok) {
        if (r.error === 'unknown message') return directDeleteFolder(id);
        throw new Error(r.error || 'delete failed');
      }
    })
    .catch((e: Error) => {
      if (e.message && e.message.includes('unknown message')) return directDeleteFolder(id);
      throw e;
    });
}

// Create a folder via background; fallback to direct when background is stale.
function createFolder(title: string, parentId: string): Promise<void> {
  return send({ type: 'CREATE_FOLDER', title: title, parentId: parentId })
    .then((r: PanelResponse) => {
      if (!r.ok) {
        if (r.error === 'unknown message') return directCreateFolder(title, parentId);
        throw new Error(r.error || 'create failed');
      }
    })
    .catch((e: Error) => {
      if (e.message && e.message.includes('unknown message'))
        return directCreateFolder(title, parentId);
      throw e;
    });
}

// Rename a bookmark via background; falls back to direct when background is stale.
function renameBookmark(id: string, patch: { title?: string; url?: string }): Promise<void> {
  return send({ type: 'RENAME_BOOKMARK', bookmarkId: id, title: patch.title, url: patch.url })
    .then((r: PanelResponse) => {
      if (!r.ok) {
        if (r.error === 'unknown message') return directUpdateBookmark(id, patch);
        throw new Error(r.error || 'rename failed');
      }
    })
    .catch((e: Error) => {
      if (e.message && e.message.includes('unknown message'))
        return directUpdateBookmark(id, patch);
      throw e;
    });
}

// Rename a folder via background; falls back to direct when background is stale.
function renameFolder(id: string, title: string): Promise<void> {
  // chrome.bookmarks.update is skipped for protected folders and reserved names.
  if (isReservedFolderName(title)) return Promise.reject(new Error(reservedFolderNameError(title)));
  const target = findNode(lastTree, id);
  if (target && isProtectedFolderNode(target)) {
    return Promise.reject(
      new Error('Cannot rename "' + (target.title || id) + '". It is a protected system folder.'),
    );
  }
  return send({ type: 'RENAME_FOLDER', folderId: id, title })
    .then((r: PanelResponse) => {
      if (!r.ok) {
        if (r.error === 'unknown message') return directUpdateFolder(id, title);
        throw new Error(r.error || 'rename failed');
      }
    })
    .catch((e: Error) => {
      if (e.message && e.message.includes('unknown message')) return directUpdateFolder(id, title);
      throw e;
    });
}

// Recursively restore a deleted node at its original position (undo path).
// chrome.bookmarks.create always appends to the end, so each recreated node is
// moved back to the snapshot index with chrome.bookmarks.move to preserve order.
async function restoreNode(snapshot: ChromeBookmarkNode, parentId: string): Promise<void> {
  if (isFolderNode(snapshot)) {
    // chrome.bookmarks.create without url creates a folder.
    const newId = await new Promise<string>((resolve, reject) => {
      chrome.bookmarks.create(
        { title: snapshot.title || 'Untitled folder', parentId },
        (created) => {
          if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
          resolve(created ? created.id : '');
        },
      );
    });
    for (const child of snapshot.children || []) {
      await restoreNode(child, newId);
    }
    // Put the restored folder back at its original slot among its siblings.
    if (snapshot.index != null) await directMove(newId, parentId, snapshot.index);
    return;
  }
  // Bookmark leaf: recreate with title + url, then move back to its original slot.
  const newId = await directCreateBookmark(
    snapshot.title || snapshot.url || '',
    snapshot.url || '',
    parentId,
  );
  if (snapshot.index != null) await directMove(newId, parentId, snapshot.index);
}

/* ---------- Toast + undo ---------- */

// Auto-dismiss timer for the undo toast; cleared on dismiss and reset on each show.
let toastTimer: number | null = null;

// Show a toast with an optional Undo action; auto-hides after 15s unless closed earlier.
function showToast(message: string, onUndo?: () => void): void {
  const toast = $('undoToast') as HTMLElement | null;
  const msg = $('toastMessage') as HTMLElement | null;
  const undoBtn = $('toastUndoBtn') as HTMLButtonElement | null;
  if (!toast || !msg || !undoBtn) return;
  msg.textContent = message;
  toast.hidden = false;
  // Restart the 15s auto-dismiss window on each new toast.
  if (toastTimer != null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => hideToast(), 15000);
  // Swap the click handler per toast instead of stacking listeners.
  const fresh = undoBtn.cloneNode(true) as HTMLButtonElement;
  undoBtn.parentNode?.replaceChild(fresh, undoBtn);
  if (onUndo) {
    fresh.hidden = false;
    fresh.addEventListener('click', () => {
      hideToast();
      onUndo();
    });
  } else {
    fresh.hidden = true;
  }
}

// Hide the toast; the user dismisses it with ✕, after Undo, or after 15s.
function hideToast(): void {
  if (toastTimer != null) {
    window.clearTimeout(toastTimer);
    toastTimer = null;
  }
  const toast = $('undoToast') as HTMLElement | null;
  if (toast) toast.hidden = true;
}

/* ---------- Dialog helpers (inline create/delete) ---------- */

// Open the create-folder dialog for a parent id; replaces window.prompt.
function openCreateFolderDialog(parentId: string, parentTitle: string): void {
  pendingCreateParentId = parentId;
  const dlg = $('createFolderDialog') as HTMLDialogElement | null;
  const hint = $('createFolderHint') as HTMLElement | null;
  const input = $('createFolderInput') as HTMLInputElement | null;
  const err = $('createFolderError') as HTMLElement | null;
  if (!dlg || !input) return;
  if (hint) hint.textContent = 'In "' + (parentTitle || 'folder') + '"';
  if (err) err.textContent = '';
  input.value = 'New folder';
  try {
    dlg.showModal();
  } catch {
    dlg.setAttribute('open', '');
  }
  setTimeout(() => input.select(), 0);
}

// Close the create-folder dialog without creating.
function closeCreateFolderDialog(): void {
  const dlg = $('createFolderDialog') as HTMLDialogElement | null;
  if (dlg && dlg.open) dlg.close();
  pendingCreateParentId = null;
}

// Commit the create-folder dialog by calling createFolder.
function confirmCreateFolder(): void {
  const input = $('createFolderInput') as HTMLInputElement | null;
  const err = $('createFolderError') as HTMLElement | null;
  const name = input ? input.value.trim() : '';
  if (!name) {
    if (err) err.textContent = 'Enter a folder name.';
    return;
  }
  if (isReservedFolderName(name)) {
    if (err) err.textContent = reservedFolderNameError(name);
    return;
  }
  if (!pendingCreateParentId) return;
  createFolder(name, pendingCreateParentId)
    .then(() => {
      closeCreateFolderDialog();
      expandedFolders.add(pendingCreateParentId || '');
      refreshTree();
    })
    .catch((e: Error) => {
      if (err) err.textContent = e.message;
    });
}

// Open the delete-confirm dialog for a node snapshot.
function openDeleteDialog(node: ChromeBookmarkNode, isFolder: boolean): void {
  pendingDeleteNode = cloneNode(node);
  const dlg = $('deleteDialog') as HTMLDialogElement | null;
  const text = $('deleteText') as HTMLElement | null;
  const err = $('deleteError') as HTMLElement | null;
  if (!dlg) return;
  const label = node.title || 'this item';
  if (text)
    text.textContent = isFolder
      ? 'Delete "' + label + '" and all its bookmarks? You can Undo from the toast.'
      : 'Delete "' + label + '"? You can Undo from the toast.';
  if (err) err.textContent = '';
  try {
    dlg.showModal();
  } catch {
    dlg.setAttribute('open', '');
  }
}

// Close the delete dialog without deleting.
function closeDeleteDialog(): void {
  const dlg = $('deleteDialog') as HTMLDialogElement | null;
  if (dlg && dlg.open) dlg.close();
  pendingDeleteNode = null;
}

// Execute the confirmed delete and offer Undo via restoreNode.
// After a single delete from Browse or Analyze, re-run audit so empty counts stay in sync.
function confirmDelete(): void {
  const node = pendingDeleteNode;
  const err = $('deleteError') as HTMLElement | null;
  if (!node) return;
  const isFolder = isFolderNode(node);
  // chrome.bookmarks.removeTree is never used for protected system folders.
  if (isFolder && isProtectedFolderNode(node)) {
    if (err) {
      err.textContent =
        'Cannot delete "' + (node.title || 'folder') + '". It is a protected system folder.';
    } else {
      $('treeError').textContent =
        'Cannot delete "' + (node.title || 'folder') + '". It is a protected system folder.';
    }
    return;
  }
  const snapshot = cloneNode(node);
  const parentId = node.parentId || findBookmarksBarId(lastTree);
  const label = node.title || 'item';
  closeDeleteDialog();
  const del = isFolder ? deleteFolder(node.id) : deleteBookmark(node.id);
  del
    .then(() => {
      if (isFolder) expandedFolders.delete(node.id);
      refreshTree();
      if (hasAuditedOnce) setTimeout(() => handleRunAudit(), 300);
      showToast('Deleted "' + label + '".', () => {
        restoreNode(snapshot, parentId)
          .then(() => {
            refreshTree();
            if (hasAuditedOnce) setTimeout(() => handleRunAudit(), 300);
          })
          .catch((e: Error) => {
            $('treeError').textContent = e.message;
          });
      });
    })
    .catch((e: Error) => {
      if (err) err.textContent = e.message;
      else $('treeError').textContent = e.message;
    });
}

/* ---------- Rename dialog + kebab node menu ---------- */

// Open the rename dialog for a folder or bookmark node.
function openRenameDialog(node: ChromeBookmarkNode): void {
  pendingRenameNode = cloneNode(node);
  const dlg = $('renameDialog') as HTMLDialogElement | null;
  const titleInput = $('renameTitleInput') as HTMLInputElement | null;
  const urlInput = $('renameUrlInput') as HTMLInputElement | null;
  const urlRow = $('renameUrlRow') as HTMLElement | null;
  const heading = $('renameTitle') as HTMLElement | null;
  const err = $('renameError') as HTMLElement | null;
  if (!dlg || !titleInput) return;
  const isFolder = isFolderNode(node);
  if (heading) heading.textContent = isFolder ? 'Rename folder' : 'Edit bookmark';
  titleInput.value = node.title || '';
  if (urlRow) urlRow.hidden = isFolder;
  if (urlInput) urlInput.value = isFolder ? '' : node.url || '';
  if (err) err.textContent = '';
  try {
    dlg.showModal();
  } catch {
    dlg.setAttribute('open', '');
  }
  setTimeout(() => {
    titleInput.focus();
    titleInput.select();
  }, 0);
}

// Close the rename dialog without saving.
function closeRenameDialog(): void {
  const dlg = $('renameDialog') as HTMLDialogElement | null;
  if (dlg && dlg.open) dlg.close();
  pendingRenameNode = null;
}

// Validate and commit the rename (folder title, or bookmark title + URL).
function confirmRename(): void {
  const node = pendingRenameNode;
  const titleInput = $('renameTitleInput') as HTMLInputElement | null;
  const urlInput = $('renameUrlInput') as HTMLInputElement | null;
  const err = $('renameError') as HTMLElement | null;
  if (!node) return;
  const title = titleInput ? titleInput.value.trim() : '';
  if (!title) {
    if (err) err.textContent = 'Enter a title.';
    return;
  }
  const isFolder = isFolderNode(node);
  if (isFolder) {
    // chrome.bookmarks.update is never used to rename a protected system folder.
    if (isProtectedFolderNode(node)) {
      if (err)
        err.textContent =
          'Cannot rename "' + (node.title || 'folder') + '". It is a protected system folder.';
      return;
    }
    if (isReservedFolderName(title)) {
      if (err) err.textContent = reservedFolderNameError(title);
      return;
    }
    renameFolder(node.id, title)
      .then(() => {
        closeRenameDialog();
        refreshTree();
      })
      .catch((e: Error) => {
        if (err) err.textContent = e.message;
        else $('treeError').textContent = e.message;
      });
    return;
  }
  const url = urlInput ? urlInput.value.trim() : '';
  if (url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        if (err) err.textContent = 'URL must start with http:// or https://.';
        return;
      }
    } catch {
      if (err) err.textContent = 'Enter a valid URL, e.g. https://example.com.';
      return;
    }
  }
  renameBookmark(node.id, url ? { title, url } : { title })
    .then(() => {
      closeRenameDialog();
      refreshTree();
    })
    .catch((e: Error) => {
      if (err) err.textContent = e.message;
      else $('treeError').textContent = e.message;
    });
}

// Close the shared kebab menu and restore focus to its trigger.
function closeNodeMenu(refocus = true): void {
  const menu = $('nodeMenu') as HTMLElement | null;
  if (menu) menu.hidden = true;
  if (nodeMenuTrigger) {
    nodeMenuTrigger.setAttribute('aria-expanded', 'false');
    if (refocus) nodeMenuTrigger.focus();
  }
  nodeMenuTrigger = null;
}

// Build one labelled item for the kebab dropdown.
function makeMenuItem(label: string, danger: boolean, onPick: () => void): HTMLButtonElement {
  const item = document.createElement('button');
  item.type = 'button';
  item.className = 'node-menu-item' + (danger ? ' danger' : '');
  item.setAttribute('role', 'menuitem');
  item.textContent = label;
  item.addEventListener('click', (e: Event) => {
    e.stopPropagation();
    closeNodeMenu(false);
    onPick();
  });
  return item;
}

// Open the shared kebab dropdown anchored to the trigger.
// Folders offer + Folder / Rename / Move / Delete; bookmarks offer Rename / Move / Delete.
function openNodeMenu(trigger: HTMLButtonElement, node: ChromeBookmarkNode): void {
  const menu = $('nodeMenu') as HTMLElement | null;
  if (!menu) return;
  if (!menu.hidden && nodeMenuTrigger === trigger) {
    closeNodeMenu();
    return;
  }
  closeMovePicker();
  nodeMenuTrigger = trigger;
  trigger.setAttribute('aria-expanded', 'true');
  menu.innerHTML = '';
  if (isFolderNode(node)) {
    menu.appendChild(
      makeMenuItem('+ Folder', false, () =>
        openCreateFolderDialog(node.id, node.title || 'folder'),
      ),
    );
    // Protected system folders keep + Folder but offer no Rename/Move/Delete.
    if (!isProtectedFolderNode(node)) {
      menu.appendChild(makeMenuItem('Rename', false, () => openRenameDialog(node)));
      menu.appendChild(
        makeMenuItem('Move', false, () =>
          openMovePicker(trigger, node.id, node.parentId, 'folder'),
        ),
      );
      menu.appendChild(makeMenuItem('Delete', true, () => openDeleteDialog(node, true)));
    }
  } else {
    menu.appendChild(makeMenuItem('Rename', false, () => openRenameDialog(node)));
    menu.appendChild(
      makeMenuItem('Move', false, () =>
        openMovePicker(trigger, node.id, node.parentId, 'bookmark'),
      ),
    );
    menu.appendChild(makeMenuItem('Delete', true, () => openDeleteDialog(node, false)));
  }
  const rect = trigger.getBoundingClientRect();
  menu.hidden = false;
  const menuW = menu.offsetWidth || 148;
  const menuH = menu.offsetHeight || 120;
  const left = Math.min(
    Math.max(8, rect.right - menuW),
    Math.max(8, window.innerWidth - menuW - 8),
  );
  const below = rect.bottom + 6;
  const top = below + menuH > window.innerHeight - 8 ? Math.max(8, rect.top - menuH - 6) : below;
  menu.style.left = left + 'px';
  menu.style.top = top + 'px';
  const first = menu.querySelector<HTMLButtonElement>('.node-menu-item');
  if (first) first.focus();
}

// Create the single 3-dot button that opens the node menu for a row.
function makeKebabButton(node: ChromeBookmarkNode): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'kebab-btn';
  btn.textContent = '⋯';
  btn.title = 'More actions…';
  const label = node.title || (isFolderNode(node) ? 'folder' : 'bookmark');
  btn.setAttribute('aria-label', 'Actions for "' + label + '"');
  btn.setAttribute('aria-haspopup', 'menu');
  btn.setAttribute('aria-expanded', 'false');
  btn.addEventListener('click', (e: Event) => {
    e.stopPropagation();
    openNodeMenu(btn, node);
  });
  return btn;
}

/* ---------- Move picker (replaces 64px select) ---------- */

// Open the folder-picker popover anchored to the trigger; supports search.
// Toggles closed when the same trigger is clicked again. Works for bookmarks and folders.
function openMovePicker(
  trigger: HTMLElement,
  nodeId: string,
  currentParentId?: string,
  nodeType: 'bookmark' | 'folder' = 'bookmark',
): void {
  const picker = $('movePicker') as HTMLElement | null;
  if (!picker) return;
  if (!picker.hidden && movePickerTrigger === trigger) {
    closeMovePicker();
    return;
  }
  movePickerTrigger = trigger;
  movePickerNodeType = nodeType;
  const scrim = $('movePickerScrim') as HTMLElement | null;
  const search = $('movePickerSearch') as HTMLInputElement | null;
  picker.hidden = false;
  if (scrim) scrim.hidden = false;
  const rect = trigger.getBoundingClientRect();
  picker.style.left = Math.max(8, rect.left - 220) + 'px';
  // Clamp to viewport so the popover never renders off-screen bottom.
  const maxTop = Math.max(8, window.innerHeight - 360);
  picker.style.top = Math.min(maxTop, rect.bottom + 6) + 'px';
  if (search) {
    search.value = '';
  }
  renderMovePickerList(nodeId, currentParentId || '', '');
  if (search) setTimeout(() => search.focus(), 0);
  if (search) {
    search.oninput = () => {
      renderMovePickerList(nodeId, currentParentId || '', search.value || '');
    };
  }
}

// Close the move picker and restore focus to its trigger.
function closeMovePicker(): void {
  const picker = $('movePicker') as HTMLElement | null;
  const scrim = $('movePickerScrim') as HTMLElement | null;
  if (picker) picker.hidden = true;
  if (scrim) scrim.hidden = true;
  if (movePickerTrigger) {
    movePickerTrigger.focus();
    movePickerTrigger = null;
  }
  movePickerNodeType = 'bookmark';
}

// Build one labelled Move-picker row (folder destination or reorder position).
function makeMovePickerItem(
  label: string,
  indentDepth: number,
  onPick: () => void,
): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'move-picker-item';
  const indent = document.createElement('span');
  indent.className = 'indent';
  indent.textContent = '─'.repeat(indentDepth) + ' ';
  const span = document.createElement('span');
  span.textContent = label;
  btn.appendChild(indent);
  btn.appendChild(span);
  btn.addEventListener('click', () => {
    closeMovePicker();
    onPick();
  });
  return btn;
}

// Render picker rows: reorder positions in the current folder + folder destinations.
// Folders exclude themselves and descendants; searching hides the reorder section.
function renderMovePickerList(nodeId: string, currentParentId: string, query: string): void {
  const list = $('movePickerList') as HTMLElement | null;
  if (!list) return;
  list.innerHTML = '';
  const q = query.trim().toLowerCase();
  // chrome.bookmarks.move cannot re-parent a folder into itself/descendant — hide those.
  const forbidden = new Set<string>();
  if (movePickerNodeType === 'folder') collectSubtreeIds(nodeId, forbidden);
  const doMove = (
    destParentId: string | undefined,
    index?: number,
    destFolderId?: string,
  ): void => {
    moveNode(nodeId, destParentId, index)
      .then(() => {
        if (destFolderId) expandedFolders.add(destFolderId);
        refreshTree();
      })
      .catch((err: Error) => {
        $('treeError').textContent = err.message;
      });
  };
  // Search mode: plain folder destinations (current folder excluded as before).
  if (q) {
    const options = folderOptions.filter(
      (o: FolderOption) => o.id !== currentParentId && !forbidden.has(o.id),
    );
    const filtered = options.filter((o: FolderOption) => o.path.toLowerCase().includes(q));
    if (filtered.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'move-picker-empty';
      empty.textContent = 'No folders match "' + query + '".';
      list.appendChild(empty);
      return;
    }
    filtered.slice(0, 120).forEach((opt: FolderOption) => {
      list.appendChild(
        makeMovePickerItem(opt.path, opt.depth, () => doMove(opt.id, undefined, opt.id)),
      );
    });
    return;
  }
  // Reorder in the current folder: every gap becomes a pickable position.
  const siblings = getSiblingsForParent(currentParentId);
  const oldIndex = siblings.findIndex((s: ChromeBookmarkNode) => s.id === nodeId);
  if (siblings.length > 1 && oldIndex >= 0) {
    const heading = document.createElement('div');
    heading.className = 'move-picker-heading';
    const here =
      !currentParentId || currentParentId === '0'
        ? 'top level'
        : '"' + displayPathFor(currentParentId) + '"';
    heading.textContent =
      'Reorder in ' + here + ' — position ' + (oldIndex + 1) + ' of ' + siblings.length;
    list.appendChild(heading);
    const without = siblings.filter((s: ChromeBookmarkNode) => s.id !== nodeId);
    for (let pos = 0; pos <= without.length; pos++) {
      if (pos === oldIndex) continue; // Already here; the heading shows the current slot.
      const prev = without[pos - 1];
      const next = without[pos];
      let label: string;
      if (pos === 0)
        label = 'Position 1 — first (before "' + (next ? next.title || '…' : '…') + '")';
      else if (pos === without.length)
        label =
          'Position ' + (pos + 1) + ' — last (after "' + (prev ? prev.title || '…' : '…') + '")';
      else
        label =
          'Position ' +
          (pos + 1) +
          ' — between "' +
          (prev ? prev.title || '…' : '…') +
          '" and "' +
          (next ? next.title || '…' : '…') +
          '"';
      const finalIndex = pos;
      list.appendChild(
        makeMovePickerItem(label, 0, () => doMove(currentParentId || undefined, finalIndex)),
      );
    }
    const divider = document.createElement('div');
    divider.className = 'move-picker-heading';
    divider.textContent = 'Move to another folder (added to end)';
    list.appendChild(divider);
  }
  // Folder destinations (current folder lives in the reorder section above).
  const rest = folderOptions.filter(
    (o: FolderOption) => o.id !== currentParentId && !forbidden.has(o.id),
  );
  if (rest.length === 0 && siblings.length <= 1) {
    const empty = document.createElement('div');
    empty.className = 'move-picker-empty';
    empty.textContent = 'No other folders.';
    list.appendChild(empty);
    return;
  }
  rest.slice(0, 120).forEach((opt: FolderOption) => {
    list.appendChild(
      makeMovePickerItem(opt.path, opt.depth, () => doMove(opt.id, undefined, opt.id)),
    );
  });
}

// Apply a fetched tree to state and re-render; extracts the first-load auto-expand.
function applyTree(tree: ChromeBookmarkNode[]): void {
  lastTree = tree || [];
  folderOptions = buildFolderOptions(lastTree);
  // Sync unified bucket hint (browse+chat share one bucket) to new tree counts.
  if (typeof bucketFilter !== 'undefined') {
    // bucketFilter is defined at module top; keep guarded for first-load ordering.
    try {
      const chatHint = $('chatHint') as HTMLElement | null;
      if (chatHint) {
        const snap = buildChatSnapshot();
        const dup = snap.duplicateInfo ? snap.duplicateInfo.totalGroups : 0;
        chatHint.textContent =
          bucketLabel(bucketFilter) + (dup ? ` · ${dup} duplicate groups` : '');
      }
    } catch {
      // ignore missing chat element on first load
    }
  }
  // First load: start collapsed, expanding only the Bookmarks bar for orientation.
  // The user can Expand all or toggle individual folders.
  if (!hasInitializedTree && lastTree.length) {
    hasInitializedTree = true;
    const barId = findBookmarksBarId(lastTree);
    // Clear any prior state (search may have polluted it) and seed minimally.
    expandedFolders.clear();
    expandedFolders.add(barId);
    // Also expand Other bookmarks if present so both top buckets are visible.
    const root = lastTree[0];
    const topRaw =
      root && root.children && root.id === '0'
        ? root.children
        : root
          ? root.children || []
          : lastTree;
    (topRaw || []).forEach((n: ChromeBookmarkNode) => {
      if (!isEmptyMobileFolder(n) && isFolderNode(n) && (n.id === '1' || n.id === '2')) {
        expandedFolders.add(n.id);
      }
    });
  }
  // Fallback: if client-side build found no folders (e.g. tree shape edge cases),
  // ask the background for the authoritative list and re-render selects.
  if (folderOptions.length === 0 && lastTree.length) {
    send({ type: 'GET_FOLDER_OPTIONS' })
      .then((r: PanelResponse) => {
        if (r.ok && r.folderOptions && r.folderOptions.length) {
          folderOptions = r.folderOptions;
          renderBookmarkTree();
        } else {
          // Final fallback: rebuild from direct tree again with tolerant check.
          const alt = buildFolderOptions(lastTree);
          if (alt.length) {
            folderOptions = alt;
            renderBookmarkTree();
          }
        }
      })
      .catch(() => {
        // direct rebuild already tried; keep what we have
      });
  }
  renderBookmarkTree();
  // Consume a "View more" highlight only once this tree actually holds the bookmark.
  // A stale snapshot (capture still settling) must keep the pending id so the next
  // refresh can reveal it instead of dropping the highlight forever.
  if (pendingHighlightId && findNode(lastTree, pendingHighlightId)) {
    highlightRefreshAttempts = 0;
    const hid = pendingHighlightId;
    revealHighlight(hid);
  } else if (pendingHighlightId) {
    if (highlightRefreshAttempts < HIGHLIGHT_MAX_REFRESH) {
      highlightRefreshAttempts++;
      window.setTimeout(refreshTree, HIGHLIGHT_RETRY_MS);
    } else {
      // Give up after bounded retries and clear the one-shot id so it cannot
      // refire on every later panel open.
      pendingHighlightId = null;
      highlightRefreshAttempts = 0;
      try {
        // chrome.storage.local clears the one-shot highlight id.
        chrome.storage.local.set({ [K.highlight]: null });
      } catch {
        /* storage unavailable; live message path still covers a live panel */
      }
    }
  }
}

// Timeout id that auto-dismisses the "No changes." hint; reset on each refresh.
let treeStatusTimer: number | null = null;

// Clear the refresh status hint and cancel its auto-dismiss timer.
function clearTreeStatus(): void {
  if (treeStatusTimer != null) {
    window.clearTimeout(treeStatusTimer);
    treeStatusTimer = null;
  }
  const status = $('treeStatus');
  if (status) status.textContent = '';
}

// Show the refresh status hint and auto-dismiss it after a few seconds.
function showTreeStatus(msg: string): void {
  clearTreeStatus();
  const status = $('treeStatus');
  if (!status) return;
  status.textContent = msg;
  treeStatusTimer = window.setTimeout(() => {
    treeStatusTimer = null;
    const el = $('treeStatus');
    if (el) el.textContent = '';
  }, 3000);
}

// True when two trees hold identical data; used to tell a manual refresh it changed nothing.
function treesEqual(a: ChromeBookmarkNode[], b: ChromeBookmarkNode[]): boolean {
  return JSON.stringify(a || []) === JSON.stringify(b || []);
}

// Re-fetch the full tree; prefers background but falls back to direct chrome.bookmarks.
// Returns a promise so the Refresh button can show spinning/disabled feedback until done.
// fromRefreshButton is true only for the manual ↻ click, which shows "No changes." when the
// fetched tree matches the current one (automatic refreshes stay silent).
function refreshTree(fromRefreshButton = false): Promise<void> {
  const err = $('treeError');
  if (err) err.textContent = '';
  clearTreeStatus();
  if (!hasInitializedTree) {
    showSkeleton();
  }
  // Apply a fetched tree and, for manual clicks, note when it changed nothing.
  const applyAndNote = (tree: ChromeBookmarkNode[]): void => {
    const unchanged = fromRefreshButton && hasInitializedTree && treesEqual(lastTree, tree);
    applyTree(tree);
    if (unchanged) showTreeStatus('No changes.');
  };
  return send({ type: 'GET_BOOKMARK_TREE' })
    .then((r: PanelResponse) => {
      if (r.ok && r.tree) {
        applyAndNote(r.tree);
        return;
      }
      // Stale background returns "unknown message" — use direct fetch from this page instead.
      if (r.error === 'unknown message') return directGetTree().then((tree) => applyAndNote(tree));
      if (err) err.textContent = r.error || 'Failed to load tree.';
    })
    .catch(() => {
      // Background worker inactive / lastError — try direct; show reload hint if that also fails.
      directGetTree()
        .then((tree: ChromeBookmarkNode[]) => applyAndNote(tree))
        .catch(() => {
          if (err)
            err.textContent =
              'Failed to load tree. Reload the extension (chrome://extensions → Reload) and ensure the bookmarks permission is granted.';
        });
    });
}

// Show shimmer rows while the first tree loads so the panel does not look blank.
function showSkeleton(): void {
  const container = $('bookmarkTree') as HTMLElement | null;
  if (!container || container.childElementCount > 0) return;
  container.innerHTML = '';
  const wrap = document.createElement('div');
  wrap.className = 'tree-skeleton';
  for (let i = 0; i < 5; i++) {
    const row = document.createElement('div');
    row.className = 'skeleton-row';
    row.style.width = 60 + (i % 3) * 15 + '%';
    wrap.appendChild(row);
  }
  container.appendChild(wrap);
}

// Look up a node by id in the current tree (for bar detection / path building).
function findNode(tree: ChromeBookmarkNode[], id: string): ChromeBookmarkNode | null {
  let found: ChromeBookmarkNode | null = null;
  const walk = (n: ChromeBookmarkNode): void => {
    if (n.id === id) found = n;
    (n.children || []).forEach(walk);
  };
  (tree || []).forEach(walk);
  return found;
}

// Look up the parent id of a node id in the current tree.
function findParentId(tree: ChromeBookmarkNode[], id: string): string | null {
  let parent: string | null = null;
  const walk = (n: ChromeBookmarkNode): void => {
    (n.children || []).forEach((c: ChromeBookmarkNode) => {
      if (c.id === id) parent = n.id;
      walk(c);
    });
  };
  (tree || []).forEach(walk);
  return parent;
}

// Ordered children of a parent ('' / '0' = top level), deduped by id in tree order.
// chrome.bookmarks indexes count every child, so keep hidden folders for index math.
function getSiblingsForParent(parentId: string): ChromeBookmarkNode[] {
  const raw: ChromeBookmarkNode[] | null =
    !parentId || parentId === '0'
      ? (lastTree[0] && lastTree[0].children) || lastTree || []
      : (findNode(lastTree, parentId)?.children as ChromeBookmarkNode[] | undefined) || [];
  const seen = new Set<string>();
  const out: ChromeBookmarkNode[] = [];
  for (const n of raw || []) {
    if (!n || seen.has(n.id)) continue;
    seen.add(n.id);
    out.push(n);
  }
  return out;
}

// Add a node id plus every descendant id to a set; used to forbid folder self/descendant drops.
function collectSubtreeIds(id: string, into: Set<string>): void {
  const start = findNode(lastTree, id);
  if (!start) {
    into.add(id);
    return;
  }
  const walk = (n: ChromeBookmarkNode): void => {
    into.add(n.id);
    (n.children || []).forEach(walk);
  };
  walk(start);
}

// True when a sibling insertion is a no-op (already at that gap).
function isNoOpReorder(oldIndex: number, finalIndex: number): boolean {
  return finalIndex === oldIndex;
}

// Convert "insert before/after target sibling" to the chrome.bookmarks final index.
// targetIndex is the sibling's current index including the dragged node; final index
// counts siblings after the dragged node is removed.
function reorderIndexFor(oldIndex: number, targetIndex: number, after: boolean): number {
  const gap = after ? targetIndex + 1 : targetIndex;
  return gap > oldIndex ? gap - 1 : gap;
}

// Clear every drag indicator after a drop or drag end.
function clearDropIndicators(): void {
  document.querySelectorAll('.drag-over,.drop-before,.drop-after').forEach((el: Element) => {
    el.classList.remove('drag-over', 'drop-before', 'drop-after');
  });
}

// Resolve which drop zone the pointer is in for a row of the given height.
function dropZone(e: DragEvent, el: HTMLElement): 'before' | 'into' | 'after' {
  const rect = el.getBoundingClientRect();
  if (e.clientY < rect.top + rect.height * 0.33) return 'before';
  if (e.clientY > rect.top + rect.height * 0.67) return 'after';
  return 'into';
}

/* ---------- Rendering ---------- */

// Render the full hierarchy into #bookmarkTree, grouped by bucket.
// Chrome merges two stores into one tree: "In my Google account" (synced) and
// "Only on this device" (local). When titles collide (two "Bookmarks bar" etc.)
// they are different ids — we surface them as two buckets, not merged.
// Preserves scroll position and keyboard focus across re-renders.
function renderBookmarkTree(): void {
  const container = $('bookmarkTree') as HTMLElement;
  if (!container) return;
  closeNodeMenu(false);
  // Preserve scroll + focus so toggling a folder does not jump the view.
  const prevScroll = container.scrollTop;
  const active = document.activeElement as HTMLElement | null;
  const prevFocusId = active ? active.getAttribute('data-focus-id') : null;
  const prevFocusTreeId =
    active?.getAttribute('data-tree-id') || (active?.dataset.id as string | undefined) || null;
  container.innerHTML = '';
  updateTreeCount();
  updateSearchCount();
  if (!lastTree || lastTree.length === 0) {
    container.textContent = 'No bookmarks.';
    return;
  }
  const root = lastTree[0];
  const topRaw =
    root && root.children && root.id === '0'
      ? root.children
      : root && root.children
        ? root.children
        : lastTree;
  // Dedupe by id (some profiles return duplicate ids after sync).
  const seenTop = new Set<string>();
  const top = (topRaw || []).filter((n: ChromeBookmarkNode) => {
    if (seenTop.has(n.id)) return false;
    seenTop.add(n.id);
    return true;
  });
  if (top.length === 0) {
    container.textContent = 'Empty.';
    return;
  }
  // Split top into buckets by title occurrence: 1st "Bookmarks bar" -> account, 2nd -> device.
  const titleCount: Record<string, number> = {};
  const bucketNodes: Record<'account' | 'device', ChromeBookmarkNode[]> = {
    account: [],
    device: [],
  };
  top.forEach((n: ChromeBookmarkNode) => {
    if (isEmptyMobileFolder(n)) return;
    if (treeFilter && !subtreeMatches(n, treeFilter)) return;
    const key = (n.title || '').toLowerCase();
    const occ = titleCount[key] || 0;
    titleCount[key] = occ + 1;
    if (occ === 0) bucketNodes.account.push(n);
    else bucketNodes.device.push(n);
  });
  const hasTwoBuckets = bucketNodes.account.length > 0 && bucketNodes.device.length > 0;
  const bucketsToShow: Array<{
    key: 'account' | 'device';
    label: string;
    nodes: ChromeBookmarkNode[];
  }> = [];
  if (bucketFilter === 'all') {
    if (hasTwoBuckets || treeFilter) {
      // Keep stable bucket headers during filtering so context is never lost.
      bucketsToShow.push({
        key: 'account',
        label: 'In my Google account',
        nodes: bucketNodes.account,
      });
      bucketsToShow.push({
        key: 'device',
        label: 'Only on this device',
        nodes: bucketNodes.device,
      });
    } else {
      // No duplicates detected — show as single flat list without headers.
      bucketsToShow.push({
        key: 'account',
        label: '',
        nodes: top.filter((n: ChromeBookmarkNode) => {
          if (isEmptyMobileFolder(n)) return false;
          if (treeFilter) return subtreeMatches(n, treeFilter);
          return true;
        }),
      });
    }
  } else if (bucketFilter === 'account') {
    bucketsToShow.push({
      key: 'account',
      label: 'In my Google account',
      nodes: bucketNodes.account,
    });
  } else {
    bucketsToShow.push({ key: 'device', label: 'Only on this device', nodes: bucketNodes.device });
  }
  // When filtering, force-expand matches so they are visible.
  // (We mutate expandedFolders only for this render; the pre-filter snapshot is kept in bind().)
  bucketsToShow.forEach((b) => {
    if (b.nodes.length === 0 && b.label) {
      if (!treeFilter) {
        const head = document.createElement('div');
        head.className = 'bucket-header';
        head.textContent = b.label;
        container.appendChild(head);
        const empty = document.createElement('div');
        empty.className = 'muted bucket-empty';
        empty.textContent = 'No bookmarks in this bucket.';
        container.appendChild(empty);
        return;
      }
      if (container.childElementCount === 0) {
        const head = document.createElement('div');
        head.className = 'bucket-header';
        head.textContent = b.label;
        container.appendChild(head);
      }
      return;
    }
    if (b.label) {
      // Persistent headers — do not hide when empty during filter.
      const head = document.createElement('div');
      head.className = 'bucket-header';
      head.textContent = b.label;
      container.appendChild(head);
    }
    b.nodes.forEach((node: ChromeBookmarkNode) => {
      const el = renderNode(node);
      if (el) container.appendChild(el);
    });
  });
  if (container.childElementCount === 0 && treeFilter) {
    const empty = document.createElement('div');
    empty.className = 'muted';
    empty.textContent = 'No matches for "' + treeFilter + '".';
    container.appendChild(empty);
  } else if (container.querySelectorAll('.bucket-header').length === 0 && treeFilter) {
    // Filtered out both buckets without header.
  }
  // Restore scroll + focus.
  container.scrollTop = prevScroll;
  // A recent "View more" reveal outranks the restore above: re-pin its row so a
  // render landing mid smooth-scroll cannot strand the bookmark out of view.
  if (highlightScrollId) {
    const target = container.querySelector(
      `[data-tree-id="${CSS.escape(highlightScrollId)}"]`,
    ) as HTMLElement | null;
    if (target) {
      target.scrollIntoView({ block: 'center' });
      target.classList.add('is-locate-highlight');
    }
  }
  if (prevFocusId || prevFocusTreeId) {
    const sel =
      (prevFocusId ? '[data-focus-id="' + prevFocusId + '"]' : null) ||
      (prevFocusTreeId ? '[data-tree-id="' + prevFocusTreeId + '"]' : null);
    if (sel) {
      const el = sel ? (container.querySelector(sel) as HTMLElement | null) : null;
      if (el) el.focus({ preventScroll: true });
    }
  }
}

// Build a DOM element for one tree node (folder with children or a bookmark row).
function renderNode(node: ChromeBookmarkNode): HTMLElement | null {
  if (!node) return null;
  if (node.type === 'folder') return renderFolder(node);
  if (node.type === 'bookmark') return renderBookmark(node);
  // Fallback for nodes where Chrome omits type: url => bookmark, children => folder.
  if ((node as ChromeBookmarkNode).url) return renderBookmark(node);
  if (node.children) return renderFolder(node);
  return null;
}

// Expand every folder; used by the "Expand all" toolbar button.
function expandAllFolders(): void {
  const walk = (n: ChromeBookmarkNode): void => {
    if (isFolderNode(n) && n.id !== '0') expandedFolders.add(n.id);
    (n.children || []).forEach(walk);
  };
  (lastTree || []).forEach(walk);
  renderBookmarkTree();
}

// Collapse every folder; used by the "Collapse all" toolbar button.
function collapseAllFolders(): void {
  expandedFolders.clear();
  const barId = findBookmarksBarId(lastTree);
  expandedFolders.add(barId);
  renderBookmarkTree();
}

// Collect visible treeitems in DOM order for arrow-key navigation.
function getVisibleTreeItems(): HTMLElement[] {
  const container = $('bookmarkTree') as HTMLElement | null;
  if (!container) return [];
  const items = Array.from(container.querySelectorAll<HTMLElement>('[role="treeitem"]'));
  return items.filter((el) => {
    // Exclude hidden descendants of collapsed folders.
    if (el.offsetParent === null && !container.contains(el)) return false;
    // offsetHeight is 0 for display:none ancestors — covers collapsed children.
    return el.offsetHeight > 0 || el.getBoundingClientRect().height > 0;
  });
}

// Render a folder: collapsible header + children container; header is a drop target.
function renderFolder(node: ChromeBookmarkNode): HTMLElement {
  const wrapper = document.createElement('div');
  wrapper.className = 'tree-node folder-node';
  wrapper.dataset.id = node.id;
  wrapper.setAttribute('role', 'group');
  const hasChildren = (node.children || []).length > 0;
  const expanded =
    expandedFolders.has(node.id) ||
    Boolean(treeFilter && hasChildren && subtreeMatches(node, treeFilter));
  // Do not mutate expandedFolders during render; filtering expansion is derived.
  // Header — click toggles, drag-over highlights as a move target.
  const header = document.createElement('div');
  header.className = 'folder-header';
  header.dataset.folderId = node.id;
  header.setAttribute('role', 'treeitem');
  header.setAttribute('data-tree-id', node.id);
  header.setAttribute('aria-expanded', String(Boolean(expanded && hasChildren)));
  header.setAttribute(
    'aria-label',
    (node.title || 'folder') +
      (hasChildren ? ', ' + (node.children || []).length + ' items' : ', empty'),
  );
  header.tabIndex = 0;
  // Protected system folders cannot be dragged (moving them is blocked everywhere).
  const protectedFolder = isProtectedFolderNode(node);
  header.draggable = !protectedFolder;
  if (protectedFolder) {
    header.title = 'Protected system folder — cannot be moved, renamed, or deleted.';
  }
  header.addEventListener('click', (e: Event) => {
    // Clicking the header (not a button) toggles.
    if ((e.target as HTMLElement).closest('button')) return;
    if (!hasChildren) return;
    if (expandedFolders.has(node.id)) expandedFolders.delete(node.id);
    else expandedFolders.add(node.id);
    renderBookmarkTree();
  });
  header.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      const t = e.target as HTMLElement;
      if (t === header) {
        e.preventDefault();
        if (!hasChildren) return;
        if (expandedFolders.has(node.id)) expandedFolders.delete(node.id);
        else expandedFolders.add(node.id);
        renderBookmarkTree();
      }
    }
  });
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'toggle-btn';
  toggle.textContent = hasChildren ? (expanded ? '▾' : '▸') : '·';
  toggle.title = hasChildren ? (expanded ? 'Collapse' : 'Expand') : 'Empty folder';
  toggle.tabIndex = -1;
  toggle.setAttribute('aria-hidden', 'true');
  toggle.setAttribute(
    'aria-label',
    ((expanded ? 'Collapse ' : 'Expand ') + (node.title || 'folder')) as string,
  );
  toggle.addEventListener('click', (e: Event) => {
    e.stopPropagation();
    if (expandedFolders.has(node.id)) expandedFolders.delete(node.id);
    else expandedFolders.add(node.id);
    renderBookmarkTree();
  });
  const icon = document.createElement('span');
  icon.className = 'folder-icon';
  icon.textContent = expanded && hasChildren ? '📂' : '📁';
  icon.setAttribute('aria-hidden', 'true');
  const title = document.createElement('span');
  title.className = 'folder-title';
  appendHighlighted(title, node.title || '(untitled)', treeFilter);
  title.title = node.title || '';
  const count = document.createElement('span');
  count.className = 'badge';
  const childCount = (node.children || []).length;
  count.textContent = childCount ? String(childCount) : '';
  // Folder actions live behind one 3-dot menu to save row width.
  header.appendChild(toggle);
  header.appendChild(icon);
  header.appendChild(title);
  if (childCount) header.appendChild(count);
  header.appendChild(makeKebabButton(node));
  // Drag source for folders (move folder onto/around siblings).
  header.addEventListener('dragstart', (e: DragEvent) => {
    dragId = node.id;
    dragType = 'folder';
    if (e.dataTransfer) {
      e.dataTransfer.setData('text/plain', node.id);
      e.dataTransfer.effectAllowed = 'move';
    }
    header.classList.add('dragging');
  });
  header.addEventListener('dragend', () => {
    dragId = null;
    dragType = null;
    header.classList.remove('dragging');
    clearDropIndicators();
  });
  // Drop target zones: top/bottom edge = reorder before/after this sibling;
  // middle = move into this folder. Highlights track the pointer zone live.
  header.addEventListener('dragover', (e: DragEvent) => {
    e.preventDefault();
    const targetId = dragId;
    if (!targetId || targetId === node.id) return;
    const dragged = findNode(lastTree, targetId);
    if (dragged && isProtectedFolderNode(dragged)) return;
    const zone = dropZone(e, header);
    clearDropIndicators();
    if (zone === 'into') {
      // Do not allow dropping a folder into its own descendant.
      if (dragType === 'folder' && isDescendant(lastTree, targetId, node.id)) return;
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      header.classList.add('drag-over');
      return;
    }
    const destParent = node.parentId || findParentId(lastTree, node.id) || '';
    // Reordering into the dragged folder's own subtree is a self-parent — blocked.
    if (
      dragType === 'folder' &&
      destParent &&
      (destParent === targetId || isDescendant(lastTree, targetId, destParent))
    )
      return;
    const targetIndex = getSiblingsForParent(destParent).findIndex(
      (s: ChromeBookmarkNode) => s.id === node.id,
    );
    if (targetIndex < 0) return;
    // Cross-parent insert and same-parent reorder both show the edge line.
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    header.classList.add(zone === 'before' ? 'drop-before' : 'drop-after');
  });
  header.addEventListener('dragleave', () => {
    header.classList.remove('drag-over', 'drop-before', 'drop-after');
  });
  header.addEventListener('drop', (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const dragoverId = (e.dataTransfer && e.dataTransfer.getData('text/plain')) || dragId;
    const type = dragType;
    clearDropIndicators();
    if (!dragoverId) return;
    // Protected system folders are never dropped/moved, even if drag data is stale.
    const dragged = findNode(lastTree, dragoverId);
    if (dragged && isProtectedFolderNode(dragged)) return;
    if (dragoverId === node.id) return; // cannot drop onto itself
    const zone = dropZone(e, header);
    if (zone === 'into') {
      // Do not allow dropping a folder into its own descendant.
      if (type === 'folder' && isDescendant(lastTree, dragoverId, node.id)) return;
      if (type === 'bookmark' || type === 'folder') {
        moveNode(dragoverId, node.id)
          .then(() => {
            // Ensure target stays expanded so the moved item is visible.
            expandedFolders.add(node.id);
            refreshTree();
          })
          .catch((err: Error) => {
            $('treeError').textContent = err.message;
          });
      }
      return;
    }
    // Edge drop: place next to this sibling in its parent folder.
    const destParent = node.parentId || findParentId(lastTree, node.id) || '';
    if (
      type === 'folder' &&
      destParent &&
      (destParent === dragoverId || isDescendant(lastTree, dragoverId, destParent))
    )
      return;
    const siblings = getSiblingsForParent(destParent);
    const oldIndex = siblings.findIndex((s: ChromeBookmarkNode) => s.id === dragoverId);
    const targetIndex = siblings.findIndex((s: ChromeBookmarkNode) => s.id === node.id);
    if (targetIndex < 0) return;
    // Same-folder final index counts after removal; cross-folder inserts directly.
    const finalIndex =
      oldIndex < 0
        ? zone === 'after'
          ? targetIndex + 1
          : targetIndex
        : reorderIndexFor(oldIndex, targetIndex, zone === 'after');
    if (oldIndex >= 0 && isNoOpReorder(oldIndex, finalIndex)) return;
    if (type === 'bookmark' || type === 'folder') {
      moveNode(dragoverId, destParent || undefined, finalIndex)
        .then(() => {
          expandedFolders.add(destParent);
          refreshTree();
        })
        .catch((err: Error) => {
          $('treeError').textContent = err.message;
        });
    }
  });
  wrapper.appendChild(header);
  // Children — deduped by id to avoid duplicate headers after sync quirks.
  if (hasChildren) {
    const childrenEl = document.createElement('div');
    childrenEl.className = 'folder-children';
    childrenEl.setAttribute('role', 'group');
    if (!expanded) childrenEl.style.display = 'none';
    const seenChild = new Set<string>();
    (node.children || []).forEach((child: ChromeBookmarkNode) => {
      if (seenChild.has(child.id)) return;
      seenChild.add(child.id);
      if (isEmptyMobileFolder(child)) return;
      if (treeFilter && !subtreeMatches(child, treeFilter)) return;
      const el = renderNode(child);
      if (el) childrenEl.appendChild(el);
    });
    wrapper.appendChild(childrenEl);
  }
  return wrapper;
}

// Render a bookmark row: draggable, with favicon, hostname, and a 3-dot action menu.
function renderBookmark(node: ChromeBookmarkNode): HTMLElement {
  const row = document.createElement('div');
  row.className = 'bookmark-row';
  row.dataset.id = node.id;
  row.setAttribute('role', 'treeitem');
  row.setAttribute('data-tree-id', node.id);
  row.setAttribute('aria-label', (node.title || 'bookmark') + ' — ' + (node.url || ''));
  row.tabIndex = 0;
  row.draggable = true;
  const handle = document.createElement('span');
  handle.className = 'drag-handle';
  handle.textContent = '⋮⋮';
  handle.title = 'Drag to move';
  handle.setAttribute('aria-hidden', 'true');
  const icon = document.createElement('span');
  icon.className = 'bm-icon';
  icon.setAttribute('aria-hidden', 'true');
  // Real favicon from Google service with emoji fallback.
  if (node.url) {
    try {
      const host = new URL(node.url).hostname;
      const img = document.createElement('img');
      img.className = 'bm-favicon';
      img.alt = '';
      img.src = 'https://www.google.com/s2/favicons?domain=' + encodeURIComponent(host) + '&sz=32';
      img.onerror = () => {
        img.remove();
        icon.textContent = '🌐';
      };
      icon.appendChild(img);
    } catch {
      icon.textContent = '🌐';
    }
  } else {
    icon.textContent = '🌐';
  }
  const link = document.createElement('a');
  link.href = node.url || '#';
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.className = 'bm-title';
  link.tabIndex = -1;
  // Highlight match in title text.
  link.innerHTML = '';
  appendHighlighted(link, node.title || node.url || '(untitled)', treeFilter);
  link.title = node.url || '';
  // Hostname line (replaces hidden full URL) for fast scanning.
  const hostSpan = document.createElement('span');
  hostSpan.className = 'bm-host muted';
  try {
    hostSpan.textContent = node.url ? new URL(node.url).hostname : '';
  } catch {
    hostSpan.textContent = (node.url || '').replace(/^https?:\/\//, '').slice(0, 42);
  }
  hostSpan.title = node.url || '';
  // Bookmark actions live behind one 3-dot menu to save row width.
  // Keep row click-opening on title link only; drag handle handled by draggable row.
  row.addEventListener('click', (e: Event) => {
    // Prevent accidental navigation when clicking non-link areas.
    if ((e.target as HTMLElement).closest('a, button')) return;
  });
  // Drag source for bookmarks (reorder among siblings or move onto a folder edge).
  row.addEventListener('dragstart', (e: DragEvent) => {
    dragId = node.id;
    dragType = 'bookmark';
    if (e.dataTransfer) {
      e.dataTransfer.setData('text/plain', node.id);
      e.dataTransfer.effectAllowed = 'move';
    }
    row.classList.add('dragging');
  });
  row.addEventListener('dragend', () => {
    dragId = null;
    dragType = null;
    row.classList.remove('dragging');
    clearDropIndicators();
  });
  // Drop target: top/bottom edge reorders before/after this bookmark in its folder.
  row.addEventListener('dragover', (e: DragEvent) => {
    e.preventDefault();
    const targetId = dragId;
    if (!targetId || targetId === node.id) return;
    const dragged = findNode(lastTree, targetId);
    if (dragged && isProtectedFolderNode(dragged)) return;
    if (dragType === 'folder') {
      const destParent = node.parentId || findParentId(lastTree, node.id) || '';
      // A folder cannot be reordered under itself/descendant — same guard as folders.
      if (destParent && (destParent === targetId || isDescendant(lastTree, targetId, destParent)))
        return;
    }
    const zone = dropZone(e, row);
    clearDropIndicators();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    row.classList.add(zone === 'after' ? 'drop-after' : 'drop-before');
  });
  row.addEventListener('dragleave', () => {
    row.classList.remove('drop-before', 'drop-after');
  });
  row.addEventListener('drop', (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const dragoverId = (e.dataTransfer && e.dataTransfer.getData('text/plain')) || dragId;
    const type = dragType;
    clearDropIndicators();
    if (!dragoverId || dragoverId === node.id) return;
    const dragged = findNode(lastTree, dragoverId);
    if (dragged && isProtectedFolderNode(dragged)) return;
    const after = dropZone(e, row) === 'after';
    const destParent = node.parentId || findParentId(lastTree, node.id) || '';
    if (
      type === 'folder' &&
      destParent &&
      (destParent === dragoverId || isDescendant(lastTree, dragoverId, destParent))
    )
      return;
    const siblings = getSiblingsForParent(destParent);
    const oldIndex = siblings.findIndex((s: ChromeBookmarkNode) => s.id === dragoverId);
    const targetIndex = siblings.findIndex((s: ChromeBookmarkNode) => s.id === node.id);
    if (targetIndex < 0) return;
    const finalIndex =
      oldIndex < 0
        ? after
          ? targetIndex + 1
          : targetIndex
        : reorderIndexFor(oldIndex, targetIndex, after);
    if (oldIndex >= 0 && isNoOpReorder(oldIndex, finalIndex)) return;
    if (type === 'bookmark' || type === 'folder') {
      moveNode(dragoverId, destParent || undefined, finalIndex)
        .then(() => {
          expandedFolders.add(destParent);
          refreshTree();
        })
        .catch((err: Error) => {
          $('treeError').textContent = err.message;
        });
    }
  });
  row.appendChild(handle);
  row.appendChild(icon);
  row.appendChild(link);
  row.appendChild(hostSpan);
  row.appendChild(makeKebabButton(node));
  return row;
}

// Is targetId a descendant of ancestorId? Used to block dropping a folder into itself.
function isDescendant(tree: ChromeBookmarkNode[], ancestorId: string, targetId: string): boolean {
  const anc = findNode(tree, ancestorId);
  if (!anc) return false;
  let found = false;
  const walk = (n: ChromeBookmarkNode): void => {
    if (n.id === targetId) found = true;
    (n.children || []).forEach(walk);
  };
  walk(anc);
  return found;
}

/* ---------- Bookmark chat — conversational moves/creates/edits + Q&A ---------- */

// Build the compact folder/bookmark snapshot the chat model needs from the live tree; keeps all Chrome fields.
// Scoped to the active bucketFilter via filterTreeByBucket; duplicateInfo is precomputed on scoped full list before truncation.
// Every entry is tagged with its bucket so duplicate grouping stays per-bucket even for 'all'.
function buildChatSnapshot(): {
  folders: {
    id: string;
    title: string;
    path: string;
    index?: number;
    bucket?: 'account' | 'device';
  }[];
  bookmarks: BookmarkSummary[];
  duplicateInfo: DuplicateInfo;
} {
  const folders: {
    id: string;
    title: string;
    path: string;
    index?: number;
    bucket?: 'account' | 'device';
  }[] = [];
  const bookmarks: BookmarkSummary[] = [];
  const bookmarksWithPath: (BookmarkSummary & { folderPath: string })[] = [];
  const isFolder = (n: ChromeBookmarkNode): boolean => {
    if (n.type === 'folder') return true;
    if (n.type === 'bookmark') return false;
    return Boolean(n.children && !n.url);
  };
  const walk = (node: ChromeBookmarkNode, path: string): void => {
    if (isFolder(node) && node.id !== '0') {
      const next = path ? path + ' / ' + node.title : node.title;
      folders.push({
        id: node.id,
        title: node.title,
        path: next,
        index: node.index,
        bucket: bucketOf.get(node.id),
      });
      (node.children || []).forEach((c) => walk(c, next));
    } else if (!isFolder(node) && node.url) {
      const bm: BookmarkSummary = {
        id: node.id,
        title: node.title,
        url: node.url,
        parentId: node.parentId,
        index: node.index,
        dateAdded: node.dateAdded,
        dateGroupModified: node.dateGroupModified,
        dateLastUsed: node.dateLastUsed,
        folderType: node.folderType,
        syncing: node.syncing,
        unmodifiable: node.unmodifiable,
      };
      // Tag the bookmark so per-bucket duplicate grouping can scope it.
      bm.bucket = bucketOf.get(node.id);
      bookmarks.push(bm);
      bookmarksWithPath.push({ ...bm, folderPath: path || '(root)' });
    } else {
      (node.children || []).forEach((c) => walk(c, path));
    }
  };
  const scoped = filterTreeByBucket(lastTree || [], bucketFilter);
  const bucketOf = buildBucketOf(scoped || []);
  // Single-bucket scoped trees mislabel via split; force the requested bucket.
  const forceBucket = bucketFilter;
  if (forceBucket !== 'all') bucketOf.forEach((_, id) => bucketOf.set(id, forceBucket));
  (scoped || []).forEach((n) => walk(n, ''));
  const duplicateInfo = buildDuplicateInfo(bookmarksWithPath, folders, bucketOf);
  return { folders, bookmarks: bookmarks.slice(0, 300), duplicateInfo };
}

// Resolve an id to a short display title; falls back to the id when unknown.
function displayTitleFor(id: string): string {
  if (!id) return '';
  const f = folderOptions.find((o) => o.id === id);
  if (f) return f.title;
  let found: string | null = null;
  const walk = (n: ChromeBookmarkNode): void => {
    if (n.id === id) found = n.title;
    (n.children || []).forEach(walk);
  };
  (lastTree || []).forEach(walk);
  if (found) return found as unknown as string;
  return id;
}

// Resolve a folder id to its full breadcrumb path for preview/review disambiguation.
// Title alone collides across buckets/parents; path shows where the folder lives.
function displayPathFor(id: string): string {
  if (!id) return '';
  const f = folderOptions.find((o) => o.id === id);
  const path = f ? f.path : '';
  if (path) return path;
  // Walk the live tree to rebuild the breadcrumb when folderOptions is stale.
  let best = '';
  const walk = (n: ChromeBookmarkNode, trail: string[]): void => {
    if (n.id === id) {
      best = [...trail, n.title].join(' / ');
      return;
    }
    const next = isFolderNode(n) && n.id !== '0' ? [...trail, n.title] : trail;
    (n.children || []).forEach((c) => walk(c, next));
  };
  (lastTree || []).forEach((n) => walk(n, []));
  return best || displayTitleFor(id);
}

// Human-readable label for one chat action shown in the preview list.
// Delete-folder previews show full path so identical titles in different parents are distinguishable.
function describeChatOp(op: ChatOp): string {
  if (op.op === 'create_folder') {
    const parent = op.parentId ? displayTitleFor(op.parentId) : '';
    return 'Create folder "' + op.name + '"' + (parent ? ' inside "' + parent + '"' : '');
  }
  if (op.op === 'rename_folder')
    return 'Rename folder "' + displayTitleFor(op.folderId) + '" → "' + op.newName + '"';
  if (op.op === 'move_folder') {
    const destId = (op as { toFolderId?: string }).toFolderId;
    const destRef = (op as { toFolderRef?: string }).toFolderRef;
    // No destination means a same-parent reorder, so describe position only.
    if (!destId && !destRef)
      return (
        'Reorder folder "' + displayPathFor(op.folderId) + '" to position ' + String(op.index ?? 0)
      );
    const dest = destId ? displayTitleFor(destId) : destRef || 'new folder';
    const pos = op.index !== undefined ? ' at position ' + op.index : '';
    return 'Move folder "' + displayPathFor(op.folderId) + '" into "' + dest + '"' + pos;
  }
  if (op.op === 'move_bookmark') {
    // No destination means a same-parent reorder, so describe position only.
    if (!op.toFolderId && !op.toFolderRef)
      return (
        'Reorder bookmark "' +
        displayTitleFor(op.bookmarkId) +
        '" to position ' +
        String(op.index ?? 0)
      );
    const dest = op.toFolderId ? displayTitleFor(op.toFolderId) : op.toFolderRef || 'new folder';
    const pos = op.index !== undefined ? ' at position ' + op.index : '';
    return 'Move bookmark "' + displayTitleFor(op.bookmarkId) + '" → "' + dest + '"' + pos;
  }
  if (op.op === 'rename_bookmark') {
    const parts: string[] = [];
    if (op.newTitle) parts.push('title → "' + op.newTitle + '"');
    if (op.newUrl) parts.push('url → ' + op.newUrl);
    return 'Edit bookmark "' + displayTitleFor(op.bookmarkId) + '" (' + parts.join(', ') + ')';
  }
  if (op.op === 'create_bookmark') {
    const dest = op.toFolderId ? displayTitleFor(op.toFolderId) : op.toFolderRef;
    return (
      'Create bookmark "' +
      op.title +
      '"' +
      (dest ? ' in "' + displayTitleFor(dest) + '"' : '') +
      ' — ' +
      op.url
    );
  }
  if (op.op === 'delete_bookmark')
    return 'Delete bookmark "' + displayTitleFor(op.bookmarkId) + '"';
  if (op.op === 'delete_folder')
    return 'Delete folder "' + displayPathFor(op.folderId) + '" (and its contents)';
  return 'Action';
}

// Escape HTML before applying chat markdown so model output cannot inject.
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Light markdown for chat answers — links, code, bold/italic — for scannable duplicate reports.
function renderChatMarkdown(text: string): string {
  let html = escapeHtml(text);
  // Code fences ```...``` -> pre (bounded snapshot per prompt).
  html = html.replace(/```([\s\S]*?)```/g, (_m, c: string) => `<pre>${c.trim()}</pre>`);
  // Inline code `x`
  html = html.replace(/`([^`]+?)`/g, '<code>$1</code>');
  // Bold **x** — escape * inside char class to keep lint happy.

  html = html.replace(/\*\*([^*]+?)\*\*/g, '<strong>$1</strong>');
  // Italic *x*

  html = html.replace(/(?<!\w)\*([^*]+?)\*(?!\w)/g, '<em>$1</em>');
  // Auto-links — only http(s) to stay safe on chrome scheme.
  html = html.replace(
    /(https?:\/\/[^\s<)\]]+)/g,
    '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>',
  );
  return html;
}

// Render the bucket-aware empty state with a duplicate CTA.
// Shows switch affordance when this bucket has no bookmarks.
function renderChatEmpty(): void {
  const log = $('chatLog') as HTMLElement | null;
  if (!log || log.childElementCount > 0) return;
  const snap = buildChatSnapshot();
  const dupCount = snap.duplicateInfo ? snap.duplicateInfo.totalGroups : 0;
  const empty = document.createElement('div');
  empty.className = 'chat-empty';
  empty.setAttribute('role', 'status');
  const p = document.createElement('p');
  p.style.margin = '0';
  if (snap.bookmarks.length === 0 && bucketFilter !== 'all') {
    p.textContent =
      bucketFilter === 'account'
        ? 'No bookmarks in this Google account bucket.'
        : 'No bookmarks on this device bucket.';
    const switchBtn = document.createElement('button');
    switchBtn.type = 'button';
    switchBtn.className = 'toolbar-btn';
    switchBtn.textContent = 'Switch to All →';
    switchBtn.addEventListener('click', () => setUnifiedBucket('all'));
    const cta = document.createElement('div');
    cta.className = 'empty-cta';
    cta.appendChild(switchBtn);
    empty.appendChild(p);
    empty.appendChild(cta);
  } else {
    const label =
      bucketFilter === 'account'
        ? 'Account (synced)'
        : bucketFilter === 'device'
          ? 'Device (local)'
          : 'All';
    p.textContent = `No messages yet in ${label}. Ask about ${snap.bookmarks.length} bookmarks or try “Are there duplicates?”.`;
    const cta = document.createElement('div');
    cta.className = 'empty-cta';
    const dupBtn = document.createElement('button');
    dupBtn.type = 'button';
    dupBtn.className = 'chip chip-primary';
    dupBtn.textContent =
      dupCount > 0 ? `🔁 Check duplicates (${dupCount} groups)` : '🔁 Check duplicates';
    dupBtn.addEventListener('click', () => submitChatMessage('Are there any duplicate bookmarks?'));
    const countBtn = document.createElement('button');
    countBtn.type = 'button';
    countBtn.className = 'chip';
    countBtn.textContent = 'How many bookmarks?';
    countBtn.addEventListener('click', () => submitChatMessage('how many bookmarks do I have?'));
    cta.appendChild(dupBtn);
    cta.appendChild(countBtn);
    empty.appendChild(p);
    empty.appendChild(cta);
  }
  log.appendChild(empty);
}

// Remove the empty placeholder the first message arrives.
function clearChatEmpty(): void {
  const log = $('chatLog') as HTMLElement | null;
  if (!log) return;
  const empty = log.querySelector('.chat-empty');
  if (empty) empty.remove();
}

// Scroll the log to the newest bubble; respects user scroll-away (preserve position).
function scrollChatToBottom(force = false): void {
  const log = $('chatLog') as HTMLElement | null;
  if (!log) return;
  const jump = $('chatJumpBottom') as HTMLButtonElement | null;
  if (!force && !chatNearBottom) {
    if (jump) jump.hidden = false;
    return;
  }
  requestAnimationFrame(() => {
    log.scrollTop = log.scrollHeight;
    if (jump) jump.hidden = true;
  });
}

// Note scroll position so auto-scroll does not yank the user while they read history.
function isChatNearBottom(): boolean {
  const log = $('chatLog') as HTMLElement | null;
  if (!log) return true;
  return log.scrollHeight - log.scrollTop - log.clientHeight < 40;
}

// Append a chat bubble with timestamp, bucket badge, copy button, and markdown for assistant.
function appendChatBubble(role: 'user' | 'assistant', text: string): HTMLElement {
  clearChatEmpty();
  const log = $('chatLog') as HTMLElement | null;
  const wrap = document.createElement('div');
  wrap.className = 'msg ' + role;
  wrap.dataset.text = text;
  const avatar = document.createElement('span');
  avatar.className = 'avatar';
  avatar.textContent = role === 'user' ? 'You' : '🤖';
  const body = document.createElement('div');
  body.className = 'msg-body';
  const meta = document.createElement('div');
  meta.className = 'msg-meta';
  const name = document.createElement('span');
  name.textContent = role === 'user' ? 'You' : 'Assistant';
  meta.appendChild(name);
  const time = document.createElement('span');
  time.className = 'msg-time';
  time.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  meta.appendChild(time);
  if (role === 'assistant' && bucketFilter) {
    const b = document.createElement('span');
    b.className = 'msg-bucket';
    b.textContent =
      bucketFilter === 'account' ? 'Account' : bucketFilter === 'device' ? 'Device' : 'All';
    meta.appendChild(b);
  }
  // Copy button — visible on hover/focus, keeps chat decluttered.
  const actions = document.createElement('span');
  actions.className = 'msg-actions';
  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'msg-copy-btn';
  copyBtn.textContent = 'Copy';
  copyBtn.setAttribute('aria-label', 'Copy message');
  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text);
      const prev = copyBtn.textContent;
      copyBtn.textContent = 'Copied';
      setTimeout(() => {
        copyBtn.textContent = prev;
      }, 900);
    } catch {
      // clipboard may be unavailable in restricted context
    }
  });
  actions.appendChild(copyBtn);
  meta.appendChild(actions);
  const textEl = document.createElement('div');
  textEl.className = 'msg-text';
  if (role === 'assistant') textEl.innerHTML = renderChatMarkdown(text);
  else textEl.textContent = text;
  body.appendChild(meta);
  body.appendChild(textEl);
  wrap.appendChild(avatar);
  wrap.appendChild(body);
  if (log) log.appendChild(wrap);
  scrollChatToBottom(true);
  return wrap;
}

// Show a typing indicator while waiting for Muse.
function appendTypingIndicator(): void {
  clearChatEmpty();
  const log = $('chatLog') as HTMLElement | null;
  if (!log) return;
  if (log.querySelector('.msg-typing')) return;
  const wrap = document.createElement('div');
  wrap.className = 'msg assistant';
  wrap.setAttribute('data-typing', '1');
  const avatar = document.createElement('span');
  avatar.className = 'avatar';
  avatar.textContent = '🤖';
  const body = document.createElement('div');
  body.className = 'msg-body msg-typing';
  body.textContent = 'Thinking…';
  wrap.appendChild(avatar);
  wrap.appendChild(body);
  log.appendChild(wrap);
  scrollChatToBottom();
}

// Remove the typing indicator once the reply lands.
function removeTypingIndicator(): void {
  const log = $('chatLog') as HTMLElement | null;
  if (!log) return;
  const t = log.querySelector('[data-typing]');
  if (t) t.remove();
}

// Show a non-chat banner inside the log (bucket switch, offline note).
function appendChatBanner(text: string): void {
  clearChatEmpty();
  const log = $('chatLog') as HTMLElement | null;
  if (!log) return;
  const b = document.createElement('div');
  b.className = 'msg-banner';
  b.textContent = text;
  b.setAttribute('role', 'status');
  log.appendChild(b);
  scrollChatToBottom(true);
}

// Auto-grow the textarea to content height so long questions stay visible.
function autoGrowChatInput(el: HTMLTextAreaElement): void {
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 120) + 'px';
}

// Sync Clear button disabled state to history presence.
function updateChatInputState(): void {
  const clearBtn = $('chatClearBtn') as HTMLButtonElement | null;
  if (clearBtn) clearBtn.disabled = chatBusy || chatHistory.length === 0;
  const sendBtn = $('chatSendBtn') as HTMLButtonElement | null;
  const input = $('chatInput') as HTMLTextAreaElement | null;
  if (sendBtn && input) sendBtn.disabled = chatBusy || input.value.trim().length === 0;
  const offline = $('chatOfflineBadge') as HTMLElement | null;
  if (offline) offline.hidden = !chatOffline;
}

// Refresh contextual suggestion chips based on bucket and duplicateInfo; hides after first exchange.
function renderChatSuggestions(): void {
  const wrap = $('chatSuggestions') as HTMLElement | null;
  if (!wrap) return;
  wrap.innerHTML = '';
  const snap = buildChatSnapshot();
  const dupGroups = snap.duplicateInfo ? snap.duplicateInfo.totalGroups : 0;
  const hasHistory = chatHistory.length > 0;
  // Duplicate badge in bucket row.
  const badge = $('chatDuplicateBadge') as HTMLElement | null;
  if (badge) {
    if (dupGroups > 0) {
      badge.hidden = false;
      badge.textContent = `${dupGroups} duplicate groups`;
    } else if (snap.bookmarks.length > 0) {
      badge.hidden = false;
      badge.textContent = 'No duplicates';
    } else {
      badge.hidden = true;
    }
  }
  const chips: Array<{ label: string; suggest: string; primary?: boolean }> = [];
  if (dupGroups > 0) {
    chips.push({
      label: `🔁 Check duplicates (${dupGroups})`,
      suggest: 'Are there any duplicate bookmarks?',
      primary: true,
    });
  }
  chips.push({ label: 'How many bookmarks?', suggest: 'how many bookmarks do I have?' });
  chips.push({ label: 'List folders', suggest: 'list my folders' });
  // Keep one CRUD discovery chip, rotate by bucket to show scope awareness.
  if (snap.folders.length > 0) {
    chips.push({ label: 'Create folder Ideas', suggest: 'create folder Ideas' });
  }
  chips.forEach((c) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip' + (c.primary ? ' chip-primary' : '');
    b.textContent = c.label;
    b.setAttribute('data-suggest', c.suggest);
    b.addEventListener('click', () => submitChatMessage(c.suggest));
    wrap.appendChild(b);
  });
  // Hide suggestions once history grows so log stays clean, but keep duplicate CTA in empty state.
  wrap.style.display = hasHistory && chatHistory.length > 4 ? 'none' : '';
  // Re-attach click handlers after innerHTML reset.
}

// Hide the preview card and clear its state; returns focus to input for flow.
function hideChatPending(): void {
  const card = $('chatPendingCard') as HTMLElement | null;
  if (card) card.hidden = true;
  card?.classList.remove('has-danger');
  const list = $('chatPendingList') as HTMLElement | null;
  if (list) list.innerHTML = '';
  const summary = $('chatPendingSummary') as HTMLElement | null;
  if (summary) summary.textContent = '';
  const warn = $('chatPendingWarning') as HTMLElement | null;
  if (warn) {
    warn.hidden = true;
    warn.textContent = '';
  }
  const bucketEl = $('chatPendingBucket') as HTMLElement | null;
  if (bucketEl) bucketEl.textContent = '';
  const countEl = $('chatPendingCount') as HTMLElement | null;
  if (countEl) countEl.textContent = '';
  pendingChatPlan = null;
  syncChatPendingBadge();
  const input = $('chatInput') as HTMLTextAreaElement | null;
  if (input && !chatBusy) input.focus();
}

// Show preview inline in flow with bucket, danger warning, and destructive styling for deletes.
function showChatPending(plan: BookmarkChatPlan): void {
  const card = $('chatPendingCard') as HTMLElement | null;
  const list = $('chatPendingList') as HTMLElement | null;
  const summary = $('chatPendingSummary') as HTMLElement | null;
  const applyBtn = $('chatApplyBtn') as HTMLButtonElement | null;
  const titleEl = $('chatPendingTitle') as HTMLElement | null;
  const bucketEl = $('chatPendingBucket') as HTMLElement | null;
  const warn = $('chatPendingWarning') as HTMLElement | null;
  const countEl = $('chatPendingCount') as HTMLElement | null;
  if (!card || !list) return;
  pendingChatPlan = plan;
  syncChatPendingBadge();
  list.innerHTML = '';
  const hasActions = plan.actions && plan.actions.length > 0;
  const deletes = (plan.actions || []).filter(
    (op) => op.op === 'delete_bookmark' || op.op === 'delete_folder',
  ).length;
  const label =
    bucketFilter === 'account' ? 'Account' : bucketFilter === 'device' ? 'Device' : 'All';
  if (titleEl)
    titleEl.textContent = `Preview — ${hasActions ? plan.actions!.length : 0} action${plan.actions!.length === 1 ? '' : 's'} in ${label}`;
  if (bucketEl) bucketEl.textContent = label;
  if (summary) summary.textContent = plan.answer || 'Review the actions below.';
  if (warn) {
    if (deletes > 0) {
      warn.hidden = false;
      warn.textContent = `⚠️ This will delete ${deletes} item${deletes === 1 ? '' : 's'}. Undo is per-item and may be limited — apply only if sure.`;
      card.classList.add('has-danger');
      if (applyBtn) applyBtn.classList.add('btn-danger');
    } else {
      warn.hidden = true;
      warn.textContent = '';
      card.classList.remove('has-danger');
      if (applyBtn) applyBtn.classList.remove('btn-danger');
    }
  }
  if (countEl) countEl.textContent = hasActions ? `${plan.actions!.length} to preview` : '';
  if (!hasActions) {
    if (applyBtn) applyBtn.disabled = true;
    card.hidden = true;
    return;
  }
  plan.actions.forEach((op) => {
    const li = document.createElement('li');
    li.className =
      'chat-action' + (op.op === 'delete_bookmark' || op.op === 'delete_folder' ? ' danger' : '');
    li.dataset.opId = JSON.stringify(op);
    const tag = document.createElement('span');
    tag.className = 'op-tag';
    const kind =
      op.op === 'create_folder'
        ? 'Create folder'
        : op.op === 'rename_folder'
          ? 'Rename folder'
          : op.op === 'move_folder'
            ? 'Move folder'
            : op.op === 'move_bookmark'
              ? 'Move bookmark'
              : op.op === 'rename_bookmark'
                ? 'Edit bookmark'
                : op.op === 'create_bookmark'
                  ? 'Create bookmark'
                  : op.op === 'delete_bookmark'
                    ? 'Delete'
                    : op.op === 'delete_folder'
                      ? 'Delete folder'
                      : 'Action';
    tag.textContent = kind;
    const txt = document.createElement('span');
    txt.className = 'op-text';
    txt.textContent = describeChatOp(op);
    li.appendChild(tag);
    li.appendChild(txt);
    list.appendChild(li);
  });
  card.hidden = false;
  if (applyBtn) {
    applyBtn.disabled = false;
    applyBtn.focus();
  }
  // Keep pending visible in bottom of chat flow; do not hide suggestions yet.
  scrollChatToBottom(true);
}

// Toggle send-button, offline badge, and hint while a chat request is in flight.
function setChatBusy(busy: boolean): void {
  chatBusy = busy;
  const sendBtn = $('chatSendBtn') as HTMLButtonElement | null;
  const input = $('chatInput') as HTMLTextAreaElement | null;
  const clearBtn = $('chatClearBtn') as HTMLButtonElement | null;
  const offline = $('chatOfflineBadge') as HTMLElement | null;
  if (sendBtn) {
    sendBtn.disabled = busy || !(input && input.value.trim().length > 0);
    sendBtn.textContent = busy ? 'Thinking…' : 'Send';
  }
  if (input) input.disabled = busy;
  if (clearBtn) clearBtn.disabled = busy || chatHistory.length === 0;
  if (offline) offline.hidden = !chatOffline;
  const hint = $('chatHint') as HTMLElement | null;
  if (hint && busy) hint.textContent = 'Thinking…';
  else if (hint && lastTree) {
    const snap = buildChatSnapshot();
    const dup = snap.duplicateInfo ? snap.duplicateInfo.totalGroups : 0;
    hint.textContent = bucketLabel(bucketFilter) + (dup ? ` · ${dup} duplicate groups` : '');
  }
}

// Resolve a possibly client-referenced folder id for direct-apply fallbacks.
function resolveDirectFolderId(
  op: { toFolderId?: string; toFolderRef?: string },
  map: Record<string, string>,
): string | undefined {
  if (op.toFolderId) return op.toFolderId;
  if (op.toFolderRef) return map[op.toFolderRef];
  return undefined;
}

// Apply a chat plan directly via chrome.bookmarks when the background is stale.
async function applyChatPlanDirect(
  plan: BookmarkChatPlan,
): Promise<{ applied: number; errors: string[] }> {
  const created: Record<string, string> = {};
  const errors: string[] = [];
  let applied = 0;
  const ops = (plan.actions || []) as ChatOp[];
  for (const op of ops) {
    try {
      if (op.op === 'create_folder') {
        const parent =
          (op as ChatCreateFolderOp).parentId ||
          resolveDirectFolderId(op as { toFolderRef?: string }, created);
        // chrome.bookmarks.create via directCreateFolderAny already rejects reserved names.
        const id = await directCreateFolderAny(op.name, parent || undefined);
        created[op.clientName || op.name] = id;
        applied++;
      } else if (op.op === 'rename_folder') {
        const target = findNode(lastTree, op.folderId);
        if (target && isProtectedFolderNode(target))
          throw new Error(
            'Cannot rename "' +
              (target.title || op.folderId) +
              '". It is a protected system folder.',
          );
        // chrome.bookmarks.update via directUpdateFolder already rejects reserved names.
        await directUpdateFolder(op.folderId, op.newName);
        applied++;
      } else if (op.op === 'move_folder') {
        const source = findNode(lastTree, op.folderId);
        if (source && isProtectedFolderNode(source))
          throw new Error(
            'Cannot move "' + (source.title || op.folderId) + '". It is a protected system folder.',
          );
        const toId = resolveDirectFolderId(op, created);
        // No destination means a same-parent reorder; an index is then required.
        if (!toId && op.index === undefined) throw new Error('move_folder missing destination');
        await directMove(op.folderId, toId, op.index);
        applied++;
      } else if (op.op === 'move_bookmark') {
        const toId = resolveDirectFolderId(op, created);
        // No destination means a same-parent reorder; an index is then required.
        if (!toId && op.index === undefined) throw new Error('move_bookmark missing destination');
        await directMove(op.bookmarkId, toId, op.index);
        applied++;
      } else if (op.op === 'rename_bookmark') {
        const patch: { title?: string; url?: string } = {};
        if (op.newTitle) patch.title = op.newTitle;
        if (op.newUrl) patch.url = op.newUrl;
        if (!patch.title && !patch.url) throw new Error('rename_bookmark needs newTitle or newUrl');
        await directUpdateBookmark(op.bookmarkId, patch);
        applied++;
      } else if (op.op === 'create_bookmark') {
        const toId = resolveDirectFolderId(op, created);
        const id = await directCreateBookmark(op.title, op.url, toId || '');
        created[op.clientName || op.title] = id;
        applied++;
      } else if (op.op === 'delete_bookmark') {
        await directDeleteBookmark(op.bookmarkId);
        applied++;
      } else if (op.op === 'delete_folder') {
        const target = findNode(lastTree, op.folderId);
        if (target && isProtectedFolderNode(target))
          throw new Error(
            'Cannot delete "' +
              (target.title || op.folderId) +
              '". It is a protected system folder.',
          );
        await directDeleteFolder(op.folderId);
        applied++;
      }
    } catch (e) {
      errors.push((e as Error).message);
    }
  }
  return { applied, errors };
}

// Send the current input to the assistant and render the reply + preview.
// Updates offline badge and contextual chips after each turn.
function submitChatMessage(text: string): void {
  const msgText = text.trim();
  if (!msgText || chatBusy) return;
  $('chatError').textContent = '';
  $('chatApplyError').textContent = '';
  const input = $('chatInput') as HTMLTextAreaElement | null;
  if (input) {
    input.value = '';
    autoGrowChatInput(input);
  }
  updateChatInputState();
  appendChatBubble('user', msgText);
  chatHistory.push({ role: 'user', content: msgText });
  appendTypingIndicator();
  setChatBusy(true);
  // Offline flag is surfaced via chatOfflineBadge and hint; local fallback still answers.
  const doLocalFallback = (): void => {
    const snap = buildChatSnapshot();
    chatOffline = true;
    const plan = planChatFallback({
      history: chatHistory.slice(),
      userMessage: msgText,
      folders: snap.folders,
      bookmarks: snap.bookmarks,
      duplicateInfo: snap.duplicateInfo,
      bucket: bucketFilter,
    });
    removeTypingIndicator();
    setChatBusy(false);
    appendChatBubble('assistant', plan.answer || 'Done.');
    chatHistory.push({ role: 'assistant', content: plan.answer || '' });
    if (plan.actions && plan.actions.length) showChatPending(plan);
    else hideChatPending();
    renderChatSuggestions();
    updateChatInputState();
    const hint = $('chatHint') as HTMLElement | null;
    if (hint) {
      const dup = snap.duplicateInfo ? snap.duplicateInfo.totalGroups : 0;
      hint.textContent = bucketLabel(bucketFilter) + (dup ? ` · ${dup} duplicate groups` : '');
    }
  };
  send({
    type: 'CHAT_PREVIEW',
    history: chatHistory.slice(),
    userMessage: msgText,
    bucket: bucketFilter,
  })
    .then((r: PanelResponse) => {
      removeTypingIndicator();
      setChatBusy(false);
      if (!r.ok || !r.chatPlan) {
        if ((r as PanelResponse).error === 'unknown message') {
          doLocalFallback();
          return;
        }
        $('chatError').textContent = r.error || 'Chat failed.';
        doLocalFallback();
        return;
      }
      const plan = r.chatPlan as BookmarkChatPlan;
      chatOffline = plan.source === 'fallback';
      appendChatBubble('assistant', plan.answer || 'Done.');
      chatHistory.push({ role: 'assistant', content: plan.answer || '' });
      if (plan.actions && plan.actions.length) showChatPending(plan);
      else hideChatPending();
      renderChatSuggestions();
      updateChatInputState();
      const hint = $('chatHint') as HTMLElement | null;
      const snap = buildChatSnapshot();
      if (hint) {
        const dup = snap.duplicateInfo ? snap.duplicateInfo.totalGroups : 0;
        hint.textContent = bucketLabel(bucketFilter) + (dup ? ` · ${dup} duplicate groups` : '');
      }
      // Keep history bounded for future turns.
      if (chatHistory.length > 30) chatHistory = chatHistory.slice(-20);
    })
    .catch(() => {
      removeTypingIndicator();
      setChatBusy(false);
      doLocalFallback();
    });
}

// Apply the previewed chat plan, then refresh Browse.
function applyPendingChatPlan(): void {
  if (!pendingChatPlan) return;
  const plan = pendingChatPlan;
  const err = $('chatApplyError');
  if (err) err.textContent = '';
  const doApply = (
    result: { applied: number; errors?: string[] } | null,
    errorMsg: string | null,
  ): void => {
    if (errorMsg) {
      if (err) err.textContent = errorMsg;
      return;
    }
    const applied = result ? result.applied : 0;
    const errs = result && result.errors ? result.errors : [];
    appendChatBubble(
      'assistant',
      `Applied ${applied} change(s).${errs.length ? ' Errors: ' + errs.join('; ') : ''}`,
    );
    chatHistory.push({ role: 'assistant', content: `Applied ${applied} change(s).` });
    hideChatPending();
    refreshTree();
  };
  send({ type: 'APPLY_CHAT_PLAN', plan: plan })
    .then((r: PanelResponse) => {
      if (!r.ok) {
        if (r.error === 'unknown message') {
          applyChatPlanDirect(plan)
            .then((res) => doApply({ applied: res.applied, errors: res.errors }, null))
            .catch((e: Error) => doApply(null, e.message));
          return;
        }
        doApply(null, r.error || 'apply failed');
        return;
      }
      doApply(r.result || { applied: plan.actions.length }, null);
    })
    .catch(() => {
      applyChatPlanDirect(plan)
        .then((res) => doApply({ applied: res.applied, errors: res.errors }, null))
        .catch((e: Error) => doApply(null, e.message));
    });
}

/* ---------- Analyze & Cleanup — audit, findings, cleanup plan ---------- */

// Format a timestamp for stats (e.g. "Nov 2024").
function formatDate(ts: number | null): string {
  if (!ts) return '—';
  try {
    return new Date(ts).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
  } catch {
    return '—';
  }
}

// Set audit busy state on the run button + hint.
function setAuditBusy(busy: boolean): void {
  auditBusy = busy;
  const runBtn = $('runAuditBtn') as HTMLButtonElement | null;
  if (runBtn) {
    runBtn.disabled = busy;
    runBtn.textContent = busy ? 'Scanning…' : '🔍 Run analysis';
  }
  const hint = $('auditHint') as HTMLElement | null;
  if (hint)
    hint.textContent = busy ? 'Scanning…' : lastAudit ? lastAudit.summary.split('.')[0] : '';
  const status = $('auditStatus') as HTMLElement | null;
  if (status && busy) status.textContent = 'Scanning bookmark tree…';
}

// Toggle collapse for a single finding kind.
function toggleFindingCollapsed(kind: string): void {
  if (auditCollapsed.has(kind)) auditCollapsed.delete(kind);
  else auditCollapsed.add(kind);
  // Re-render only the affected card's collapsed class; cheapest is re-render findings.
  if (lastAudit) renderFindings(lastAudit);
}

// Resolve bucket badge for a folder id via top-level occurrence order (first Account, second Device).
// Used to disambiguate identical paths like "Bookmarks bar / Work" across buckets when bucket is All.
function getBucketForFolderId(id: string): string {
  if (!id || !lastTree || !lastTree.length) return '';
  const root = lastTree[0];
  const topRaw =
    root && root.children && root.id === '0'
      ? root.children
      : root && root.children
        ? root.children
        : lastTree;
  const titleCount: Record<string, number> = {};
  let bucket = '';
  (topRaw || []).forEach((n: ChromeBookmarkNode) => {
    if (isEmptyMobileFolder(n)) return;
    const key = (n.title || '').toLowerCase();
    const occ = titleCount[key] || 0;
    titleCount[key] = occ + 1;
    const label = occ === 0 ? 'Account' : 'Device';
    let foundHere = false;
    const walk = (x: ChromeBookmarkNode): void => {
      if (x.id === id) foundHere = true;
      (x.children || []).forEach(walk);
    };
    walk(n);
    if (foundHere) bucket = label;
  });
  // Only badge when both buckets actually exist to avoid noise in single-bucket trees.
  const hasTwo =
    (topRaw || []).filter((n) => !isEmptyMobileFolder(n)).length >= 2 &&
    (() => {
      const seen = new Set<string>();
      const counts: Record<string, number> = {};
      (topRaw || []).forEach((n) => {
        if (isEmptyMobileFolder(n)) return;
        const k = (n.title || '').toLowerCase();
        const c = counts[k] || 0;
        counts[k] = c + 1;
        if (c === 1) seen.add(k);
      });
      return seen.size > 0;
    })();
  return hasTwo ? bucket : '';
}

// Derive nesting depth from full path breadcrumb (segments minus one, top folder is depth 0).
// Matches analyzeTree depth so review rows can show depth without a new field.
function getEmptyFolderDepth(path: string): number {
  if (!path) return 0;
  const parts = path
    .split('/')
    .map((p) => p.trim())
    .filter(Boolean);
  return Math.max(0, parts.length - 1);
}

// Parent path without the last segment; empty for top-level folders.
function getEmptyFolderParentPath(path: string): string {
  if (!path) return '';
  const idx = path.lastIndexOf('/');
  if (idx === -1) return '';
  return path.slice(0, idx).trim();
}

// Find ancestor folder ids for a target folder by walking the live tree.
// Ancestors are expanded on Locate so the empty folder becomes visible in Browse.
function findAncestorIds(targetId: string): string[] {
  let result: string[] = [];
  const walk = (n: ChromeBookmarkNode, trail: string[]): boolean => {
    if (n.id === targetId) {
      result = trail;
      return true;
    }
    const nextTrail = isFolderNode(n) && n.id !== '0' ? [...trail, n.id] : trail;
    return (n.children || []).some((c) => walk(c, nextTrail));
  };
  (lastTree || []).forEach((n) => {
    if (!result.length) walk(n, []);
  });
  return result;
}

// Scroll Browse to a node (folder or bookmark) and flash-highlight it after expanding ancestors.
// Keeps Audit and Browse in sync so users can visually verify emptiness or broken links before deleting.
function locateFolderInBrowse(id: string, openAudit = true): void {
  // Clear Browse filter which would prune the target from the DOM.
  if (treeFilter) {
    treeFilter = '';
    const searchInput = $('treeSearch') as HTMLInputElement | null;
    if (searchInput) searchInput.value = '';
    updateSearchCount();
  }
  // Ensure the target bucket is visible — switch Browse filter to All if it hides the target.
  const targetBucket = getBucketForFolderId(id);
  if (
    (targetBucket === 'Account' && bucketFilter === 'device') ||
    (targetBucket === 'Device' && bucketFilter === 'account')
  ) {
    bucketFilter = 'all';
    const segBtns = Array.from(
      document.querySelectorAll<HTMLButtonElement>('#browseSection .seg-btn'),
    );
    segBtns.forEach((b) => {
      const active = b.dataset.filter === 'all';
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-selected', String(active));
    });
    const hint = $('bucketHint') as HTMLElement | null;
    if (hint) hint.textContent = 'All — show both buckets';
  }
  const ancestors = findAncestorIds(id);
  ancestors.forEach((aid) => expandedFolders.add(aid));
  // Open detail sections so the tree is visible then re-render.
  const browse = document.querySelector('#browseSection') as HTMLDetailsElement | null;
  if (browse) browse.open = true;
  if (openAudit) {
    const auditD = document.querySelector('#auditSection') as HTMLDetailsElement | null;
    if (auditD) auditD.open = true;
  }
  renderBookmarkTree();
  const highlight = (el: HTMLElement | null, retryCount: number): void => {
    if (el) {
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.classList.add('is-locate-highlight');
      setTimeout(() => el.classList.remove('is-locate-highlight'), 1800);
      el.focus({ preventScroll: true });
      return;
    }
    if (retryCount >= 2) {
      showToast('Not found in Browse — try clearing filter or switching bucket');
      return;
    }
    // Expand all and retry — handles deeply nested or stale ids that need full expansion.
    if (retryCount === 0) expandAllFolders();
    setTimeout(() => {
      const retry = document.querySelector(
        `[data-tree-id="${CSS.escape(id)}"]`,
      ) as HTMLElement | null;
      highlight(retry, retryCount + 1);
    }, 150);
  };
  requestAnimationFrame(() => {
    const el = document.querySelector(`[data-tree-id="${CSS.escape(id)}"]`) as HTMLElement | null;
    highlight(el, 0);
  });
}

// Prune exclusions that no longer match the current finding (new audit or bucket switch).
function pruneEmptyExcluded(f: AuditFinding): void {
  const valid = new Set((f.items || []).map((it) => it.id));
  Array.from(emptyFolderExcluded).forEach((id) => {
    if (!valid.has(id)) emptyFolderExcluded.delete(id);
  });
}

// Prune generic per-item exclusions for non-empty findings when audit changes.
function pruneGenericExcluded(f: AuditFinding): void {
  if (f.kind === 'empty_folders') return;
  const valid = new Set((f.items || []).map((it) => it.id));
  // Duplicates keep every copy incl. keeper, so prune against groups too.
  (f.duplicateGroups || []).forEach((g) => g.copies.forEach((c) => valid.add(c.id)));
  const set = excludedFor(f.kind);
  Array.from(set).forEach((id) => {
    if (!valid.has(id)) set.delete(id);
  });
}

// Stable key for one duplicate group so keeper choice survives re-renders.
function dupGroupKey(g: DuplicateAuditGroup): string {
  return (g.bucket || '') + ' ' + g.normalizedUrl;
}

// One confirm-list row: title + muted path/date subline for scanning.
function appendDupConfirmRow(list: HTMLElement, c: DuplicateAuditCopy, isDelete: boolean): void {
  const li = document.createElement('li');
  li.className = 'dup-confirm-row' + (isDelete ? ' is-delete' : '');
  const title = document.createElement('span');
  title.className = 'dup-confirm-title';
  title.textContent = c.title || '(untitled)';
  title.title = c.title || c.id;
  li.appendChild(title);
  const sub = document.createElement('span');
  sub.className = 'dup-confirm-sub muted';
  sub.textContent =
    (c.path || '(root)') + (formatFullDate(c.dateAdded) ? ' · ' + formatFullDate(c.dateAdded) : '');
  sub.title = (c.path || '') + (c.url ? ' · ' + c.url : '');
  li.appendChild(sub);
  list.appendChild(li);
}

// Keeper id for a group, defaulting to newest (audit order) on first view.
function keeperForGroup(g: DuplicateAuditGroup): string {
  const key = dupGroupKey(g);
  const saved = dupKeeperByGroup.get(key);
  if (saved && g.copies.some((c) => c.id === saved)) return saved;
  dupKeeperByGroup.set(key, g.keeperId);
  return g.keeperId;
}

// Resolve broken tier from item metadata or legacy reason string for grouping.
function brokenTierForItem(it: AuditItem): BrokenTier {
  if (it.tier === 'unsafe' || it.tier === 'device-only' || it.tier === 'broken') return it.tier;
  const r = String(it.reasonCode || it.extra || '').toLowerCase();
  if (r.includes('javascript:') || r.includes('data:')) return 'unsafe';
  if (r.includes('chrome internal') || r.includes('file://') || r.includes('localhost'))
    return 'device-only';
  return 'broken';
}

// Group broken items by tier in fixed order so headers and counts stay stable.
function groupBrokenItems(items: AuditItem[]): Map<BrokenTier, AuditItem[]> {
  const map = new Map<BrokenTier, AuditItem[]>();
  BROKEN_TIER_ORDER.forEach((t) => map.set(t, []));
  (items || []).forEach((it) => {
    const t = brokenTierForItem(it);
    (map.get(t) as AuditItem[]).push(it);
  });
  return map;
}

// Locate a bookmark in the Browse tree — mirrors locateFolderInBrowse for bookmarks.
function locateBrokenBookmark(id: string): void {
  locateFolderInBrowse(id);
}

// One-shot highlight id waiting for the tree to load before revealing.
let pendingHighlightId: string | null = null;
// Id whose row must stay scrolled into view while post-capture refreshes settle.
let highlightScrollId: string | null = null;
// Timer clearing highlightScrollId once the refresh burst has passed.
let highlightScrollTimer: number | null = null;
// Retries applyTree spends waiting for a fresh tree that holds the bookmark.
let highlightRefreshAttempts = 0;
// Bound the stale-snapshot retry loop (~1.5s) so a deleted id cannot spin forever.
const HIGHLIGHT_MAX_REFRESH = 5;
const HIGHLIGHT_RETRY_MS = 300;

// Reveal a "View more" highlight: close chat, expand ancestors, flash the row, clear the one-shot id.
// Uses locateFolderInBrowse without opening Analyze so the jump lands in Browse only.
function revealHighlight(id: string): void {
  if (!id) return;
  // Chat overlay covers the tree; hide it so the highlighted row is visible.
  try {
    toggleChatOverlay(false);
  } catch {
    /* overlay may not be initialized yet */
  }
  pendingHighlightId = null;
  // Pin the row so burst renders below re-assert the scroll instead of restoring
  // the old position mid-animation and hiding the bookmark.
  highlightScrollId = id;
  if (highlightScrollTimer != null) window.clearTimeout(highlightScrollTimer);
  highlightScrollTimer = window.setTimeout(() => {
    highlightScrollId = null;
  }, 3000);
  locateFolderInBrowse(id, false);
  // chrome.storage.local clears the one-shot id so the next panel open does not re-highlight.
  try {
    chrome.storage.local.set({ [K.highlight]: null });
  } catch {
    /* storage unavailable; live message path still reveals */
  }
}

// Queue a highlight until the tree is available, then refresh to rebuild it fresh.
function queueHighlight(id: string): void {
  if (!id) return;
  pendingHighlightId = id;
  if (!hasInitializedTree || !findNode(lastTree, id)) {
    // chrome.bookmarks tree must be fresh so the new bookmark exists when we locate it.
    refreshTree();
  } else {
    revealHighlight(id);
  }
}

// Read a stored one-shot highlight id on panel load and reveal it.
function checkStoredHighlight(): void {
  try {
    // chrome.storage.local holds the highlight id written by background OPEN_PANEL_HIGHLIGHT.
    chrome.storage.local.get([K.highlight], (res: { [key: string]: unknown }) => {
      const id = res ? (res[K.highlight] as string | null | undefined) : null;
      if (typeof id === 'string' && id.length > 0) queueHighlight(id);
    });
  } catch {
    /* storage unavailable; runtime HIGHLIGHT_BOOKMARK still covers a live panel */
  }
}

// Full date for stale rows (e.g., "Jan 3, 2024") so users can verify age.
function formatFullDate(ts: number | undefined | null): string {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  } catch {
    return '';
  }
}

// Human label for a per-section bulk button; delete vs clean.
function bulkActionLabelFor(f: AuditFinding, n: number): string {
  const verb =
    f.kind === 'tracking'
      ? 'Clean URLs'
      : f.kind === 'untitled'
        ? 'Apply suggested titles'
        : f.kind === 'duplicate_folders'
          ? f.count > 1
            ? 'Merge duplicates'
            : 'Merge folder'
          : f.kind === 'duplicates'
            ? 'Delete duplicates'
            : f.kind === 'empty_folders'
              ? 'Delete selected folders'
              : f.kind === 'broken'
                ? 'Delete broken'
                : f.kind === 'stale'
                  ? 'Delete stale'
                  : 'Apply cleanup';
  return verb + ' (' + n + ')';
}

// Apply one finding's plan directly without the global preview card.
// Shows toast, refreshes tree + audit. Caller supplies the already-filtered plan.
function applyFindingDirect(
  finding: AuditFinding,
  plan: BookmarkChatPlan,
  trigger?: HTMLButtonElement | null,
): void {
  if (!plan.actions || plan.actions.length === 0) return;
  const prevText = trigger ? trigger.textContent : null;
  if (trigger) {
    trigger.disabled = true;
    trigger.textContent = 'Working…';
  }
  const errEl = $('auditError') as HTMLElement | null;
  if (errEl) errEl.textContent = '';
  const done = (
    result: { applied: number; errors?: string[] } | null,
    errorMsg: string | null,
  ): void => {
    if (trigger && prevText != null) {
      trigger.disabled = false;
      // restore label via re-render; reset text after tick
      setTimeout(() => {
        if (trigger.isConnected) trigger.textContent = prevText;
      }, 10);
    }
    if (errorMsg) {
      if (errEl) errEl.textContent = errorMsg;
      return;
    }
    const applied = result ? result.applied : 0;
    const errs = result && result.errors ? result.errors : [];
    showToast(
      finding.title +
        ' — applied ' +
        applied +
        ' change(s).' +
        (errs.length ? ' Errors: ' + errs.join('; ') : ''),
      () => {
        refreshTree();
        handleRunAudit();
      },
    );
    // After per-section delete, clear exclusions for deleted ids so re-render stays accurate.
    if (finding.kind === 'empty_folders') {
      // already handled via exclusions; clear them for deleted ids
      (plan.actions as ChatOp[]).forEach((op) => {
        if (op.op === 'delete_folder') emptyFolderExcluded.delete(op.folderId);
      });
    } else {
      const set = excludedFor(finding.kind);
      (plan.actions as ChatOp[]).forEach((op) => {
        if (op.op === 'delete_bookmark') set.delete(op.bookmarkId);
        if (op.op === 'rename_bookmark') set.delete(op.bookmarkId);
        if (op.op === 'move_bookmark') set.delete(op.bookmarkId);
      });
    }
    refreshTree();
    setTimeout(() => handleRunAudit(), 300);
  };
  send({ type: 'APPLY_CHAT_PLAN', plan })
    .then((r: PanelResponse) => {
      if (!r.ok) {
        if (r.error === 'unknown message') {
          applyChatPlanDirect(plan)
            .then((res) => done({ applied: res.applied, errors: res.errors }, null))
            .catch((e: Error) => done(null, e.message));
          return;
        }
        done(null, r.error || 'apply failed');
        return;
      }
      done(r.result || { applied: plan.actions.length }, null);
    })
    .catch(() => {
      applyChatPlanDirect(plan)
        .then((res) => done({ applied: res.applied, errors: res.errors }, null))
        .catch((e: Error) => done(null, e.message));
    });
}

// Open the duplicate confirm dialog; shows keepers vs deletions.
function openDupConfirm(
  finding: AuditFinding,
  keepers: DuplicateAuditCopy[],
  deletes: DuplicateAuditCopy[],
  plan: BookmarkChatPlan,
): void {
  pendingDupPlan = { finding, plan };
  const dlg = $('duplicateConfirmDialog') as HTMLDialogElement | null;
  const summary = $('dupConfirmSummary') as HTMLElement | null;
  if (!dlg || !summary) return;
  summary.textContent =
    'Keeping ' +
    keepers.length +
    ' per URL. Deleting ' +
    deletes.length +
    '. Nothing is removed until you confirm.';
  const keepCount = $('dupConfirmKeepCount') as HTMLElement | null;
  const delCount = $('dupConfirmDeleteCount') as HTMLElement | null;
  if (keepCount) keepCount.textContent = String(keepers.length);
  if (delCount) delCount.textContent = String(deletes.length);
  const keepList = $('dupConfirmKeepList') as HTMLElement | null;
  const delList = $('dupConfirmDeleteList') as HTMLElement | null;
  if (keepList) {
    keepList.innerHTML = '';
    keepers.forEach((c) => appendDupConfirmRow(keepList, c, false));
  }
  if (delList) {
    delList.innerHTML = '';
    deletes.forEach((c) => appendDupConfirmRow(delList, c, true));
  }
  const err = $('dupConfirmError') as HTMLElement | null;
  if (err) err.textContent = '';
  const apply = $('dupConfirmApply') as HTMLButtonElement | null;
  if (apply)
    apply.textContent =
      'Delete ' + deletes.length + ' duplicate' + (deletes.length === 1 ? '' : 's');
  try {
    dlg.showModal();
  } catch {
    dlg.setAttribute('open', '');
  }
}

// Close the duplicate confirm without applying.
function closeDupConfirm(): void {
  const dlg = $('duplicateConfirmDialog') as HTMLDialogElement | null;
  if (dlg && dlg.open) dlg.close();
  pendingDupPlan = null;
}

// Apply the confirmed duplicate deletions via the shared direct-apply path.
function confirmDupApply(): void {
  const pending = pendingDupPlan;
  const dlg = $('duplicateConfirmDialog') as HTMLDialogElement | null;
  if (!pending) return;
  if (dlg && dlg.open) dlg.close();
  const { finding, plan } = pending;
  pendingDupPlan = null;
  applyFindingDirect(finding, plan, null);
}

// Append grouped duplicate review: pick one keeper per URL by radio, then Review.
function appendDuplicateControls(body: HTMLElement, finding: AuditFinding): void {
  // Fall back to flat checklist when audit predates grouped payload.
  if (!finding.duplicateGroups || !finding.duplicateGroups.length) {
    appendGenericFindingControls(body, finding);
    return;
  }
  pruneGenericExcluded(finding);
  // Extra-kept copies beyond each group's keeper (rare escape hatch).
  const excluded = excludedFor('duplicates');
  const groups = finding.duplicateGroups;
  const hint = document.createElement('div');
  hint.className = 'muted empty-hint';
  hint.textContent =
    'Pick which copy to keep per URL (newest is kept by default). Other copies will be deleted.';
  body.appendChild(hint);
  const controls = document.createElement('div');
  controls.className = 'empty-controls';
  const countEl = document.createElement('span');
  countEl.className = 'muted empty-count';
  countEl.setAttribute('aria-live', 'polite');
  const resetBtn = document.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'toolbar-btn';
  resetBtn.textContent = 'Reset keepers';
  resetBtn.title = 'Keep the newest copy per URL and delete all extras';
  const reviewBtn = document.createElement('button');
  reviewBtn.type = 'button';
  reviewBtn.className = 'toolbar-btn btn-danger finding-bulk-btn';
  reviewBtn.title = 'Review keepers and deletions before deleting';
  controls.appendChild(countEl);
  controls.appendChild(resetBtn);
  controls.appendChild(reviewBtn);
  body.appendChild(controls);
  const listWrap = document.createElement('div');
  listWrap.className = 'dup-groups';
  body.appendChild(listWrap);
  // Non-keeper copies not explicitly kept (default: all extras are deleted).
  function selectedDeletes(): DuplicateAuditCopy[] {
    const out: DuplicateAuditCopy[] = [];
    groups.forEach((g) => {
      const keeper = keeperForGroup(g);
      g.copies.forEach((c) => {
        if (c.id !== keeper && !excluded.has(c.id)) out.push(c);
      });
    });
    return out;
  }
  // Keeper per group plus any extra copies the user chose to keep.
  function selectedKeepers(): DuplicateAuditCopy[] {
    const out: DuplicateAuditCopy[] = [];
    groups.forEach((g) => {
      const keeper = keeperForGroup(g);
      g.copies.forEach((c) => {
        if (c.id === keeper || excluded.has(c.id)) out.push(c);
      });
    });
    return out;
  }
  // Sync the count + Review label with current keeper picks.
  function syncDupBulk(): void {
    const deletes = selectedDeletes();
    const totalGroups = finding.groupCount || groups.length;
    const truncated = totalGroups > groups.length;
    const extrasKept = selectedKeepers().length - groups.length;
    countEl.textContent =
      'Delete ' +
      deletes.length +
      ' · keep ' +
      groups.length +
      (extrasKept > 0 ? ' + ' + extrasKept + ' extra' : '') +
      ' · ' +
      groups.length +
      (truncated ? '/' + totalGroups : '') +
      ' groups';
    reviewBtn.textContent = 'Review (' + deletes.length + ')';
    reviewBtn.disabled = deletes.length === 0;
  }
  // Render one group card with radio keeper + delete tags + meta.
  function renderGroups(): void {
    listWrap.innerHTML = '';
    groups.forEach((g) => {
      const keeper = keeperForGroup(g);
      const card = document.createElement('section');
      card.className = 'dup-group';
      const head = document.createElement('div');
      head.className = 'dup-group-head';
      const urlEl = document.createElement('span');
      urlEl.className = 'dup-group-url';
      urlEl.textContent = g.normalizedUrl;
      urlEl.title = g.normalizedUrl;
      head.appendChild(urlEl);
      const bucketEl = document.createElement('span');
      bucketEl.className = 'empty-bucket';
      bucketEl.textContent = g.bucket === 'device' ? 'Device' : 'Account';
      head.appendChild(bucketEl);
      const meta = document.createElement('div');
      meta.className = 'dup-group-meta muted';
      const newest = g.copies.reduce((m, c) => Math.max(m, c.dateAdded || 0), 0);
      meta.textContent =
        g.copies.length +
        ' copies · ' +
        (g.copies.length - 1) +
        ' to remove · newest ' +
        (formatFullDate(newest) || '?');
      card.appendChild(head);
      card.appendChild(meta);
      const rows = document.createElement('div');
      rows.className = 'dup-copies';
      g.copies.forEach((c) => {
        const isKeeper = c.id === keeper;
        const isKeptExtra = !isKeeper && excluded.has(c.id);
        const row = document.createElement('div');
        row.className =
          'dup-copy' + (isKeeper ? ' is-keeper' : isKeptExtra ? ' is-kept' : ' is-delete');
        // Single radio per row: the winner is kept, the rest are deleted.
        const keepRadio = document.createElement('input');
        keepRadio.type = 'radio';
        keepRadio.name = 'dup-keeper-' + dupGroupKey(g).replace(/[^\w-]/g, '_');
        keepRadio.checked = isKeeper;
        keepRadio.setAttribute('aria-label', 'Keep "' + (c.title || c.id) + '"');
        keepRadio.title = 'Keep this copy';
        keepRadio.addEventListener('change', () => {
          if (!keepRadio.checked) return;
          dupKeeperByGroup.set(dupGroupKey(g), c.id);
          renderGroups();
        });
        const main = document.createElement('div');
        main.className = 'dup-copy-main';
        const titleRow = document.createElement('div');
        titleRow.className = 'dup-copy-title-row';
        const t = document.createElement('span');
        t.className = 'dup-copy-title';
        t.textContent = c.title || '(untitled)';
        titleRow.appendChild(t);
        if (isKeeper) {
          const tag = document.createElement('span');
          tag.className = 'dup-keep-tag';
          tag.textContent = 'Keep';
          titleRow.appendChild(tag);
          if (c.id === g.keeperId) {
            const newestTag = document.createElement('span');
            newestTag.className = 'dup-newest-tag';
            newestTag.textContent = 'newest';
            titleRow.appendChild(newestTag);
          }
        } else if (isKeptExtra) {
          const tag = document.createElement('span');
          tag.className = 'dup-keep-tag dup-kept-tag';
          tag.textContent = 'Kept';
          titleRow.appendChild(tag);
        } else {
          const tag = document.createElement('span');
          tag.className = 'dup-delete-tag';
          tag.textContent = 'Will delete';
          titleRow.appendChild(tag);
        }
        main.appendChild(titleRow);
        const sub = document.createElement('div');
        sub.className = 'dup-copy-sub muted';
        sub.textContent =
          (c.path || '(root)') +
          (formatFullDate(c.dateAdded) ? ' · ' + formatFullDate(c.dateAdded) : '');
        sub.title = (c.path || '') + (c.url ? ' · ' + c.url : '');
        main.appendChild(sub);
        const actions = document.createElement('div');
        actions.className = 'dup-copy-actions';
        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'toolbar-btn dup-open';
        openBtn.textContent = 'Open';
        openBtn.title = 'Open bookmark URL';
        openBtn.disabled = !c.url;
        openBtn.addEventListener('click', () => {
          if (c.url) window.open(c.url, '_blank', 'noopener');
        });
        const locateBtn = document.createElement('button');
        locateBtn.type = 'button';
        locateBtn.className = 'toolbar-btn dup-locate';
        locateBtn.textContent = 'Locate';
        locateBtn.title = 'Show this bookmark in Browse';
        locateBtn.addEventListener('click', () => locateFolderInBrowse(c.id));
        actions.appendChild(openBtn);
        actions.appendChild(locateBtn);
        row.appendChild(keepRadio);
        row.appendChild(main);
        row.appendChild(actions);
        rows.appendChild(row);
      });
      card.appendChild(rows);
      // Escape hatch: keep every copy in this group instead of deleting extras.
      const footer = document.createElement('div');
      footer.className = 'dup-group-foot';
      const nonKeepers = g.copies.filter((c) => c.id !== keeper);
      const allKept = nonKeepers.length > 0 && nonKeepers.every((c) => excluded.has(c.id));
      const keepAllBtn = document.createElement('button');
      keepAllBtn.type = 'button';
      keepAllBtn.className = 'toolbar-btn dup-keep-all';
      keepAllBtn.textContent = allKept ? 'Delete extras again' : 'Keep all in group';
      keepAllBtn.title = allKept
        ? 'Mark non-keeper copies in this group for deletion'
        : 'Keep every copy in this group';
      keepAllBtn.addEventListener('click', () => {
        g.copies.forEach((c) => {
          if (c.id === keeper) return;
          if (allKept) excluded.delete(c.id);
          else excluded.add(c.id);
        });
        renderGroups();
      });
      footer.appendChild(keepAllBtn);
      card.appendChild(footer);
      listWrap.appendChild(card);
    });
    syncDupBulk();
  }
  resetBtn.addEventListener('click', () => {
    // Back to defaults: newest keeper per group, all extras deleted.
    groups.forEach((g) => dupKeeperByGroup.delete(dupGroupKey(g)));
    excluded.clear();
    renderGroups();
  });
  reviewBtn.addEventListener('click', () => {
    const deletes = selectedDeletes();
    if (!deletes.length) return;
    // Clear stale errors before showing the confirm step.
    const err = $('dupConfirmError') as HTMLElement | null;
    if (err) err.textContent = '';
    openDupConfirm(finding, selectedKeepers(), deletes, {
      answer: 'Delete duplicates: ' + deletes.length + ' op(s) from ' + finding.title + '.',
      actions: deletes.map((c) => ({ op: 'delete_bookmark' as const, bookmarkId: c.id })),
      note: 'Local — per-section delete after review',
      source: 'fallback',
    });
  });
  renderGroups();
}

// Append per-section bulk controls for a generic deletable/cleanable finding.
// Supports per-item checkboxes when 1:1 (duplicates/broken/tracking), bulk merge without per-item for duplicate folders.
function appendGenericFindingControls(body: HTMLElement, finding: AuditFinding): void {
  const kind = finding.kind;
  pruneGenericExcluded(finding);
  const safeOps = finding.sampleOps || [];
  if (!safeOps.length) {
    // No safe ops — keep the old summary list for context (caller already handled manual case).
    if (finding.items && finding.items.length) {
      const ul = document.createElement('ul');
      ul.className = 'finding-items';
      finding.items.slice(0, 20).forEach((it) => {
        const li = document.createElement('li');
        const label = it.title || it.path || it.url || it.id;
        li.textContent = label + (it.extra ? ' — ' + it.extra : '');
        if (it.url || it.path) li.title = (it.path ? it.path + ' · ' : '') + (it.url || '');
        ul.appendChild(li);
      });
      body.appendChild(ul);
      if ((finding.items || []).length > 20) {
        const more = document.createElement('div');
        more.className = 'finding-more';
        more.textContent = '+ ' + (finding.count - Math.min(20, finding.items.length)) + ' more';
        body.appendChild(more);
      }
    } else {
      const none = document.createElement('div');
      none.className = 'finding-none';
      none.textContent = 'Manual fix suggested — no safe batch delete.';
      body.appendChild(none);
    }
    return;
  }
  // Duplicate folders need merge (moves + deletes) — no per-item checkboxes, one bulk merge button.
  if (kind === 'duplicate_folders') {
    const hint = document.createElement('div');
    hint.className = 'muted empty-hint';
    hint.textContent =
      'Merging moves bookmarks to the canonical folder, then deletes the duplicate.';
    body.appendChild(hint);
    const row = document.createElement('div');
    row.className = 'finding-bulk-row';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toolbar-btn btn-danger';
    btn.textContent = bulkActionLabelFor(finding, safeOps.length);
    btn.title = 'Merge duplicate folders and delete duplicates now';
    btn.addEventListener('click', () => {
      const plan: BookmarkChatPlan = {
        answer: 'Merge duplicate folders — ' + safeOps.length + ' op(s).',
        actions: safeOps,
        note: 'Local — per-section merge',
        source: 'fallback',
      };
      applyFindingDirect(finding, plan, btn);
    });
    row.appendChild(btn);
    body.appendChild(row);
    // Show list of duplicate folders needing merge
    const ul = document.createElement('ul');
    ul.className = 'finding-items';
    (finding.items || []).slice(0, 20).forEach((it) => {
      const li = document.createElement('li');
      const label = it.title || it.path || it.url || it.id;
      li.textContent = label + (it.extra ? ' — ' + it.extra : '');
      if (it.path) li.title = it.path;
      ul.appendChild(li);
    });
    body.appendChild(ul);
    if ((finding.items || []).length > 20) {
      const more = document.createElement('div');
      more.className = 'finding-more';
      more.textContent = '+ ' + (finding.count - Math.min(20, finding.items.length)) + ' more';
      body.appendChild(more);
    }
    return;
  }
  // Per-item selectable list for 1:1 deletes/cleans (duplicates, broken, tracking).
  const excluded = excludedFor(kind);
  const hint = document.createElement('div');
  hint.className = 'muted empty-hint';
  hint.textContent =
    kind === 'tracking'
      ? 'Untick to leave a bookmark unchanged. Bulk cleans tracking params.'
      : 'Untick to keep an item. Bulk deletes checked items immediately.';
  body.appendChild(hint);
  const controls = document.createElement('div');
  controls.className = 'empty-controls';
  const countEl = document.createElement('span');
  countEl.className = 'muted empty-count';
  countEl.setAttribute('aria-live', 'polite');
  const selectAll = document.createElement('button');
  selectAll.type = 'button';
  selectAll.className = 'toolbar-btn';
  selectAll.textContent = 'Select all';
  selectAll.title = 'Select all items in this section';
  const clearAll = document.createElement('button');
  clearAll.type = 'button';
  clearAll.className = 'toolbar-btn';
  clearAll.textContent = 'Clear';
  clearAll.title = 'Exclude all items from this section';
  const deleteBtn = document.createElement('button');
  deleteBtn.type = 'button';
  deleteBtn.className = 'toolbar-btn btn-danger finding-bulk-btn';
  controls.appendChild(countEl);
  controls.appendChild(selectAll);
  controls.appendChild(clearAll);
  controls.appendChild(deleteBtn);
  body.appendChild(controls);
  const listWrap = document.createElement('div');
  listWrap.className = 'finding-items-checklist';
  body.appendChild(listWrap);
  function syncBulk(): void {
    const avail = (finding.items || []).filter((x) => !excluded.has(x.id));
    const eff = avail.length;
    countEl.textContent = eff + ' of ' + finding.count + ' selected';
    deleteBtn.textContent = bulkActionLabelFor(
      finding,
      (finding.sampleOps || []).filter((op) => {
        if (op.op === 'delete_bookmark' || op.op === 'rename_bookmark')
          return !excluded.has((op as { bookmarkId: string }).bookmarkId);
        if (op.op === 'delete_folder') return !excluded.has((op as { folderId: string }).folderId);
        return true;
      }).length,
    );
    deleteBtn.disabled = eff === 0;
  }
  function renderList(): void {
    listWrap.innerHTML = '';
    const all = finding.items || [];
    if (!all.length) {
      const none = document.createElement('div');
      none.className = 'muted empty-none';
      none.textContent = 'No items.';
      listWrap.appendChild(none);
      syncBulk();
      return;
    }
    all.slice(0, 60).forEach((it) => {
      const isEx = excluded.has(it.id);
      const row = document.createElement('label');
      row.className = 'finding-item-row' + (isEx ? ' is-excluded' : '');
      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.checked = !isEx;
      chk.setAttribute('aria-label', 'Include ' + (it.title || it.id) + ' in cleanup');
      chk.addEventListener('change', () => {
        if (chk.checked) excluded.delete(it.id);
        else excluded.add(it.id);
        row.classList.toggle('is-excluded', !chk.checked);
        syncBulk();
      });
      const txt = document.createElement('span');
      txt.className = 'finding-item-label';
      const label = it.title || it.path || it.url || it.id;
      txt.textContent = label + (it.extra ? ' — ' + it.extra : '');
      txt.title = ((it.path ? it.path + ' · ' : '') + (it.url || '')).trim() || label;
      row.appendChild(chk);
      row.appendChild(txt);
      listWrap.appendChild(row);
    });
    syncBulk();
  }
  selectAll.addEventListener('click', () => {
    excluded.clear();
    renderList();
  });
  clearAll.addEventListener('click', () => {
    (finding.items || []).forEach((it) => excluded.add(it.id));
    renderList();
  });
  deleteBtn.addEventListener('click', () => {
    const ids = new Set((finding.items || []).filter((x) => !excluded.has(x.id)).map((x) => x.id));
    const ops = (finding.sampleOps || []).filter((op: ChatOp) => {
      if (op.op === 'delete_bookmark' || op.op === 'rename_bookmark')
        return ids.has((op as { bookmarkId: string }).bookmarkId);
      if (op.op === 'delete_folder') return ids.has((op as { folderId: string }).folderId);
      return false;
    });
    if (!ops.length) return;
    const label =
      kind === 'tracking' ? 'Clean' : kind === 'duplicates' ? 'Delete duplicates' : 'Apply cleanup';
    applyFindingDirect(
      finding,
      {
        answer: label + ': ' + ops.length + ' op(s) from ' + finding.title + '.',
        actions: ops,
        note: 'Local — per-section delete',
        source: 'fallback',
      },
      deleteBtn,
    );
  });
  renderList();
}

// Append interactive review controls for the Empty folders finding.
// Title-only list hid location, so each row shows full path/bucket/depth + per-folder checkbox,
// select-all/clear, show-more/less, and Locate/Delete actions.
// Per-folder exclusion lets users keep placeholders while bulk-deleting the rest.
function appendEmptyFolderControls(body: HTMLElement, finding: AuditFinding): void {
  pruneEmptyExcluded(finding);
  // Helper paragraph so users know unticking keeps a folder as a placeholder.
  const hint = document.createElement('div');
  hint.className = 'empty-hint muted';
  hint.textContent =
    'Untick folders you want to keep (e.g. placeholders). Locate opens Browse to verify.';
  body.appendChild(hint);
  // Controls row: bulk buttons + count (no local filter).
  const controls = document.createElement('div');
  controls.className = 'empty-controls';
  const countEl = document.createElement('span');
  countEl.className = 'muted empty-count';
  countEl.setAttribute('aria-live', 'polite');
  const selectAll = document.createElement('button');
  selectAll.type = 'button';
  selectAll.className = 'toolbar-btn';
  selectAll.textContent = 'Select all';
  selectAll.title = 'Select all empty folders for deletion';
  const clearAll = document.createElement('button');
  clearAll.type = 'button';
  clearAll.className = 'toolbar-btn';
  clearAll.textContent = 'Clear';
  clearAll.title = 'Exclude all empty folders from cleanup';
  const toggleList = document.createElement('button');
  toggleList.type = 'button';
  toggleList.className = 'toolbar-btn empty-toggle-list';
  const deleteSelected = document.createElement('button');
  deleteSelected.type = 'button';
  deleteSelected.className = 'toolbar-btn btn-danger empty-delete-selected';
  deleteSelected.title = 'Delete selected empty folders immediately (no preview)';
  controls.appendChild(countEl);
  controls.appendChild(selectAll);
  controls.appendChild(clearAll);
  controls.appendChild(toggleList);
  controls.appendChild(deleteSelected);
  body.appendChild(controls);
  const list = document.createElement('div');
  list.className = 'empty-list';
  // Expanded list scrolls taller; collapsed stays compact.
  list.classList.toggle('is-expanded', emptyFolderExpanded);
  body.appendChild(list);
  // Keep the bulk delete button in sync with per-folder selection.
  function updateEmptyDeleteBtn(): void {
    const eff = (finding.items || []).filter((x) => !emptyFolderExcluded.has(x.id)).length;
    deleteSelected.textContent = 'Delete selected (' + eff + ')';
    deleteSelected.disabled = eff === 0;
    deleteSelected.setAttribute('aria-label', 'Delete ' + eff + ' selected empty folders now');
  }
  // Bulk delete selected empty folders directly.
  deleteSelected.addEventListener('click', () => {
    const eff = (finding.items || []).filter((x) => !emptyFolderExcluded.has(x.id));
    if (!eff.length) return;
    const ids = eff.map((x) => x.id);
    const ops = (finding.sampleOps || []).filter(
      (op) => op.op === 'delete_folder' && ids.includes(op.folderId),
    );
    if (!ops.length) return;
    applyFindingDirect(
      finding,
      {
        answer: 'Local cleanup: ' + ops.length + ' empty folder(s) deleted from this section.',
        actions: ops,
        note: 'Local — per-section delete',
        source: 'fallback',
      },
      deleteSelected,
    );
  });
  // Render rows for current expanded state (path-sorted by analysis).
  function renderList(): void {
    const all = finding.items || [];
    list.innerHTML = '';
    // Update header count: effective selection vs total.
    const effectiveSelected = all.filter((it) => !emptyFolderExcluded.has(it.id)).length;
    countEl.textContent = effectiveSelected + ' of ' + finding.count + ' selected';
    updateEmptyDeleteBtn();
    toggleList.textContent = emptyFolderExpanded ? 'Show less' : 'Show all ' + all.length;
    toggleList.title = emptyFolderExpanded ? 'Collapse list' : 'Expand to show all folders';
    list.classList.toggle('is-expanded', emptyFolderExpanded);
    if (all.length === 0) {
      const none = document.createElement('div');
      none.className = 'muted empty-none';
      none.textContent = 'No empty folders.';
      list.appendChild(none);
      return;
    }
    const limit = emptyFolderExpanded ? all.length : Math.min(EMPTY_PREVIEW_N, all.length);
    const slice = all.slice(0, limit);
    slice.forEach((it) => {
      const isExcluded = emptyFolderExcluded.has(it.id);
      const row = document.createElement('div');
      row.className = 'empty-row' + (isExcluded ? ' is-excluded' : '');
      row.dataset.id = it.id;
      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.className = 'empty-check';
      chk.checked = !isExcluded;
      chk.setAttribute('aria-label', 'Include ' + (it.title || 'folder') + ' in cleanup');
      chk.title = 'Untick to keep this empty folder as a placeholder';
      chk.addEventListener('change', () => {
        if (chk.checked) emptyFolderExcluded.delete(it.id);
        else emptyFolderExcluded.add(it.id);
        row.classList.toggle('is-excluded', !chk.checked);
        // Update count without re-rendering rows (keeps scroll).
        const eff = (finding.items || []).filter((x) => !emptyFolderExcluded.has(x.id)).length;
        countEl.textContent = eff + ' of ' + finding.count + ' selected';
        updateEmptyDeleteBtn();
      });
      const icon = document.createElement('span');
      icon.className = 'empty-icon';
      icon.textContent = '📁';
      icon.setAttribute('aria-hidden', 'true');
      const main = document.createElement('div');
      main.className = 'empty-main';
      const titleRow = document.createElement('div');
      titleRow.className = 'empty-title-row';
      const title = document.createElement('span');
      title.className = 'empty-title';
      title.textContent = it.title || '(untitled folder)';
      title.title = it.title || '';
      titleRow.appendChild(title);
      const depth = getEmptyFolderDepth(it.path || '');
      if (depth > 0 || it.extra) {
        const depthBadge = document.createElement('span');
        depthBadge.className = 'empty-depth muted';
        depthBadge.textContent = it.extra || 'depth ' + depth;
        titleRow.appendChild(depthBadge);
      }
      const bucket = getBucketForFolderId(it.id);
      if (bucket) {
        const b = document.createElement('span');
        b.className = 'empty-bucket';
        b.textContent = bucket;
        b.title =
          bucket === 'Account' ? 'In my Google account (synced)' : 'Only on this device (local)';
        titleRow.appendChild(b);
      }
      main.appendChild(titleRow);
      const path = document.createElement('div');
      path.className = 'empty-path muted';
      path.textContent = it.path || it.title || it.id;
      path.title = it.path || '';
      main.appendChild(path);
      const parentPath = getEmptyFolderParentPath(it.path || '');
      if (parentPath) {
        const parent = document.createElement('div');
        parent.className = 'empty-parent muted';
        parent.textContent = '↳ ' + parentPath;
        parent.title = parentPath;
        main.appendChild(parent);
      }
      const acts = document.createElement('span');
      acts.className = 'empty-actions';
      const locate = document.createElement('button');
      locate.type = 'button';
      locate.className = 'mini-btn';
      locate.textContent = 'Locate';
      locate.title = 'Show this folder in Browse bookmarks';
      locate.setAttribute('aria-label', 'Locate ' + (it.title || 'folder') + ' in Browse');
      locate.addEventListener('click', (e) => {
        e.stopPropagation();
        locateFolderInBrowse(it.id);
      });
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'mini-btn danger';
      del.textContent = 'Delete';
      del.title = 'Delete this empty folder now (Undo via toast)';
      del.setAttribute('aria-label', 'Delete folder ' + (it.title || ''));
      del.addEventListener('click', (e) => {
        e.stopPropagation();
        const node = findNode(lastTree, it.id);
        if (node) {
          openDeleteDialog(node, true);
        } else {
          // Stale audit id — fallback to direct delete then refresh.
          deleteFolder(it.id)
            .then(() => {
              refreshTree();
              if (hasAuditedOnce) handleRunAudit();
            })
            .catch((err: Error) => {
              const el = $('auditError') as HTMLElement | null;
              if (el) el.textContent = err.message;
            });
        }
      });
      acts.appendChild(locate);
      acts.appendChild(del);
      row.appendChild(chk);
      row.appendChild(icon);
      row.appendChild(main);
      row.appendChild(acts);
      row.addEventListener('click', (ev) => {
        // Clicking row (not controls) toggles checkbox for quick scanning.
        if ((ev.target as HTMLElement).closest('button, input, a')) return;
        chk.checked = !chk.checked;
        chk.dispatchEvent(new Event('change'));
      });
      list.appendChild(row);
    });
    if (!emptyFolderExpanded && all.length > EMPTY_PREVIEW_N) {
      const more = document.createElement('div');
      more.className = 'empty-more muted';
      more.textContent = '+ ' + (all.length - limit) + ' more hidden — use “Show all” above';
      list.appendChild(more);
    }
  }
  selectAll.addEventListener('click', () => {
    emptyFolderExcluded.clear();
    renderList();
  });
  clearAll.addEventListener('click', () => {
    (finding.items || []).forEach((it) => emptyFolderExcluded.add(it.id));
    renderList();
  });
  toggleList.addEventListener('click', () => {
    emptyFolderExpanded = !emptyFolderExpanded;
    renderList();
  });
  renderList();
}

// Append grouped review controls for Risky / non-portable links (broken tier).
// Shows all tiers from the Analyze bucket chosen before analysis — no secondary bucket/risk filter.
// Grouped Unsafe/Device-only/Broken with per-tier bulk actions and rich rows.
function appendBrokenControls(body: HTMLElement, finding: AuditFinding): void {
  pruneGenericExcluded(finding);
  const kind = finding.kind;
  const excluded = excludedFor(kind);
  // Helper paragraph — explains tiered triage and that unsafe is excluded by default.
  // Bucket is already fixed by the Analyze header, so no All/Device-only chips here.
  const hint = document.createElement('div');
  hint.className = 'empty-hint muted broken-hint';
  hint.textContent =
    "Grouped by risk. Untick to keep a link. Unsafe (javascript:/data:) starts unticked — tick only if you're sure. Device-only is safe to keep.";
  body.appendChild(hint);
  // Global controls row — select/clear across the whole bucket-scoped list.
  const controls = document.createElement('div');
  controls.className = 'empty-controls broken-controls';
  const countEl = document.createElement('span');
  countEl.className = 'muted empty-count';
  countEl.setAttribute('aria-live', 'polite');
  const selectAll = document.createElement('button');
  selectAll.type = 'button';
  selectAll.className = 'toolbar-btn';
  selectAll.textContent = 'Select all';
  selectAll.title = 'Include all visible risky links in cleanup';
  const clearAll = document.createElement('button');
  clearAll.type = 'button';
  clearAll.className = 'toolbar-btn';
  clearAll.textContent = 'Clear';
  clearAll.title = 'Exclude all visible risky links from cleanup';
  const deleteSelected = document.createElement('button');
  deleteSelected.type = 'button';
  deleteSelected.className = 'toolbar-btn btn-danger empty-delete-selected broken-delete-selected';
  deleteSelected.title = 'Delete selected risky links now (no preview — Undo via toast)';
  controls.appendChild(countEl);
  controls.appendChild(selectAll);
  controls.appendChild(clearAll);
  controls.appendChild(deleteSelected);
  body.appendChild(controls);
  const groupsWrap = document.createElement('div');
  groupsWrap.className = 'broken-groups';
  body.appendChild(groupsWrap);
  // Sync counts for the whole bucket-scoped list — no tier filter, all groups shown.
  function syncCounts(): void {
    const avail = (finding.items || []).filter((it) => !excluded.has(it.id));
    const eff = avail.length;
    countEl.textContent = `${eff} of ${finding.count} selected`;
    deleteSelected.textContent = `Delete selected (${eff})`;
    deleteSelected.disabled = eff === 0;
    deleteSelected.setAttribute('aria-label', `Delete ${eff} selected risky links now`);
  }
  // Render all risk tiers together from the single Analyze bucket scope.
  function renderGrouped(): void {
    groupsWrap.innerHTML = '';
    const grouped = groupBrokenItems(finding.items || []);
    BROKEN_TIER_ORDER.forEach((tier) => {
      const list = grouped.get(tier) || [];
      if (!list.length) return;
      const meta = BROKEN_TIER_META[tier];
      const group = document.createElement('section');
      group.className = 'broken-group';
      group.dataset.tier = tier;
      // Group header — icon, label, count, help, expand toggle, per-group actions.
      const header = document.createElement('div');
      header.className = 'broken-group-header';
      const titleWrap = document.createElement('div');
      titleWrap.className = 'broken-group-title';
      const icon = document.createElement('span');
      icon.className = 'broken-group-icon';
      icon.textContent = meta.icon;
      icon.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.className = 'broken-group-label';
      label.textContent = meta.label;
      const badge = document.createElement('span');
      badge.className = 'broken-group-badge broken-group-badge--' + tier;
      badge.textContent = String(list.length);
      titleWrap.appendChild(icon);
      titleWrap.appendChild(label);
      titleWrap.appendChild(badge);
      const help = document.createElement('div');
      help.className = 'broken-group-help muted';
      help.textContent =
        tier === 'unsafe'
          ? 'Security risk — tick only if intentional.'
          : tier === 'device-only'
            ? "Works here but won't sync — keep or delete."
            : 'Very likely broken — safe to delete.';
      titleWrap.appendChild(help);
      const actions = document.createElement('div');
      actions.className = 'broken-group-actions';
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'toolbar-btn mini-btn';
      const expanded = brokenExpandedByTier.get(tier) ?? true;
      toggle.textContent = expanded ? 'Collapse' : 'Expand';
      toggle.setAttribute('aria-expanded', String(expanded));
      toggle.addEventListener('click', () => {
        brokenExpandedByTier.set(tier, !expanded);
        toggle.textContent = !(brokenExpandedByTier.get(tier) ?? true) ? 'Expand' : 'Collapse';
        toggle.setAttribute('aria-expanded', String(brokenExpandedByTier.get(tier)));
        const lst = group.querySelector('.broken-group-list') as HTMLElement | null;
        if (lst) lst.hidden = !(brokenExpandedByTier.get(tier) ?? true);
      });
      const groupDelete = document.createElement('button');
      groupDelete.type = 'button';
      groupDelete.className = 'toolbar-btn mini-btn danger';
      const groupAvail = list.filter((it) => !excluded.has(it.id)).length;
      groupDelete.textContent = `Delete (${groupAvail})`;
      groupDelete.title = `Delete selected in ${meta.label} now`;
      groupDelete.disabled = groupAvail === 0;
      groupDelete.setAttribute('aria-label', `Delete ${groupAvail} selected in ${meta.label}`);
      groupDelete.addEventListener('click', () => {
        const ids = list.filter((it) => !excluded.has(it.id)).map((it) => it.id);
        const ops = (finding.sampleOps || []).filter(
          (op) =>
            op.op === 'delete_bookmark' && ids.includes((op as { bookmarkId: string }).bookmarkId),
        );
        if (!ops.length) return;
        applyFindingDirect(
          finding,
          {
            answer: `Delete ${ops.length} ${meta.label.toLowerCase()} link(s) from Risky / non-portable.`,
            actions: ops,
            note: 'Local — per-group delete',
            source: 'fallback',
          },
          groupDelete,
        );
      });
      actions.appendChild(toggle);
      actions.appendChild(groupDelete);
      header.appendChild(titleWrap);
      header.appendChild(actions);
      group.appendChild(header);
      const listWrap = document.createElement('div');
      listWrap.className = 'broken-group-list';
      if (!expanded) listWrap.hidden = true;
      group.appendChild(listWrap);
      // Render rows.
      const limit = expanded ? 100 : 60;
      list.slice(0, limit).forEach((it) => {
        const isEx = excluded.has(it.id);
        const row = document.createElement('div');
        row.className = 'broken-row' + (isEx ? ' is-excluded' : '') + ' broken-row--' + tier;
        row.dataset.id = it.id;
        const chk = document.createElement('input');
        chk.type = 'checkbox';
        chk.className = 'empty-check broken-check';
        chk.checked = !isEx;
        chk.disabled = false;
        chk.setAttribute('aria-label', `Include ${it.title || it.id} in cleanup`);
        chk.title =
          tier === 'unsafe'
            ? 'Untick to keep — unsafe links are risky to open'
            : 'Untick to keep this link';
        chk.addEventListener('change', () => {
          if (chk.checked) excluded.delete(it.id);
          else excluded.add(it.id);
          row.classList.toggle('is-excluded', !chk.checked);
          syncCounts();
          // Update group delete count.
          const newAvail = list.filter((x) => !excluded.has(x.id)).length;
          groupDelete.textContent = `Delete (${newAvail})`;
          groupDelete.disabled = newAvail === 0;
        });
        const rowIcon = document.createElement('span');
        rowIcon.className = 'broken-row-icon';
        rowIcon.textContent = tier === 'unsafe' ? '⚠️' : tier === 'device-only' ? '🔗' : '📄';
        rowIcon.setAttribute('aria-hidden', 'true');
        const main = document.createElement('div');
        main.className = 'empty-main broken-main';
        const titleRow = document.createElement('div');
        titleRow.className = 'empty-title-row';
        const title = document.createElement('span');
        title.className = 'empty-title broken-title';
        title.textContent = it.title || it.url || '(untitled)';
        title.title = it.title || it.url || '';
        const reasonChip = document.createElement('span');
        reasonChip.className = 'broken-reason-chip broken-reason-chip--' + tier;
        reasonChip.textContent = it.extra || it.reasonCode || tier;
        reasonChip.title = it.extra || '';
        titleRow.appendChild(title);
        titleRow.appendChild(reasonChip);
        main.appendChild(titleRow);
        const urlLine = document.createElement('div');
        urlLine.className = 'empty-path muted broken-url';
        urlLine.textContent = it.url || '(no URL)';
        urlLine.title = it.url || '';
        main.appendChild(urlLine);
        const pathLine = document.createElement('div');
        pathLine.className = 'empty-path muted broken-path';
        pathLine.textContent = it.path || '(root)';
        pathLine.title = it.path || '';
        main.appendChild(pathLine);
        const acts = document.createElement('div');
        acts.className = 'broken-actions';
        const locateBtn = document.createElement('button');
        locateBtn.type = 'button';
        locateBtn.className = 'mini-btn';
        locateBtn.textContent = 'Locate';
        locateBtn.title = 'Show in Browse bookmarks';
        locateBtn.setAttribute('aria-label', `Locate ${it.title || 'bookmark'} in Browse`);
        locateBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          locateBrokenBookmark(it.id);
        });
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'mini-btn danger';
        delBtn.textContent = 'Delete';
        delBtn.title = 'Delete this bookmark now (Undo via toast)';
        delBtn.setAttribute('aria-label', `Delete ${it.title || it.id}`);
        delBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const node = findNode(lastTree, it.id);
          if (node) {
            openDeleteDialog(node, true);
          } else {
            deleteBookmark(it.id)
              .then(() => {
                refreshTree();
                if (hasAuditedOnce) handleRunAudit();
              })
              .catch((err: Error) => {
                const el = $('auditError') as HTMLElement | null;
                if (el) el.textContent = err.message;
              });
          }
        });
        acts.appendChild(locateBtn);
        acts.appendChild(delBtn);
        row.appendChild(chk);
        row.appendChild(rowIcon);
        row.appendChild(main);
        row.appendChild(acts);
        row.addEventListener('click', (ev) => {
          if ((ev.target as HTMLElement).closest('button, input, a')) return;
          chk.checked = !chk.checked;
          chk.dispatchEvent(new Event('change'));
        });
        listWrap.appendChild(row);
      });
      groupsWrap.appendChild(group);
    });
    syncCounts();
  }
  function syncAll(): void {
    renderGrouped();
  }
  selectAll.addEventListener('click', () => {
    // Select all across every tier — Analyze bucket is the only scope.
    (finding.items || []).forEach((it) => excluded.delete(it.id));
    syncAll();
  });
  clearAll.addEventListener('click', () => {
    // Clear selection across every tier — Analyze bucket is the only scope.
    (finding.items || []).forEach((it) => excluded.add(it.id));
    syncAll();
  });
  deleteSelected.addEventListener('click', () => {
    const ids = new Set(
      (finding.items || []).filter((it) => !excluded.has(it.id)).map((it) => it.id),
    );
    const ops = (finding.sampleOps || []).filter(
      (op: ChatOp) =>
        op.op === 'delete_bookmark' && ids.has((op as { bookmarkId: string }).bookmarkId),
    );
    if (!ops.length) return;
    applyFindingDirect(
      finding,
      {
        answer: `Delete ${ops.length} risky link(s) from Risky / non-portable.`,
        actions: ops,
        note: 'Local — per-section delete',
        source: 'fallback',
      },
      deleteSelected,
    );
  });
  // Seed: unsafe items start unticked (excluded) so bulk delete never touches them by accident.
  // Guarded per audit count so re-renders with same data don't re-exclude user-ticked items.
  if (brokenSeededFor.get(kind) !== finding.count) {
    (finding.items || []).forEach((it) => {
      if (brokenTierForItem(it) === 'unsafe') excluded.add(it.id);
    });
    brokenSeededFor.set(kind, finding.count);
  }
  renderGrouped();
}

// Locate a stale bookmark in Browse (same scanner as broken).
function locateStaleBookmark(id: string): void {
  locateFolderInBrowse(id);
}

// Append review controls for Stale bookmarks — single flat list, oldest first, delete-only (simple).
function appendStaleControls(body: HTMLElement, finding: AuditFinding): void {
  pruneGenericExcluded(finding);
  const kind = finding.kind;
  const excluded = excludedFor(kind);
  const hint = document.createElement('div');
  hint.className = 'empty-hint muted stale-hint';
  hint.textContent = 'Not opened in 12+ months. Untick to keep a bookmark.';
  body.appendChild(hint);
  if ((finding.items || []).length < finding.count) {
    const note = document.createElement('div');
    note.className = 'muted stale-note';
    note.textContent =
      'Showing ' +
      (finding.items || []).length +
      ' oldest of ' +
      finding.count +
      ' — oldest first.';
    body.appendChild(note);
  }
  const controls = document.createElement('div');
  controls.className = 'empty-controls stale-controls';
  const countEl = document.createElement('span');
  countEl.className = 'muted empty-count';
  countEl.setAttribute('aria-live', 'polite');
  const selectAll = document.createElement('button');
  selectAll.type = 'button';
  selectAll.className = 'toolbar-btn';
  selectAll.textContent = 'Select all';
  selectAll.title = 'Include all visible stale bookmarks in cleanup';
  const clearAll = document.createElement('button');
  clearAll.type = 'button';
  clearAll.className = 'toolbar-btn';
  clearAll.textContent = 'Clear';
  clearAll.title = 'Exclude all visible stale bookmarks from cleanup';
  const toggleList = document.createElement('button');
  toggleList.type = 'button';
  toggleList.className = 'toolbar-btn stale-toggle-list';
  const deleteSelected = document.createElement('button');
  deleteSelected.type = 'button';
  deleteSelected.className = 'toolbar-btn btn-danger empty-delete-selected stale-delete-selected';
  deleteSelected.title = 'Delete selected stale bookmarks now (two-step confirm — Undo via toast)';
  controls.appendChild(countEl);
  controls.appendChild(selectAll);
  controls.appendChild(clearAll);
  controls.appendChild(toggleList);
  controls.appendChild(deleteSelected);
  body.appendChild(controls);
  const list = document.createElement('div');
  list.className = 'stale-list';
  list.classList.toggle('is-expanded', staleExpanded);
  body.appendChild(list);
  function syncCounts(): void {
    const avail = (finding.items || []).filter((it) => !excluded.has(it.id));
    const eff = avail.length;
    countEl.textContent = `${eff} of ${finding.count} selected`;
    deleteSelected.textContent = `Delete selected (${eff})`;
    deleteSelected.disabled = eff === 0;
    deleteSelected.setAttribute('aria-label', `Delete ${eff} selected stale bookmarks now`);
  }
  function doDelete(ids: string[], trigger: HTMLButtonElement | null): void {
    if (!ids.length) return;
    const setIds = new Set(ids);
    const ops = (finding.sampleOps || []).filter(
      (op: ChatOp) =>
        op.op === 'delete_bookmark' && setIds.has((op as { bookmarkId: string }).bookmarkId),
    );
    const finalOps =
      ops.length > 0 ? ops : ids.map((id) => ({ op: 'delete_bookmark' as const, bookmarkId: id }));
    applyFindingDirect(
      finding,
      {
        answer: `Delete ${finalOps.length} stale bookmark(s) from Stale.`,
        actions: finalOps as unknown as ChatOp[],
        note: 'Local — per-section delete',
        source: 'fallback',
      },
      trigger,
    );
  }
  function armDelete(btn: HTMLButtonElement, onConfirm: () => void, label: string | null): void {
    if (btn.dataset.armed === '1') {
      btn.dataset.armed = '';
      btn.textContent = label || btn.textContent || 'Delete';
      if (staleDeleteArmTimer) window.clearTimeout(staleDeleteArmTimer);
      staleDeleteArmTimer = null;
      onConfirm();
      return;
    }
    btn.dataset.armed = '1';
    if (label) btn.dataset.label = label;
    btn.textContent = 'Confirm delete?';
    if (staleDeleteArmTimer) window.clearTimeout(staleDeleteArmTimer);
    staleDeleteArmTimer = window.setTimeout(() => {
      btn.dataset.armed = '';
      const orig = btn.dataset.label;
      if (orig) btn.textContent = orig;
      staleDeleteArmTimer = null;
    }, 3500);
  }
  function renderList(): void {
    list.innerHTML = '';
    const all = finding.items || [];
    const effectiveSelected = all.filter((it) => !excluded.has(it.id)).length;
    countEl.textContent = `${effectiveSelected} of ${finding.count} selected`;
    deleteSelected.textContent = `Delete selected (${effectiveSelected})`;
    deleteSelected.disabled = effectiveSelected === 0;
    toggleList.textContent = staleExpanded ? 'Show less' : `Show all ${all.length}`;
    toggleList.title = staleExpanded ? 'Collapse list' : `Expand to show all ${all.length}`;
    list.classList.toggle('is-expanded', staleExpanded);
    if (all.length === 0) {
      const none = document.createElement('div');
      none.className = 'muted empty-none';
      none.textContent = 'No stale bookmarks.';
      list.appendChild(none);
      return;
    }
    const limit = staleExpanded ? all.length : Math.min(8, all.length);
    const slice = all.slice(0, limit);
    slice.forEach((it) => {
      const isEx = excluded.has(it.id);
      const row = document.createElement('div');
      row.className = 'stale-row' + (isEx ? ' is-excluded' : '');
      row.dataset.id = it.id;
      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.className = 'empty-check stale-check';
      chk.checked = !isEx;
      chk.setAttribute('aria-label', `Include ${it.title || it.id} in stale cleanup`);
      chk.title = 'Untick to keep this stale bookmark';
      chk.addEventListener('change', () => {
        if (chk.checked) excluded.delete(it.id);
        else excluded.add(it.id);
        row.classList.toggle('is-excluded', !chk.checked);
        syncCounts();
      });
      const main = document.createElement('div');
      main.className = 'empty-main stale-main';
      const titleRow = document.createElement('div');
      titleRow.className = 'empty-title-row';
      const title = document.createElement('span');
      title.className = 'empty-title stale-title';
      title.textContent = it.title || it.url || '(untitled)';
      title.title = it.title || it.url || '';
      const ageChip = document.createElement('span');
      ageChip.className = 'stale-age-chip';
      ageChip.textContent = it.extra || 'stale';
      ageChip.title = `Added ${formatFullDate(it.dateAdded) || 'unknown'}${it.dateLastUsed ? ` · Last used ${formatFullDate(it.dateLastUsed)}` : ' · Last used unknown'}`;
      titleRow.appendChild(title);
      titleRow.appendChild(ageChip);
      main.appendChild(titleRow);
      const fullUrl = it.url || '';
      const urlDisplay =
        fullUrl && fullUrl.length > 80 ? fullUrl.slice(0, 77) + '…' : fullUrl || '(no URL)';
      const urlLine = document.createElement('div');
      urlLine.className = 'empty-path muted stale-url';
      urlLine.textContent = urlDisplay;
      urlLine.title = fullUrl || '';
      main.appendChild(urlLine);
      const pathLine = document.createElement('div');
      pathLine.className = 'empty-path muted stale-path';
      const folderPath = it.path || '(root)';
      const bucket = getBucketForFolderId(it.id);
      pathLine.textContent = bucket ? `${folderPath} · ${bucket}` : folderPath;
      pathLine.title = folderPath;
      main.appendChild(pathLine);
      const dateLine = document.createElement('div');
      dateLine.className = 'empty-path muted stale-date';
      const addedTxt = formatFullDate(it.dateAdded);
      const lastTxt = it.dateLastUsed ? formatFullDate(it.dateLastUsed) : '';
      const usedTxt = lastTxt
        ? 'Not opened since ' + lastTxt
        : 'Last used unknown — may still be valuable';
      dateLine.textContent = addedTxt ? `Added ${addedTxt} · ${usedTxt}` : usedTxt;
      dateLine.title = `Criteria: added >1yr and not opened in 1yr. dateLastUsed may be missing from Chrome.`;
      main.appendChild(dateLine);
      const acts = document.createElement('div');
      acts.className = 'stale-actions';
      const locateBtn = document.createElement('button');
      locateBtn.type = 'button';
      locateBtn.className = 'mini-btn';
      locateBtn.textContent = 'Locate';
      locateBtn.title = 'Show in Browse bookmarks';
      locateBtn.setAttribute('aria-label', `Locate ${it.title || 'bookmark'} in Browse`);
      locateBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        locateStaleBookmark(it.id);
      });
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'mini-btn danger';
      delBtn.textContent = 'Delete';
      delBtn.title = 'Delete this bookmark now (Undo via toast)';
      delBtn.setAttribute('aria-label', `Delete ${it.title || it.id}`);
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const node = findNode(lastTree, it.id);
        if (node) {
          openDeleteDialog(node, true);
        } else {
          deleteBookmark(it.id)
            .then(() => {
              refreshTree();
              if (hasAuditedOnce) handleRunAudit();
            })
            .catch((err: Error) => {
              const el = $('auditError') as HTMLElement | null;
              if (el) el.textContent = err.message;
            });
        }
      });
      acts.appendChild(locateBtn);
      acts.appendChild(delBtn);
      row.appendChild(chk);
      row.appendChild(main);
      row.appendChild(acts);
      row.addEventListener('click', (ev) => {
        if ((ev.target as HTMLElement).closest('button, input, select, a')) return;
        chk.checked = !chk.checked;
        chk.dispatchEvent(new Event('change'));
      });
      list.appendChild(row);
    });
    if (!staleExpanded && all.length > limit) {
      const more = document.createElement('div');
      more.className = 'stale-more muted';
      more.textContent = `+ ${all.length - limit} more hidden — use “Show all” above`;
      list.appendChild(more);
    }
  }
  selectAll.addEventListener('click', () => {
    excluded.clear();
    renderList();
  });
  clearAll.addEventListener('click', () => {
    (finding.items || []).forEach((it) => excluded.add(it.id));
    renderList();
  });
  toggleList.addEventListener('click', () => {
    staleExpanded = !staleExpanded;
    renderList();
  });
  deleteSelected.addEventListener('click', () => {
    const ids = (finding.items || []).filter((it) => !excluded.has(it.id)).map((it) => it.id);
    if (!ids.length) return;
    armDelete(
      deleteSelected,
      () => doDelete(ids, deleteSelected),
      `Delete selected (${ids.length})`,
    );
  });
  renderList();
}

// Locate a tracking bookmark in Browse — same scanner as broken/stale.
function locateTrackingBookmark(id: string): void {
  locateFolderInBrowse(id);
}

// Append review controls for Tracking params — shows before→after diff and removable chips.
// Cleaning is non-destructive, so bulk action is primary (not danger) and per-row has Locate/Copy.
function appendTrackingControls(body: HTMLElement, finding: AuditFinding): void {
  pruneGenericExcluded(finding);
  const kind = finding.kind;
  const excluded = excludedFor(kind);
  const hint = document.createElement('div');
  hint.className = 'empty-hint muted tracking-hint';
  hint.textContent =
    'Only utm/fbclid/gclid are removed — other query (?id, ?q) stays. Untick to skip. Undo via toast.';
  body.appendChild(hint);
  const totalVisible = (finding.items || []).length;
  // Truncation notice so count badge never misleads when analysis capped at 60.
  if (totalVisible < finding.count) {
    const note = document.createElement('div');
    note.className = 'muted tracking-note';
    note.textContent =
      'Showing ' +
      totalVisible +
      ' of ' +
      finding.count +
      ' — cleaning applies to visible items. Re-run audit after cleaning to pick up the rest.';
    body.appendChild(note);
  }
  const controls = document.createElement('div');
  controls.className = 'empty-controls tracking-controls';
  const countEl = document.createElement('span');
  countEl.className = 'muted empty-count';
  countEl.setAttribute('aria-live', 'polite');
  const selectAll = document.createElement('button');
  selectAll.type = 'button';
  selectAll.className = 'toolbar-btn';
  selectAll.textContent = 'Select all';
  selectAll.title = 'Include all visible tracking URLs in cleanup';
  const clearAll = document.createElement('button');
  clearAll.type = 'button';
  clearAll.className = 'toolbar-btn';
  clearAll.textContent = 'Clear';
  clearAll.title = 'Exclude all visible tracking URLs from cleanup';
  const toggleList = document.createElement('button');
  toggleList.type = 'button';
  toggleList.className = 'toolbar-btn tracking-toggle-list';
  const bulkClean = document.createElement('button');
  bulkClean.type = 'button';
  // Primary style signals safe, reversible clean (not delete).
  bulkClean.className = 'toolbar-btn btn-primary tracking-bulk-btn';
  bulkClean.title = 'Clean selected tracking params now (Undo via toast via analysis ops)';
  controls.appendChild(countEl);
  controls.appendChild(selectAll);
  controls.appendChild(clearAll);
  controls.appendChild(toggleList);
  controls.appendChild(bulkClean);
  body.appendChild(controls);
  const list = document.createElement('div');
  list.className = 'tracking-list';
  list.classList.toggle('is-expanded', trackingExpanded);
  body.appendChild(list);

  // Sync header count and bulk label to current selection.
  function syncCounts(): void {
    const avail = (finding.items || []).filter((it) => !excluded.has(it.id));
    const eff = avail.length;
    countEl.textContent = eff + ' of ' + finding.count + ' selected';
    bulkClean.textContent = 'Clean selected (' + eff + ')';
    bulkClean.disabled = eff === 0;
    bulkClean.setAttribute('aria-label', 'Clean ' + eff + ' selected tracking URLs now');
  }

  // Resolve cleaned URL and removable keys for older cached audits.
  function getCleanedUrl(it: AuditItem): string {
    if (it.cleanedUrl) return it.cleanedUrl;
    if (it.extra) return it.extra;
    return cleanUrlWithNoTracking(it.url || '');
  }

  // Resolve removed param keys for chips; falls back to parsing the URL.
  function getRemovedParams(it: AuditItem): string[] {
    if (it.removedParams && it.removedParams.length) return it.removedParams;
    const parsed = trackingParamsInUrl(it.url || '');
    if (parsed.length) return parsed;
    return ['utm/fbclid'];
  }

  // Apply clean for a single bookmark id (per-row Clean or copy verification).
  function doCleanOne(it: AuditItem, cleaned: string, trigger: HTMLButtonElement | null): void {
    const op: ChatOp = { op: 'rename_bookmark', bookmarkId: it.id, newUrl: cleaned };
    applyFindingDirect(
      finding,
      {
        answer: 'Clean tracking params for "' + (it.title || it.id) + '".',
        actions: [op],
        note: 'Local — per-bookmark clean',
        source: 'fallback',
      },
      trigger,
    );
  }

  // Apply clean for all selected bookmarks.
  function doCleanSelected(trigger: HTMLButtonElement | null): void {
    const ids = new Set((finding.items || []).filter((x) => !excluded.has(x.id)).map((x) => x.id));
    const ops = (finding.sampleOps || []).filter(
      (op: ChatOp) =>
        op.op === 'rename_bookmark' && ids.has((op as { bookmarkId: string }).bookmarkId),
    );
    if (!ops.length) return;
    applyFindingDirect(
      finding,
      {
        answer: 'Clean ' + ops.length + ' URLs from Tracking params in URL.',
        actions: ops as ChatOp[],
        note: 'Local — per-section clean',
        source: 'fallback',
      },
      trigger,
    );
  }

  // Render rows with title + param chips, before→after lines, path, and actions.
  function renderList(): void {
    list.innerHTML = '';
    const all = finding.items || [];
    const effectiveSelected = all.filter((it) => !excluded.has(it.id)).length;
    countEl.textContent = effectiveSelected + ' of ' + finding.count + ' selected';
    bulkClean.textContent = 'Clean selected (' + effectiveSelected + ')';
    bulkClean.disabled = effectiveSelected === 0;
    toggleList.textContent = trackingExpanded ? 'Show less' : 'Show all ' + all.length;
    toggleList.title = trackingExpanded ? 'Collapse list' : 'Expand to show all ' + all.length;
    list.classList.toggle('is-expanded', trackingExpanded);
    if (all.length === 0) {
      const none = document.createElement('div');
      none.className = 'muted empty-none';
      none.textContent = 'No tracking params — URLs are clean.';
      list.appendChild(none);
      return;
    }
    const limit = trackingExpanded ? all.length : Math.min(8, all.length);
    const slice = all.slice(0, limit);
    slice.forEach((it) => {
      const isEx = excluded.has(it.id);
      const cleaned = getCleanedUrl(it);
      const removed = getRemovedParams(it);
      const row = document.createElement('div');
      row.className = 'tracking-row' + (isEx ? ' is-excluded' : '');
      row.dataset.id = it.id;
      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.className = 'empty-check tracking-check';
      chk.checked = !isEx;
      chk.setAttribute('aria-label', 'Include ' + (it.title || it.id) + ' in tracking cleanup');
      chk.title = 'Untick to leave this URL unchanged';
      chk.addEventListener('change', () => {
        if (chk.checked) excluded.delete(it.id);
        else excluded.add(it.id);
        row.classList.toggle('is-excluded', !chk.checked);
        syncCounts();
      });
      const icon = document.createElement('span');
      icon.className = 'tracking-icon';
      icon.textContent = '🔗';
      icon.setAttribute('aria-hidden', 'true');
      const main = document.createElement('div');
      main.className = 'empty-main tracking-main';
      const titleRow = document.createElement('div');
      titleRow.className = 'empty-title-row tracking-title-row';
      const title = document.createElement('span');
      title.className = 'empty-title tracking-title';
      title.textContent = it.title || it.url || '(untitled)';
      title.title = it.title || it.url || '';
      titleRow.appendChild(title);
      // Param chips visualize what will be stripped (fast scan).
      const chips = document.createElement('span');
      chips.className = 'tracking-chips';
      removed.slice(0, 4).forEach((k) => {
        const chip = document.createElement('span');
        chip.className = 'tracking-chip';
        chip.textContent = k;
        chip.title = 'Removed on clean: ' + k;
        chips.appendChild(chip);
      });
      if (removed.length > 4) {
        const moreChip = document.createElement('span');
        moreChip.className = 'tracking-chip tracking-chip--more';
        moreChip.textContent = '+' + (removed.length - 4);
        moreChip.title = removed.join(', ');
        chips.appendChild(moreChip);
      }
      if (removed.length) titleRow.appendChild(chips);
      main.appendChild(titleRow);
      // Before→after diff so user can verify only tracker keys disappear.
      const beforeLine = document.createElement('div');
      beforeLine.className = 'empty-path muted tracking-url tracking-url--before';
      beforeLine.textContent = it.url || '(no URL)';
      beforeLine.title = it.url || '';
      main.appendChild(beforeLine);
      const afterLine = document.createElement('div');
      afterLine.className = 'empty-path tracking-url tracking-url--after';
      afterLine.textContent = '→ ' + (cleaned || '(no URL)');
      afterLine.title = cleaned || it.url || '';
      main.appendChild(afterLine);
      const pathLine = document.createElement('div');
      pathLine.className = 'empty-path muted tracking-path';
      const folderPath = it.path || '(root)';
      const bucket = getBucketForFolderId(it.id);
      pathLine.textContent = bucket ? folderPath + ' · ' + bucket : folderPath;
      pathLine.title = folderPath;
      main.appendChild(pathLine);
      const acts = document.createElement('div');
      acts.className = 'tracking-actions';
      const locateBtn = document.createElement('button');
      locateBtn.type = 'button';
      locateBtn.className = 'mini-btn';
      locateBtn.textContent = 'Locate';
      locateBtn.title = 'Show in Browse bookmarks';
      locateBtn.setAttribute('aria-label', 'Locate ' + (it.title || 'bookmark') + ' in Browse');
      locateBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        locateTrackingBookmark(it.id);
      });
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'mini-btn';
      copyBtn.textContent = 'Copy';
      copyBtn.title = 'Copy cleaned URL to clipboard';
      copyBtn.setAttribute('aria-label', 'Copy cleaned URL for ' + (it.title || 'bookmark'));
      copyBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const target = cleaned || it.url || '';
        if (!target) return;
        try {
          navigator.clipboard.writeText(target).then(
            () => showToast('Copied cleaned URL.'),
            () => showToast('Copy failed — select URL manually.'),
          );
        } catch {
          showToast('Copy failed — select URL manually.');
        }
      });
      const cleanBtn = document.createElement('button');
      cleanBtn.type = 'button';
      cleanBtn.className = 'mini-btn primary';
      cleanBtn.textContent = 'Clean';
      cleanBtn.title = 'Clean this URL now (Undo via toast)';
      cleanBtn.setAttribute('aria-label', 'Clean ' + (it.title || it.id) + ' now');
      cleanBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        doCleanOne(it, cleaned, cleanBtn);
      });
      acts.appendChild(locateBtn);
      acts.appendChild(copyBtn);
      acts.appendChild(cleanBtn);
      row.appendChild(chk);
      row.appendChild(icon);
      row.appendChild(main);
      row.appendChild(acts);
      row.addEventListener('click', (ev) => {
        if ((ev.target as HTMLElement).closest('button, input, select, a')) return;
        chk.checked = !chk.checked;
        chk.dispatchEvent(new Event('change'));
      });
      list.appendChild(row);
    });
    if (!trackingExpanded && all.length > limit) {
      const more = document.createElement('div');
      more.className = 'tracking-more muted';
      more.textContent = '+ ' + (all.length - limit) + ' more hidden — use "Show all" above';
      list.appendChild(more);
    }
  }

  selectAll.addEventListener('click', () => {
    excluded.clear();
    renderList();
  });
  clearAll.addEventListener('click', () => {
    (finding.items || []).forEach((it) => excluded.add(it.id));
    renderList();
  });
  toggleList.addEventListener('click', () => {
    trackingExpanded = !trackingExpanded;
    renderList();
  });
  bulkClean.addEventListener('click', () => {
    doCleanSelected(bulkClean);
  });
  renderList();
}

// Resolve the untitled reason for an item, deriving it for legacy audits without the field.
function untitledReasonForItem(it: AuditItem): UntitledReason {
  if (it.untitledReason) return it.untitledReason;
  const derived = untitledReasonFor(it.title || '', it.url || '');
  return derived || 'generic';
}

// Resolve the editable suggestion for an item: user edit wins, then audit suggestion, then URL-derived.
function suggestedTitleForItem(it: AuditItem): string {
  const edited = untitledSuggestedEdits.get(it.id);
  if (edited !== undefined) return edited;
  if (it.suggestedTitle) return it.suggestedTitle;
  return suggestedTitleFromUrl(it.url || '');
}

// Primary label for an untitled row: hostname + path so (no title) never becomes the heading.
function untitledDisplayPrimary(it: AuditItem): string {
  const raw = String(it.url || '').trim();
  if (!raw) return it.title || '(no URL)';
  try {
    const u = new URL(raw);
    const host = u.hostname || '(no host)';
    const path = (u.pathname || '').replace(/^\/+/, '');
    return path ? host + '/' + path : host;
  } catch {
    const pre =
      raw
        .replace(/^https?:\/\//, '')
        .split('/')[0]
        .toLowerCase() || '(no host)';
    return pre;
  }
}

// Group untitled items by reason in fixed order so badges and headers stay stable.
function groupUntitledItems(items: AuditItem[]): Map<UntitledReason, AuditItem[]> {
  const map = new Map<UntitledReason, AuditItem[]>();
  UNTITLED_REASON_ORDER.forEach((r) => map.set(r, []));
  (items || []).forEach((it) => {
    const r = untitledReasonForItem(it);
    (map.get(r) as AuditItem[]).push(it);
  });
  return map;
}

// Locate an untitled bookmark in Browse — same scanner as broken/stale/tracking.
function locateUntitledBookmark(id: string): void {
  locateFolderInBrowse(id);
}

// Append Needs-a-title review: grouped checkboxes, editable suggested titles, bulk rename or delete.
function appendUntitledControls(body: HTMLElement, finding: AuditFinding): void {
  pruneGenericExcluded(finding);
  const kind = finding.kind;
  const excluded = excludedFor(kind);
  // Prune edits for ids no longer in this audit so stale titles never leak across buckets.
  const validIds = new Set((finding.items || []).map((it) => it.id));
  Array.from(untitledSuggestedEdits.keys()).forEach((id) => {
    if (!validIds.has(id)) untitledSuggestedEdits.delete(id);
  });
  const hint = document.createElement('div');
  hint.className = 'empty-hint muted untitled-hint';
  hint.textContent =
    'We suggest a name from the URL — edit the field, then apply. Untick to skip. Rename is safe; delete removes the bookmark. Undo via toast.';
  body.appendChild(hint);
  const totalVisible = (finding.items || []).length;
  // Truncation notice so the count badge never misleads when analysis capped at 50.
  if (totalVisible < finding.count) {
    const note = document.createElement('div');
    note.className = 'muted untitled-note';
    note.textContent =
      'Showing ' +
      totalVisible +
      ' oldest of ' +
      finding.count +
      ' — apply to the visible set, then re-run analysis to pick up the rest.';
    body.appendChild(note);
  }
  const controls = document.createElement('div');
  controls.className = 'empty-controls untitled-controls';
  const countEl = document.createElement('span');
  countEl.className = 'muted empty-count';
  countEl.setAttribute('aria-live', 'polite');
  const selectAll = document.createElement('button');
  selectAll.type = 'button';
  selectAll.className = 'toolbar-btn';
  selectAll.textContent = 'Select all';
  selectAll.title = 'Include all visible untitled bookmarks';
  const clearAll = document.createElement('button');
  clearAll.type = 'button';
  clearAll.className = 'toolbar-btn';
  clearAll.textContent = 'Clear';
  clearAll.title = 'Exclude all visible untitled bookmarks';
  const toggleList = document.createElement('button');
  toggleList.type = 'button';
  toggleList.className = 'toolbar-btn untitled-toggle-list';
  const renameBtn = document.createElement('button');
  renameBtn.type = 'button';
  renameBtn.className = 'toolbar-btn btn-primary untitled-rename-btn';
  renameBtn.title = 'Apply the suggested (or edited) titles for checked bookmarks — Undo via toast';
  const deleteBtn = document.createElement('button');
  deleteBtn.type = 'button';
  deleteBtn.className = 'toolbar-btn btn-danger untitled-delete-btn';
  deleteBtn.title = 'Delete checked bookmarks instead of renaming — Undo via toast';
  controls.appendChild(countEl);
  controls.appendChild(selectAll);
  controls.appendChild(clearAll);
  controls.appendChild(toggleList);
  controls.appendChild(renameBtn);
  controls.appendChild(deleteBtn);
  body.appendChild(controls);
  const groupsWrap = document.createElement('div');
  groupsWrap.className = 'untitled-groups';
  body.appendChild(groupsWrap);
  // Per-group buttons {list, renameBtn, deleteBtn} so group counts stay in sync without re-render.
  const groupBtns: { list: AuditItem[]; rename: HTMLButtonElement; del: HTMLButtonElement }[] = [];

  // Count of selected items that can be renamed (checked + non-empty suggestion).
  function renamable(list: AuditItem[]): AuditItem[] {
    return list.filter((it) => !excluded.has(it.id) && suggestedTitleForItem(it).trim().length > 0);
  }

  // Sync global + per-group counts and button labels to the current selection and edits.
  function syncCounts(): void {
    const selected = (finding.items || []).filter((it) => !excluded.has(it.id));
    const renameable = renamable(finding.items || []);
    countEl.textContent = selected.length + ' of ' + finding.count + ' selected';
    renameBtn.textContent = 'Apply suggested titles (' + renameable.length + ')';
    renameBtn.disabled = renameable.length === 0;
    renameBtn.setAttribute(
      'aria-label',
      'Apply suggested titles to ' + renameable.length + ' bookmarks',
    );
    deleteBtn.textContent = 'Delete selected (' + selected.length + ')';
    deleteBtn.disabled = selected.length === 0;
    deleteBtn.setAttribute(
      'aria-label',
      'Delete ' + selected.length + ' selected untitled bookmarks',
    );
    groupBtns.forEach(({ list, rename, del }) => {
      const sel = list.filter((it) => !excluded.has(it.id));
      const ren = renamable(list);
      rename.textContent = 'Rename (' + ren.length + ')';
      rename.disabled = ren.length === 0;
      rename.setAttribute('aria-label', 'Rename ' + ren.length + ' selected in this group');
      del.textContent = 'Delete (' + sel.length + ')';
      del.disabled = sel.length === 0;
      del.setAttribute('aria-label', 'Delete ' + sel.length + ' selected in this group');
    });
  }

  // Apply rename for the given items using current (possibly edited) titles.
  function doRename(list: AuditItem[], trigger: HTMLButtonElement | null): void {
    const targets = renamable(list);
    if (!targets.length) return;
    applyFindingDirect(
      finding,
      {
        answer: 'Apply suggested titles to ' + targets.length + ' untitled bookmark(s).',
        actions: targets.map(
          (it) =>
            ({
              op: 'rename_bookmark',
              bookmarkId: it.id,
              newTitle: suggestedTitleForItem(it).trim(),
            }) as ChatOp,
        ),
        note: 'Local — per-section rename',
        source: 'fallback',
      },
      trigger,
    );
  }

  // Apply delete for the given items.
  function doDelete(list: AuditItem[], trigger: HTMLButtonElement | null): void {
    const targets = list.filter((it) => !excluded.has(it.id));
    if (!targets.length) return;
    applyFindingDirect(
      finding,
      {
        answer: 'Delete ' + targets.length + ' untitled bookmark(s).',
        actions: targets.map((it) => ({ op: 'delete_bookmark' as const, bookmarkId: it.id })),
        note: 'Local — per-section delete',
        source: 'fallback',
      },
      trigger,
    );
  }

  // Render reason groups with collapsible preview (8 collapsed, all when expanded).
  function renderGrouped(): void {
    groupsWrap.innerHTML = '';
    groupBtns.length = 0;
    const all = finding.items || [];
    const limit = untitledExpanded ? all.length : Math.min(8, all.length);
    const slice = all.slice(0, limit);
    toggleList.textContent = untitledExpanded ? 'Show less' : 'Show all ' + all.length;
    toggleList.title = untitledExpanded ? 'Collapse list' : 'Expand to show all ' + all.length;
    if (all.length === 0) {
      const none = document.createElement('div');
      none.className = 'muted empty-none';
      none.textContent = 'No untitled bookmarks — every title is searchable.';
      groupsWrap.appendChild(none);
      syncCounts();
      return;
    }
    const grouped = groupUntitledItems(slice);
    UNTITLED_REASON_ORDER.forEach((reason) => {
      const list = grouped.get(reason) || [];
      if (!list.length) return;
      const meta = UNTITLED_REASON_META[reason];
      const group = document.createElement('section');
      group.className = 'untitled-group';
      group.dataset.reason = reason;
      const header = document.createElement('div');
      header.className = 'untitled-group-header';
      const titleWrap = document.createElement('div');
      titleWrap.className = 'untitled-group-title';
      const icon = document.createElement('span');
      icon.className = 'untitled-group-icon';
      icon.textContent = meta.icon;
      icon.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.className = 'untitled-group-label';
      label.textContent = meta.label;
      const badge = document.createElement('span');
      badge.className = 'untitled-group-badge untitled-group-badge--' + reason;
      badge.textContent = String(list.length);
      const help = document.createElement('span');
      help.className = 'untitled-group-help muted';
      help.textContent = meta.help;
      titleWrap.appendChild(icon);
      titleWrap.appendChild(label);
      titleWrap.appendChild(badge);
      titleWrap.appendChild(help);
      const actions = document.createElement('div');
      actions.className = 'untitled-group-actions';
      const groupRename = document.createElement('button');
      groupRename.type = 'button';
      groupRename.className = 'mini-btn primary';
      groupRename.title = 'Rename checked bookmarks in ' + meta.label + ' now';
      groupRename.addEventListener('click', (e) => {
        e.stopPropagation();
        doRename(list, groupRename);
      });
      const groupDelete = document.createElement('button');
      groupDelete.type = 'button';
      groupDelete.className = 'mini-btn danger';
      groupDelete.title = 'Delete checked bookmarks in ' + meta.label + ' now';
      groupDelete.addEventListener('click', (e) => {
        e.stopPropagation();
        doDelete(list, groupDelete);
      });
      actions.appendChild(groupRename);
      actions.appendChild(groupDelete);
      header.appendChild(titleWrap);
      header.appendChild(actions);
      group.appendChild(header);
      const listWrap = document.createElement('div');
      listWrap.className = 'untitled-group-list';
      list.forEach((it) => {
        const isEx = excluded.has(it.id);
        const row = document.createElement('div');
        row.className = 'untitled-row' + (isEx ? ' is-excluded' : '') + ' untitled-row--' + reason;
        row.dataset.id = it.id;
        const chk = document.createElement('input');
        chk.type = 'checkbox';
        chk.className = 'empty-check untitled-check';
        chk.checked = !isEx;
        chk.setAttribute(
          'aria-label',
          'Include ' + untitledDisplayPrimary(it) + ' in Needs-a-title cleanup',
        );
        chk.title = 'Untick to leave this bookmark unchanged';
        chk.addEventListener('change', () => {
          if (chk.checked) excluded.delete(it.id);
          else excluded.add(it.id);
          row.classList.toggle('is-excluded', !chk.checked);
          syncCounts();
        });
        const main = document.createElement('div');
        main.className = 'untitled-main';
        const titleRow = document.createElement('div');
        titleRow.className = 'untitled-title-row';
        const primary = document.createElement('span');
        primary.className = 'untitled-primary';
        primary.textContent = untitledDisplayPrimary(it);
        primary.title = it.url || '';
        const chip = document.createElement('span');
        chip.className = 'untitled-reason-chip untitled-reason-chip--' + reason;
        chip.textContent = meta.label;
        chip.title = meta.help;
        titleRow.appendChild(primary);
        titleRow.appendChild(chip);
        main.appendChild(titleRow);
        // Current title as a subline so the fix never hides what exists today.
        const current = document.createElement('div');
        current.className = 'muted untitled-current';
        current.textContent = 'Current: ' + (it.title || '(no title)');
        current.title = it.title || '(no title)';
        main.appendChild(current);
        const urlLine = document.createElement('div');
        urlLine.className = 'muted untitled-url';
        urlLine.textContent = it.url || '(no URL)';
        urlLine.title = it.url || '';
        main.appendChild(urlLine);
        const pathLine = document.createElement('div');
        pathLine.className = 'muted untitled-path';
        const folderPath = it.path || '(root)';
        const bucket = getBucketForFolderId(it.id);
        const added = formatFullDate(it.dateAdded);
        pathLine.textContent =
          (bucket ? folderPath + ' · ' + bucket : folderPath) + (added ? ' · Added ' + added : '');
        pathLine.title = folderPath;
        main.appendChild(pathLine);
        // Editable suggestion — user edit is kept in untitledSuggestedEdits across re-renders.
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'untitled-input';
        input.value = suggestedTitleForItem(it);
        input.maxLength = 120;
        input.setAttribute('aria-label', 'Suggested title for ' + untitledDisplayPrimary(it));
        input.title = 'Edit the suggested title before applying';
        input.addEventListener('input', () => {
          untitledSuggestedEdits.set(it.id, input.value);
          syncCounts();
        });
        input.addEventListener('keydown', (ev) => {
          ev.stopPropagation();
        });
        main.appendChild(input);
        const acts = document.createElement('div');
        acts.className = 'untitled-actions';
        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'mini-btn';
        openBtn.textContent = 'Open';
        openBtn.title = 'Open bookmark URL';
        openBtn.disabled = !it.url;
        openBtn.setAttribute('aria-label', 'Open ' + untitledDisplayPrimary(it));
        openBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (it.url) window.open(it.url, '_blank', 'noopener');
        });
        const locateBtn = document.createElement('button');
        locateBtn.type = 'button';
        locateBtn.className = 'mini-btn';
        locateBtn.textContent = 'Locate';
        locateBtn.title = 'Show this bookmark in Browse';
        locateBtn.setAttribute('aria-label', 'Locate ' + untitledDisplayPrimary(it) + ' in Browse');
        locateBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          locateUntitledBookmark(it.id);
        });
        acts.appendChild(openBtn);
        acts.appendChild(locateBtn);
        row.appendChild(chk);
        row.appendChild(main);
        row.appendChild(acts);
        row.addEventListener('click', (ev) => {
          if ((ev.target as HTMLElement).closest('button, input, select, a')) return;
          chk.checked = !chk.checked;
          chk.dispatchEvent(new Event('change'));
        });
        listWrap.appendChild(row);
      });
      group.appendChild(listWrap);
      groupsWrap.appendChild(group);
      groupBtns.push({ list, rename: groupRename, del: groupDelete });
    });
    if (!untitledExpanded && all.length > limit) {
      const more = document.createElement('div');
      more.className = 'untitled-more muted';
      more.textContent = '+ ' + (all.length - limit) + ' more hidden — use "Show all" above';
      groupsWrap.appendChild(more);
    }
    syncCounts();
  }

  selectAll.addEventListener('click', () => {
    excluded.clear();
    renderGrouped();
  });
  clearAll.addEventListener('click', () => {
    (finding.items || []).forEach((it) => excluded.add(it.id));
    renderGrouped();
  });
  toggleList.addEventListener('click', () => {
    untitledExpanded = !untitledExpanded;
    renderGrouped();
  });
  renameBtn.addEventListener('click', () => {
    doRename(finding.items || [], renameBtn);
  });
  deleteBtn.addEventListener('click', () => {
    doDelete(finding.items || [], deleteBtn);
  });
  renderGrouped();
}

// Render an empty state when no tree is available.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function renderAuditEmpty(msg: string): void {
  const empty = $('auditEmpty') as HTMLElement | null;
  if (empty) {
    empty.hidden = false;
    empty.textContent = msg;
  }
  ($('auditHealth') as HTMLElement).hidden = true;
  ($('auditDomains') as HTMLElement).hidden = true;
  ($('auditFindings') as HTMLElement).hidden = true;
}

// Build one stat tile for the audit card.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function statTile(value: string, label: string): string {
  return '<div class="stat"><b>' + value + '</b><span>' + label + '</span></div>';
}

// Render the full audit result: summary, stats, domains, findings.
function renderAudit(audit: BookmarkAudit): void {
  lastAudit = audit;
  hasAuditedOnce = true;
  brokenSeededFor.clear();
  setAuditBusy(false);

  // Empty bucket: show helpful empty state with switch CTA, hide summary.
  if (audit.totals.bookmarks === 0 && auditBucket !== 'all') {
    ($('auditEmpty') as HTMLElement).hidden = false;
    const emptyText = $('auditEmptyText') as HTMLElement | null;
    if (emptyText)
      emptyText.textContent =
        auditBucket === 'account'
          ? 'No bookmarks in this Google account bucket.'
          : 'No bookmarks on this device bucket.';
    const act = $('auditEmptyAction') as HTMLElement | null;
    const btn = $('auditEmptySwitch') as HTMLButtonElement | null;
    if (act && btn) {
      act.hidden = false;
      const other = auditBucket === 'account' ? 'device' : 'account';
      btn.textContent = 'Switch to ' + (other === 'account' ? 'Account' : 'Device') + ' →';
      btn.onclick = () => setAuditBucket(other as 'account' | 'device');
    }
    ($('auditHealth') as HTMLElement).hidden = true;
    ($('auditDomains') as HTMLElement).hidden = true;
    ($('auditFindings') as HTMLElement).hidden = true;
    const hint = $('auditHint') as HTMLElement | null;
    if (hint) hint.textContent = 'Empty bucket';
    return;
  } else {
    ($('auditEmpty') as HTMLElement).hidden = true;
  }
  ($('auditEmpty') as HTMLElement).hidden = true;
  const summaryCard = $('auditHealth') as HTMLElement;
  summaryCard.hidden = false;
  ($('auditSummary') as HTMLElement).textContent = audit.summary;
  const stats = $('auditStats') as HTMLElement;
  const worstKind = (audit.findings || []).slice().sort((a, b) => {
    const sev = { high: 3, medium: 2, low: 1 } as Record<string, number>;
    return sev[b.severity] - sev[a.severity] || b.count - a.count;
  })[0];
  const mkStat = (val: string, lab: string, kind: string): string => {
    const isWorst = worstKind && worstKind.kind === kind;
    return `<div class="stat${isWorst ? ' is-worst' : ''}"><b>${val}</b><span>${lab}${isWorst ? ' ⚠' : ''}</span></div>`;
  };
  stats.innerHTML =
    mkStat(String(audit.totals.bookmarks), 'bookmarks', '') +
    mkStat(String(audit.totals.folders), 'folders', '') +
    mkStat(String(audit.totals.avgPerFolder), 'avg / folder', '') +
    mkStat(String(audit.totals.duplicateBookmarks), 'dupeats', 'duplicates') +
    mkStat(String(audit.totals.emptyFolders), 'empty folders', 'empty_folders') +
    mkStat(formatDate(audit.totals.oldestAdded), 'oldest', '');
  const hint = $('auditHint') as HTMLElement | null;
  if (hint)
    hint.textContent = audit.totals.bookmarks + ' bookmarks · ' + audit.totals.folders + ' folders';
  const status = $('auditStatus') as HTMLElement | null;
  if (status)
    status.textContent =
      'Scanned ' +
      new Date(audit.scannedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) +
      ' · ' +
      audit.bucket;
  // Domains — clickable to filter Browse by domain.
  const domainsWrap = $('auditDomains') as HTMLElement;
  const domainList = $('auditDomainList') as HTMLElement;
  domainList.innerHTML = '';
  if (audit.domains && audit.domains.length) {
    domainsWrap.hidden = false;
    const max = audit.domains[0].count || 1;
    audit.domains.forEach((d) => {
      const row = document.createElement('div');
      row.className = 'domain-row';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = d.domain;
      btn.title = 'Filter Browse by ' + d.domain;
      btn.addEventListener('click', () => {
        const search = $('treeSearch') as HTMLInputElement | null;
        if (search) {
          search.value = d.domain;
          search.dispatchEvent(new Event('input'));
        }
        document.querySelector('#browseSection')?.scrollIntoView({ behavior: 'smooth' });
      });
      const bar = document.createElement('span');
      bar.className = 'domain-bar';
      const fill = document.createElement('i');
      fill.style.width = Math.round((d.count / max) * 100) + '%';
      bar.appendChild(fill);
      const meta = document.createElement('span');
      meta.textContent = d.count + ' · ' + d.pct + '%';
      meta.className = 'muted';
      row.appendChild(btn);
      row.appendChild(bar);
      row.appendChild(meta);
      domainList.appendChild(row);
    });
  } else {
    domainsWrap.hidden = true;
  }
  renderFindings(audit);
}

// Render findings list with per-item review checkboxes for direct cleanup.
// Shows every finding from the audit; each card collapses independently.
function renderFindings(audit: BookmarkAudit): void {
  const wrap = $('auditFindings') as HTMLElement;
  wrap.innerHTML = '';
  if (!audit.findings || audit.findings.length === 0) {
    wrap.hidden = false;
    const empty = document.createElement('div');
    empty.className = 'audit-empty';
    empty.textContent = 'No issues — your collection is in good shape.';
    wrap.appendChild(empty);
    return;
  }
  wrap.hidden = false;
  // Sorted by severity then count for scannability.
  const sorted = [...audit.findings].sort((a, b) => {
    const sev = { high: 3, medium: 2, low: 1 } as Record<string, number>;
    return sev[b.severity] - sev[a.severity] || b.count - a.count;
  });
  sorted.forEach((f) => {
    // Needs-a-title is interactive even on legacy audits with empty sampleOps.
    const isManualOnly = (!f.sampleOps || f.sampleOps.length === 0) && f.kind !== 'untitled';
    const card = document.createElement('article');
    card.className = 'finding' + (auditCollapsed.has(f.kind) ? ' is-collapsed' : '');
    card.dataset.kind = f.kind;
    const head = document.createElement('div');
    head.className = 'finding-head';
    const title = document.createElement('span');
    title.className = 'finding-title';
    title.textContent = f.title;
    const badge = document.createElement('span');
    badge.className = 'finding-count sev-' + f.severity;
    // Duplicates count extras; show groups too so badge matches review cards.
    badge.textContent =
      f.kind === 'duplicates' && f.groupCount
        ? f.groupCount + ' groups · ' + f.count
        : String(f.count);
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'finding-toggle';
    toggle.textContent = auditCollapsed.has(f.kind) ? '▸' : '▾';
    toggle.title = auditCollapsed.has(f.kind) ? 'Expand' : 'Collapse';
    toggle.setAttribute(
      'aria-label',
      (auditCollapsed.has(f.kind) ? 'Expand ' : 'Collapse ') + f.title,
    );
    toggle.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleFindingCollapsed(f.kind);
    });
    head.appendChild(title);
    head.appendChild(badge);
    if (isManualOnly) {
      const manual = document.createElement('span');
      manual.className = 'finding-manual';
      manual.textContent = '🔒 manual';
      manual.title = 'No safe batch operation — manual review required';
      head.appendChild(manual);
    }
    head.appendChild(toggle);
    head.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('button')) return;
      toggleFindingCollapsed(f.kind);
    });
    card.appendChild(head);
    const body = document.createElement('div');
    body.className = 'finding-body';
    const desc = document.createElement('p');
    desc.className = 'finding-desc';
    desc.textContent = f.description;
    body.appendChild(desc);
    // Duplicates get grouped keep/delete; empty/broken/stale/tracking/untitled keep rich lists; others get per-item checkboxes.
    if (f.kind === 'duplicates') {
      appendDuplicateControls(body, f);
    } else if (f.kind === 'empty_folders') {
      appendEmptyFolderControls(body, f);
    } else if (f.kind === 'broken') {
      appendBrokenControls(body, f);
    } else if (f.kind === 'stale') {
      appendStaleControls(body, f);
    } else if (f.kind === 'tracking') {
      appendTrackingControls(body, f);
    } else if (f.kind === 'untitled') {
      appendUntitledControls(body, f);
    } else {
      appendGenericFindingControls(body, f);
    }
    card.appendChild(body);
    wrap.appendChild(card);
  });
}

// Label for the active audit bucket as shown in the hint row.
function auditBucketLabel(b: 'all' | 'account' | 'device'): string {
  if (b === 'all') return 'All — both buckets';
  if (b === 'account') return 'Account (synced)';
  return 'Device (local)';
}

// Sync audit bucket segmented control and hint.
function syncAuditBucketUI(): void {
  const btns = Array.from(document.querySelectorAll<HTMLButtonElement>('#auditSection .seg-btn'));
  btns.forEach((b) => {
    const active = b.dataset.bucket === auditBucket;
    b.classList.toggle('is-active', active);
    b.setAttribute('aria-selected', String(active));
  });
  const hint = $('auditBucketHint') as HTMLElement | null;
  if (hint) hint.textContent = auditBucketLabel(auditBucket);
}

// Change audit bucket; auto re-runs when an audit already exists.
function setAuditBucket(next: 'all' | 'account' | 'device'): void {
  if (auditBucket === next) return;
  auditBucket = next;
  syncAuditBucketUI();
  if (hasAuditedOnce) {
    // Scope subsequent audit to the newly picked bucket.
    handleRunAudit();
  }
}

// Label for the active chat bucket as shown in the hint row.
// Chat stays in its selected bucket until the user switches; history is kept.
function bucketLabel(b: 'all' | 'account' | 'device'): string {
  if (b === 'all') return 'All — both buckets';
  if (b === 'account') return 'Account (synced)';
  return 'Device (local)';
}

// Sync unified bucket segmented control and hint (browse + chat share one bucket).
function syncUnifiedBucketUI(): void {
  const btns = Array.from(document.querySelectorAll<HTMLButtonElement>('#browseSection .seg-btn'));
  btns.forEach((b) => {
    const active = b.dataset.filter === bucketFilter;
    b.classList.toggle('is-active', active);
    b.setAttribute('aria-selected', String(active));
  });
  const hint = $('bucketHint') as HTMLElement | null;
  if (hint) hint.textContent = bucketLabel(bucketFilter);
  const chatHint = $('chatHint') as HTMLElement | null;
  if (chatHint && lastTree) {
    const snap = buildChatSnapshot();
    const dup = snap.duplicateInfo ? snap.duplicateInfo.totalGroups : 0;
    chatHint.textContent = bucketLabel(bucketFilter) + (dup ? ` · ${dup} duplicate groups` : '');
  }
}

// Currently open bucket tooltip trigger; tracks aria-expanded and focus return.
let bucketTooltipTrigger: HTMLButtonElement | null = null;

// Position the bucket tooltip below the trigger, clamped to the panel viewport.
function positionBucketTooltip(trigger: HTMLButtonElement): void {
  const tip = $('bucketTooltip') as HTMLElement | null;
  if (!tip) return;
  // Make visible for measurement without flashing on screen.
  tip.hidden = false;
  tip.style.visibility = 'hidden';
  const rect = trigger.getBoundingClientRect();
  tip.style.left = '0px';
  tip.style.top = '0px';
  const tipRect = tip.getBoundingClientRect();
  const gap = 6;
  let left = rect.right - tipRect.width;
  const panel = document.querySelector('.panel') as HTMLElement | null;
  const panelRect: { left: number; right: number; top: number } = panel
    ? panel.getBoundingClientRect()
    : { left: 0, right: window.innerWidth, top: 0 };
  // Clamp inside the panel so the tooltip never overflows the side panel.
  if (left < panelRect.left + 8) left = panelRect.left + 8;
  if (left + tipRect.width > panelRect.right - 8) left = panelRect.right - 8 - tipRect.width;
  const top = rect.bottom + gap;
  const maxTop = window.innerHeight - tipRect.height - 8;
  tip.style.left = left + 'px';
  tip.style.top = Math.min(top, Math.max(panelRect.top + 8, maxTop)) + 'px';
  tip.style.visibility = '';
}

// Show the bucket tooltip near the trigger and mark the trigger as expanded.
function showBucketTooltip(trigger: HTMLButtonElement): void {
  const tip = $('bucketTooltip') as HTMLElement | null;
  if (!tip) return;
  // Close any prior trigger state so only one tooltip is open at a time.
  document
    .querySelectorAll<HTMLButtonElement>('.bucket-info-btn[aria-expanded="true"]')
    .forEach((b) => {
      if (b !== trigger) b.setAttribute('aria-expanded', 'false');
    });
  bucketTooltipTrigger = trigger;
  tip.hidden = false;
  trigger.setAttribute('aria-expanded', 'true');
  positionBucketTooltip(trigger);
}

// Hide the bucket tooltip and reset the trigger state.
function hideBucketTooltip(): void {
  const tip = $('bucketTooltip') as HTMLElement | null;
  if (!tip) return;
  tip.hidden = true;
  document
    .querySelectorAll<HTMLButtonElement>('.bucket-info-btn[aria-expanded="true"]')
    .forEach((b) => b.setAttribute('aria-expanded', 'false'));
  bucketTooltipTrigger = null;
}

// Toggle the bucket tooltip when its ⓘ icon is clicked.
function toggleBucketTooltip(trigger: HTMLButtonElement): void {
  const tip = $('bucketTooltip') as HTMLElement | null;
  if (!tip) return;
  if (!tip.hidden && bucketTooltipTrigger === trigger) {
    hideBucketTooltip();
    return;
  }
  showBucketTooltip(trigger);
}

// Bind ⓘ icon buttons — click toggles tooltip, outside/Esc closes, hover/focus peeks.
function bindBucketInfo(): void {
  const btns = Array.from(document.querySelectorAll<HTMLButtonElement>('.bucket-info-btn'));
  if (!btns.length) return;
  btns.forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleBucketTooltip(btn);
    });
    btn.addEventListener('mouseenter', () => {
      if (!document.querySelector('.bucket-tooltip:not([hidden])')) showBucketTooltip(btn);
    });
    btn.addEventListener('mouseleave', () => {
      // Hover peek only — click-opened tooltips stay until explicitly closed.
      if (bucketTooltipTrigger === btn && !btn.getAttribute('aria-expanded')) hideBucketTooltip();
    });
    btn.addEventListener('focus', () => {
      if (!document.querySelector('.bucket-tooltip:not([hidden])')) showBucketTooltip(btn);
    });
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        hideBucketTooltip();
        btn.focus();
      }
    });
  });
  // Click outside the tooltip or buttons dismisses it.
  document.addEventListener('click', (e) => {
    const tip = $('bucketTooltip') as HTMLElement | null;
    if (!tip || tip.hidden) return;
    const target = e.target as HTMLElement;
    if (target.closest && target.closest('.bucket-tooltip, .bucket-info-btn')) return;
    hideBucketTooltip();
  });
  // Esc closes from anywhere while the tooltip is open.
  document.addEventListener('keydown', (e) => {
    const tip = $('bucketTooltip') as HTMLElement | null;
    if (e.key === 'Escape' && tip && !tip.hidden) {
      hideBucketTooltip();
      if (bucketTooltipTrigger) bucketTooltipTrigger.focus();
    }
  });
}

// Global unified bucket setter for empty states (switch to All).
function setUnifiedBucket(next: 'all' | 'account' | 'device'): void {
  // Delegate to the same logic as setBucket in bind() via DOM refresh.
  bucketFilter = next;
  // Update tree rendering + chat snapshot + hints/suggestions.
  renderBookmarkTree();
  syncUnifiedBucketUI();
  chatNearBottom = true;
  renderChatSuggestions();
  const snap = buildChatSnapshot();
  const chatHint = $('chatHint') as HTMLElement | null;
  if (chatHint) {
    const dup = snap.duplicateInfo ? snap.duplicateInfo.totalGroups : 0;
    chatHint.textContent = bucketLabel(next) + (dup ? ` · ${dup} duplicate groups` : '');
  }
  const hint = $('bucketHint') as HTMLElement | null;
  if (hint) {
    hint.textContent =
      next === 'all'
        ? 'All — show both buckets'
        : next === 'account'
          ? 'Account (synced)'
          : 'Device (local)';
  }
  // Sync segmented control state if bound.
  document.querySelectorAll<HTMLButtonElement>('#browseSection .seg-btn').forEach((b) => {
    const active = b.dataset.filter === next;
    b.classList.toggle('is-active', active);
    b.setAttribute('aria-selected', String(active));
  });
}

// Run the deterministic audit on the current tree (client-side, instant).
function runAuditFromTree(tree: ChromeBookmarkNode[]): void {
  if (!tree || tree.length === 0) {
    const err = $('auditError') as HTMLElement | null;
    if (err)
      err.textContent =
        'No bookmark tree loaded — reload the extension and grant bookmarks permission.';
    setAuditBusy(false);
    return;
  }
  const err = $('auditError') as HTMLElement | null;
  if (err) err.textContent = '';
  setAuditBusy(true);
  try {
    // analyzeTree scopes internally; passing the full tree avoids double-scoping,
    // which would mis-split an already-scoped single-bucket tree (device looks empty).
    const audit = analyzeTree(tree, Date.now(), auditBucket);
    // Surface an explicit empty-bucket message when the device side is genuinely empty.
    if (audit.totals.bookmarks === 0 && auditBucket !== 'all') {
      const hint = $('auditStatus') as HTMLElement | null;
      if (hint)
        hint.textContent =
          auditBucket === 'account'
            ? 'No bookmarks in this bucket.'
            : 'No bookmarks on this device bucket.';
    }
    renderAudit(audit);
  } catch (e) {
    if (err) err.textContent = 'Analysis failed: ' + (e as Error).message;
    setAuditBusy(false);
  }
}

// Run audit — prefers background for freshness, falls back to local tree, scoped to bucket.
function handleRunAudit(): void {
  const err = $('auditError') as HTMLElement | null;
  if (err) err.textContent = '';
  setAuditBusy(true);
  // Try background first so the audit sees the freshest chrome.bookmarks tree.
  send({ type: 'RUN_AUDIT', bucket: auditBucket })
    .then((r: PanelResponse) => {
      if (r.ok && r.audit) {
        renderAudit(r.audit as BookmarkAudit);
        return;
      }
      if (r.error === 'unknown message') {
        // Stale background — audit the already-loaded tree directly.
        if (!lastTree || lastTree.length === 0) {
          directGetTree()
            .then((t) => {
              applyTree(t);
              runAuditFromTree(t);
            })
            .catch(() => {
              const e2 = $('auditError') as HTMLElement | null;
              if (e2) e2.textContent = 'Could not load tree for analysis.';
              setAuditBusy(false);
            });
        } else {
          runAuditFromTree(lastTree);
        }
        return;
      }
      if (err) err.textContent = r.error || 'Audit failed.';
      setAuditBusy(false);
    })
    .catch(() => {
      if (lastTree && lastTree.length) {
        runAuditFromTree(lastTree);
      } else {
        directGetTree()
          .then((t) => {
            applyTree(t);
            runAuditFromTree(t);
          })
          .catch(() => {
            if (err) err.textContent = 'Failed to load tree.';
            setAuditBusy(false);
          });
      }
    });
}

/* ---------- Capture helpers (verification now lives in the in-page toast) ---------- */

// Open the Options page; keeps settings out of the narrow side panel.
function openOptionsPage(): void {
  // chrome.runtime.openOptionsPage opens options.html declared in the manifest.
  chrome.runtime.openOptionsPage().catch(() => {});
}

// Show the top warning when no Muse Ember API key is stored; hides once a key is saved.
function refreshApiKeyWarning(): void {
  const banner = $('apiKeyWarning') as HTMLElement | null;
  if (!banner) return;
  // chrome.storage.local reads the local-only key; empty/whitespace means not configured.
  chrome.storage.local.get([K.apiKey], (result: { [key: string]: unknown }) => {
    if (chrome.runtime.lastError) return;
    const key = result && typeof result[K.apiKey] === 'string' ? (result[K.apiKey] as string) : '';
    banner.hidden = key.trim().length > 0;
  });
}

// Keyboard + roving-focus navigation for the tree (WAI-ARIA tree pattern).
function handleTreeKeydown(e: KeyboardEvent): void {
  const target = e.target as HTMLElement;
  if (!target.closest || !target.closest('#bookmarkTree')) return;
  // Ignore keys inside buttons/inputs inside the tree.
  if (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'BUTTON') {
    // Still allow Esc and typing context to pass through.
    if (e.key !== 'Escape') return;
  }
  const current = target.closest('[role="treeitem"]') as HTMLElement | null;
  const items = getVisibleTreeItems();
  if (!current || items.length === 0) return;
  const idx = items.indexOf(current);
  if (e.key === 'ArrowDown' && idx < items.length - 1) {
    e.preventDefault();
    items[idx + 1].focus();
  } else if (e.key === 'ArrowUp' && idx > 0) {
    e.preventDefault();
    items[idx - 1].focus();
  } else if (e.key === 'Home') {
    e.preventDefault();
    items[0].focus();
  } else if (e.key === 'End') {
    e.preventDefault();
    items[items.length - 1].focus();
  } else if (e.key === 'ArrowRight') {
    // Expand if folder, else focus first child.
    e.preventDefault();
    const folderId = current.getAttribute('data-tree-id');
    if (folderId && isFolderNode(findNode(lastTree, folderId) || ({} as ChromeBookmarkNode))) {
      if (!expandedFolders.has(folderId)) {
        expandedFolders.add(folderId);
        // Restore focus after re-render.
        renderBookmarkTree();
        const el = $('bookmarkTree').querySelector(
          '[data-tree-id="' + folderId + '"]',
        ) as HTMLElement | null;
        if (el) el.focus();
        return;
      }
      const next = items[idx + 1];
      if (next) next.focus();
    }
  } else if (e.key === 'ArrowLeft') {
    e.preventDefault();
    const folderId = current.getAttribute('data-tree-id');
    if (folderId && expandedFolders.has(folderId)) {
      expandedFolders.delete(folderId);
      renderBookmarkTree();
      const el = $('bookmarkTree').querySelector(
        '[data-tree-id="' + folderId + '"]',
      ) as HTMLElement | null;
      if (el) el.focus();
      return;
    }
    // Focus parent folder.
    if (folderId) {
      const parentId = findParentId(lastTree, folderId);
      if (parentId) {
        const el = $('bookmarkTree').querySelector(
          '[data-tree-id="' + parentId + '"]',
        ) as HTMLElement | null;
        if (el) el.focus();
      }
    }
  }
}

// Sync the chat toggle badge with pending plan state.
function syncChatPendingBadge(): void {
  const btn = $('toggleChatBtn') as HTMLButtonElement | null;
  const dot = $('chatPendingDot') as HTMLElement | null;
  if (!btn) return;
  const hasPending = pendingChatPlan != null && (pendingChatPlan.actions?.length ?? 0) > 0;
  if (dot) dot.hidden = !hasPending;
  btn.classList.toggle('has-pending', hasPending);
  if (hasPending) {
    btn.title = `Chat — ${pendingChatPlan!.actions!.length} pending action(s), review in chat`;
  } else {
    btn.title = 'Toggle Bookmark chat overlay';
  }
}

// Trap focus inside chat overlay when open, cycling through focusable controls.
function trapOverlayFocus(e: KeyboardEvent, overlay: HTMLElement): void {
  if (e.key !== 'Tab') return;
  const focusables = overlay.querySelectorAll<HTMLElement>(
    'button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
  );
  const visible = Array.from(focusables).filter(
    (el) => el.offsetParent !== null || el === document.activeElement,
  );
  if (visible.length === 0) return;
  const first = visible[0];
  const last = visible[visible.length - 1];
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

// Toggle bookmark chat overlay on/off; dims tree, inerts it, traps focus inside chat.
// When open, also covers the "Bookmark active tab" / "Settings" row and hint below
// the tree (is-chat-open hides them) so the chat overlay gets their vertical space.
function toggleChatOverlay(force?: boolean): void {
  const overlay = $('chatOverlay') as HTMLElement | null;
  const toggle = $('toggleChatBtn') as HTMLButtonElement | null;
  const treeWrap = document.querySelector('.tree-wrap') as HTMLElement | null;
  // Browse body hosts the expanded-chat class that covers the bottom actions/hints.
  const browseBody = document.querySelector('.browse-body') as HTMLElement | null;
  const tree = $('bookmarkTree') as HTMLElement | null;
  if (!overlay) return;
  const willOpen = typeof force === 'boolean' ? force : overlay.hidden;
  overlay.hidden = !willOpen;
  if (treeWrap) treeWrap.classList.toggle('is-overlay-open', willOpen);
  if (browseBody) browseBody.classList.toggle('is-chat-open', willOpen);
  if (toggle) toggle.setAttribute('aria-expanded', String(willOpen));
  if (tree) {
    // Inert + hide from AT while overlay covers the tree.
    (tree as unknown as { inert: boolean }).inert = willOpen;
    tree.setAttribute('aria-hidden', String(willOpen));
  }
  if (willOpen) {
    scrollChatToBottom(false);
    renderChatSuggestions();
    syncChatPendingBadge();
    const input = $('chatInput') as HTMLTextAreaElement | null;
    if (input) window.setTimeout(() => input.focus(), 0);
    document.addEventListener('keydown', handleOverlayGlobalKeydown);
  } else {
    document.removeEventListener('keydown', handleOverlayGlobalKeydown);
    // Return focus without scrolling so it cannot fight a locate scroll.
    if (toggle) toggle.focus({ preventScroll: true });
  }
}

// Global Esc and focus-trap delegated handler while overlay is open.
function handleOverlayGlobalKeydown(e: KeyboardEvent): void {
  const overlay = $('chatOverlay') as HTMLElement | null;
  if (!overlay || overlay.hidden) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    toggleChatOverlay(false);
  } else if (e.key === 'Tab') {
    trapOverlayFocus(e, overlay);
  }
}

// Detect macOS via userAgentData / navigator.platform / userAgent to pick the shortcut label.
function getCaptureShortcutLabel(): string {
  const ua = navigator.userAgent || '';
  const data = navigator as unknown as { userAgentData?: { platform?: string } };
  const platform = data.userAgentData?.platform || navigator.platform || '';
  const isMac = /mac/i.test(platform) || /mac|iphone|ipad/i.test(ua);
  return isMac ? 'Cmd+Shift+S' : 'Ctrl+Shift+S';
}

// Update the visible hint to show Cmd vs Ctrl for the current OS.
function updateCaptureShortcutHint(): void {
  const label = getCaptureShortcutLabel();
  document.querySelectorAll('.capture-shortcut-label').forEach((el) => {
    (el as HTMLElement).textContent = label;
  });
}

// Wire all buttons to background calls; verification lives in the in-page toast.
function bind(): void {
  updateCaptureShortcutHint();
  ($('openSettingsBtn') as HTMLButtonElement).addEventListener('click', openOptionsPage);
  // API-key warning button opens the Options page to save a key.
  $('apiKeyWarningBtn').addEventListener('click', openOptionsPage);
  // Recheck the warning when the panel regains focus (e.g. after saving in Options).
  window.addEventListener('focus', refreshApiKeyWarning);
  const toggleBtn = $('toggleChatBtn') as HTMLButtonElement | null;
  if (toggleBtn) toggleBtn.addEventListener('click', () => toggleChatOverlay());
  const closeBtn = $('closeChatBtn') as HTMLButtonElement | null;
  if (closeBtn) closeBtn.addEventListener('click', () => toggleChatOverlay(false));
  const chatOverlayEl = $('chatOverlay') as HTMLElement | null;
  if (chatOverlayEl)
    chatOverlayEl.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Escape') toggleChatOverlay(false);
    });
  // Capture the active tab via the background; shows progress and surfaces failures.
  ($('captureBtn') as HTMLButtonElement).addEventListener('click', () => {
    const btn = $('captureBtn') as HTMLButtonElement;
    $('captureError').textContent = '';
    btn.disabled = true;
    btn.textContent = '📸 Capturing…';
    send({ type: 'CAPTURE' })
      .then((r: PanelResponse) => {
        if (r.ok) {
          // Expand the target folder so the new bookmark is visible in the tree.
          if (r.pending && r.pending.targetParentId) {
            expandedFolders.add(r.pending.targetParentId);
            let pid = findParentId(lastTree, r.pending.targetParentId);
            while (pid && pid !== '0') {
              expandedFolders.add(pid);
              pid = findParentId(lastTree, pid);
            }
          }
          // Duplicate toast shows only on the page (verify_overlay); side panel stays silent to avoid double toast.
          refreshTree();
        } else $('captureError').textContent = r.error || 'capture failed';
      })
      // send() rejects when the background is unreachable; surface it instead of silence.
      .catch((e: Error) => {
        $('captureError').textContent = e.message || 'capture failed';
      })
      .finally(() => {
        btn.disabled = false;
        btn.textContent = '🔖 Bookmark active tab';
      });
  });
  // --- Hierarchy browser bindings ---
  const refreshBtn = $('refreshTreeBtn') as HTMLButtonElement | null;
  if (refreshBtn) {
    const btn = refreshBtn;
    // Spin + disable while the tree reloads so a manual refresh shows visible feedback
    // even when bookmarks are unchanged (identical re-render otherwise looks like a no-op);
    // "No changes." is shown next to the button when the tree matches.
    btn.addEventListener('click', () => {
      if (btn.disabled) return;
      btn.disabled = true;
      btn.classList.add('is-refreshing');
      btn.setAttribute('aria-busy', 'true');
      btn.title = 'Refreshing…';
      void refreshTree(true).finally(() => {
        btn.disabled = false;
        btn.classList.remove('is-refreshing');
        btn.removeAttribute('aria-busy');
        btn.title = 'Reload bookmark tree';
      });
    });
  }
  const expandBtn = $('expandAllBtn') as HTMLButtonElement | null;
  if (expandBtn) expandBtn.addEventListener('click', expandAllFolders);
  const collapseBtn = $('collapseAllBtn') as HTMLButtonElement | null;
  if (collapseBtn) collapseBtn.addEventListener('click', collapseAllFolders);
  const search = $('treeSearch') as HTMLInputElement | null;
  const clearSearchBtn = $('clearSearchBtn') as HTMLButtonElement | null;
  if (search)
    search.addEventListener('input', () => {
      const next = (search.value || '').trim();
      // Snapshot pre-filter expansion once, restore when filter clears.
      if (next && !preFilterExpanded) {
        preFilterExpanded = new Set(expandedFolders);
      }
      if (!next && preFilterExpanded) {
        expandedFolders.clear();
        preFilterExpanded.forEach((id: string) => expandedFolders.add(id));
        preFilterExpanded = null;
      }
      treeFilter = next;
      // During filtering, derive expansion from matches without polluting expandedFolders.
      // We expand by touching the set temporarily only while filtering is active is handled in render.
      // For immediate visibility, temporarily add matching ancestors.
      if (treeFilter) {
        const walk = (n: ChromeBookmarkNode): void => {
          if (treeFilter && subtreeMatches(n, treeFilter) && isFolderNode(n) && n.id !== '0')
            expandedFolders.add(n.id);
          (n.children || []).forEach(walk);
        };
        (lastTree || []).forEach(walk);
      }
      renderBookmarkTree();
    });
  if (search)
    search.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        search.value = '';
        treeFilter = '';
        if (preFilterExpanded) {
          expandedFolders.clear();
          preFilterExpanded.forEach((id: string) => expandedFolders.add(id));
          preFilterExpanded = null;
        }
        renderBookmarkTree();
      }
    });
  if (clearSearchBtn)
    clearSearchBtn.addEventListener('click', () => {
      if (!search) return;
      search.value = '';
      treeFilter = '';
      if (preFilterExpanded) {
        expandedFolders.clear();
        preFilterExpanded.forEach((id: string) => expandedFolders.add(id));
        preFilterExpanded = null;
      }
      renderBookmarkTree();
      search.focus();
    });
  // Segmented bucket control (replaces dropdown) — browse scope only.
  const segBtns = Array.from(
    document.querySelectorAll<HTMLButtonElement>('#browseSection .seg-btn'),
  );
  const setBucket = (filter: 'all' | 'account' | 'device'): void => {
    if (bucketFilter === filter) {
      renderBookmarkTree();
      return;
    }
    const prev = bucketFilter;
    bucketFilter = filter;
    segBtns.forEach((b: HTMLButtonElement) => {
      const active = b.dataset.filter === filter;
      b.classList.toggle('is-active', active);
      b.setAttribute('aria-selected', String(active));
    });
    const hint = $('bucketHint') as HTMLElement | null;
    if (hint) {
      hint.textContent =
        filter === 'all'
          ? 'All — show both buckets'
          : filter === 'account'
            ? 'Account (synced)'
            : 'Device (local)';
    }
    renderBookmarkTree();
    // Unified bucket: also refresh chat snapshot/hints/suggestions for same bucket.
    syncUnifiedBucketUI();
    chatNearBottom = true;
    renderChatSuggestions();
    const snap = buildChatSnapshot();
    const chatHint = $('chatHint') as HTMLElement | null;
    if (chatHint) {
      const dup = snap.duplicateInfo ? snap.duplicateInfo.totalGroups : 0;
      chatHint.textContent = bucketLabel(bucketFilter) + (dup ? ` · ${dup} duplicate groups` : '');
    }
    if (snap.bookmarks.length === 0 && bucketFilter !== 'all') {
      const bucketHintEl = $('bucketHint') as HTMLElement | null;
      if (bucketHintEl) {
        bucketHintEl.textContent =
          bucketFilter === 'account'
            ? 'Account (synced) — no bookmarks in this bucket'
            : 'Device (local) — no bookmarks in this bucket';
      }
    }
    if (prev) {
      const prevLabel = prev === 'all' ? 'All' : prev === 'account' ? 'Account' : 'Device';
      const nextLabel = filter === 'all' ? 'All' : filter === 'account' ? 'Account' : 'Device';
      appendChatBanner(
        `Switched to ${nextLabel} — prior replies were scoped to ${prevLabel}. New answers will use ${nextLabel} only.`,
      );
    }
  };
  segBtns.forEach((b: HTMLButtonElement) =>
    b.addEventListener('click', () => setBucket(b.dataset.filter as 'all' | 'account' | 'device')),
  );
  // Sync browse bucket UI to the default (device) on first load.
  setBucket(bucketFilter);
  // Audit bucket segmented control — scopes analysis to all/account/device.
  const auditSegBtns = Array.from(
    document.querySelectorAll<HTMLButtonElement>('#auditSection .seg-btn'),
  );
  auditSegBtns.forEach((b) =>
    b.addEventListener('click', () =>
      setAuditBucket(b.dataset.bucket as 'all' | 'account' | 'device'),
    ),
  );
  syncAuditBucketUI();
  // Merged browse+chat: single bucket control drives both tree and chat snapshot.
  syncUnifiedBucketUI();
  // Bucket ⓘ icons — click toggles the shared why-2-buckets tooltip.
  bindBucketInfo();
  // Tree keyboard navigation.
  const treeEl = $('bookmarkTree') as HTMLElement | null;
  if (treeEl) treeEl.addEventListener('keydown', handleTreeKeydown);
  // Undo toast: ✕ dismisses it now; otherwise it auto-hides after 15s.
  const toastCloseBtn = $('toastCloseBtn') as HTMLButtonElement | null;
  if (toastCloseBtn) toastCloseBtn.addEventListener('click', hideToast);
  // Dialogs: create-folder + delete-confirm.
  const createForm = $('createFolderForm') as HTMLFormElement | null;
  const createCancel = $('createFolderCancel') as HTMLButtonElement | null;
  if (createForm)
    createForm.addEventListener('submit', (e: Event) => {
      e.preventDefault();
      confirmCreateFolder();
    });
  if (createCancel) createCancel.addEventListener('click', closeCreateFolderDialog);
  const deleteCancel = $('deleteCancel') as HTMLButtonElement | null;
  const deleteConfirm = $('deleteConfirm') as HTMLButtonElement | null;
  if (deleteCancel) deleteCancel.addEventListener('click', closeDeleteDialog);
  if (deleteConfirm) deleteConfirm.addEventListener('click', confirmDelete);
  // Clicking the backdrop (the <dialog> itself) dismisses both dialogs.
  const createDlg = $('createFolderDialog') as HTMLDialogElement | null;
  const deleteDlg = $('deleteDialog') as HTMLDialogElement | null;
  if (createDlg)
    createDlg.addEventListener('click', (e: MouseEvent) => {
      if (e.target === createDlg) closeCreateFolderDialog();
    });
  if (deleteDlg)
    deleteDlg.addEventListener('click', (e: MouseEvent) => {
      if (e.target === deleteDlg) closeDeleteDialog();
    });
  // Keep pending state in sync when the user closes with Esc or backdrop.
  if (createDlg)
    createDlg.addEventListener('close', () => {
      pendingCreateParentId = null;
    });
  if (deleteDlg)
    deleteDlg.addEventListener('close', () => {
      pendingDeleteNode = null;
    });
  // Duplicate confirm: Back cancels, Apply deletes reviewed copies.
  const dupCancel = $('dupConfirmCancel') as HTMLButtonElement | null;
  const dupApply = $('dupConfirmApply') as HTMLButtonElement | null;
  const dupDlg = $('duplicateConfirmDialog') as HTMLDialogElement | null;
  if (dupCancel) dupCancel.addEventListener('click', closeDupConfirm);
  if (dupApply) dupApply.addEventListener('click', confirmDupApply);
  if (dupDlg)
    dupDlg.addEventListener('click', (e: MouseEvent) => {
      if (e.target === dupDlg) closeDupConfirm();
    });
  if (dupDlg)
    dupDlg.addEventListener('close', () => {
      pendingDupPlan = null;
    });
  // Rename dialog: submit commits, cancel/backdrop/Esc closes.
  const renameForm = $('renameForm') as HTMLFormElement | null;
  const renameCancel = $('renameCancel') as HTMLButtonElement | null;
  const renameDlg = $('renameDialog') as HTMLDialogElement | null;
  if (renameForm)
    renameForm.addEventListener('submit', (e: Event) => {
      e.preventDefault();
      confirmRename();
    });
  if (renameCancel) renameCancel.addEventListener('click', closeRenameDialog);
  if (renameDlg)
    renameDlg.addEventListener('click', (e: MouseEvent) => {
      if (e.target === renameDlg) closeRenameDialog();
    });
  if (renameDlg)
    renameDlg.addEventListener('close', () => {
      pendingRenameNode = null;
    });
  // Kebab menu: arrow-key navigation inside the dropdown.
  const nodeMenuEl = $('nodeMenu') as HTMLElement | null;
  if (nodeMenuEl)
    nodeMenuEl.addEventListener('keydown', (e: KeyboardEvent) => {
      const items = Array.from(nodeMenuEl.querySelectorAll<HTMLButtonElement>('.node-menu-item'));
      const idx = items.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === 'ArrowDown' && idx >= 0) {
        e.preventDefault();
        items[(idx + 1) % items.length].focus();
      } else if (e.key === 'ArrowUp' && idx >= 0) {
        e.preventDefault();
        items[(idx - 1 + items.length) % items.length].focus();
      } else if (e.key === 'Home' && items.length) {
        e.preventDefault();
        items[0].focus();
      } else if (e.key === 'End' && items.length) {
        e.preventDefault();
        items[items.length - 1].focus();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closeNodeMenu();
      }
    });
  // Close the kebab menu when the tree scrolls so it never detaches from its row.
  if (treeEl)
    treeEl.addEventListener(
      'scroll',
      () => {
        closeNodeMenu(false);
      },
      { passive: true },
    );
  // --- Bookmark chat bindings (rich chat: export, jump, autosize, offline) ---
  const chatForm = $('chatForm') as HTMLFormElement | null;
  const chatInput = $('chatInput') as HTMLTextAreaElement | null;
  const chatClearBtn = $('chatClearBtn') as HTMLButtonElement | null;
  const chatApplyBtn = $('chatApplyBtn') as HTMLButtonElement | null;
  const chatDiscardBtn = $('chatDiscardBtn') as HTMLButtonElement | null;
  const chatLogEl = $('chatLog') as HTMLElement | null;
  const jumpBtn = $('chatJumpBottom') as HTMLButtonElement | null;
  if (chatForm)
    chatForm.addEventListener('submit', (e: Event) => {
      e.preventDefault();
      if (!chatInput) return;
      const text = chatInput.value.trim();
      if (!text) return;
      submitChatMessage(text);
    });
  if (chatInput) {
    chatInput.addEventListener('input', () => {
      autoGrowChatInput(chatInput);
      updateChatInputState();
    });
    chatInput.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        const text = (chatInput.value || '').trim();
        if (text) submitChatMessage(text);
      }
    });
    autoGrowChatInput(chatInput);
    updateChatInputState();
  }
  if (chatClearBtn)
    chatClearBtn.addEventListener('click', () => {
      chatHistory = [];
      const log = $('chatLog') as HTMLElement | null;
      if (log) log.innerHTML = '';
      hideChatPending();
      $('chatError').textContent = '';
      $('chatApplyError').textContent = '';
      chatOffline = false;
      renderChatEmpty();
      renderChatSuggestions();
      updateChatInputState();
      if (chatInput) chatInput.focus();
    });
  if (chatLogEl) {
    chatLogEl.addEventListener('scroll', () => {
      chatNearBottom = isChatNearBottom();
      if (jumpBtn) jumpBtn.hidden = chatNearBottom;
    });
  }
  if (jumpBtn) jumpBtn.addEventListener('click', () => scrollChatToBottom(true));
  // Segmented arrow-key navigation (a11y) for unified bucket — mirrors audit pattern.
  segBtns.forEach((b: HTMLButtonElement, idx: number) => {
    b.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      const dir = e.key === 'ArrowRight' ? 1 : -1;
      const next = segBtns[(idx + dir + segBtns.length) % segBtns.length];
      if (next) {
        next.focus();
        (next as HTMLElement).click();
      }
    });
  });
  // Chips now render dynamically via renderChatSuggestions (duplicate-aware, bucket-scoped);
  // fallback direct listener kept for any static chip remnants during first paint.
  if (chatApplyBtn) chatApplyBtn.addEventListener('click', applyPendingChatPlan);
  if (chatDiscardBtn)
    chatDiscardBtn.addEventListener('click', () => {
      appendChatBubble('assistant', 'Discarded the proposed changes.');
      chatHistory.push({ role: 'assistant', content: 'Discarded the proposed changes.' });
      hideChatPending();
    });

  // --- Analyze & Cleanup bindings ---
  const runAuditBtn = $('runAuditBtn') as HTMLButtonElement | null;
  if (runAuditBtn) runAuditBtn.addEventListener('click', handleRunAudit);
  // Segmented arrow-key navigation (a11y) for audit buckets.
  auditSegBtns.forEach((b, idx) => {
    b.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      const dir = e.key === 'ArrowRight' ? 1 : -1;
      const next = auditSegBtns[(idx + dir + auditSegBtns.length) % auditSegBtns.length];
      if (next) {
        next.focus();
        (next as HTMLElement).click();
      }
    });
  });

  // Toast close.
  const toastClose = $('toastCloseBtn') as HTMLButtonElement | null;
  if (toastClose) toastClose.addEventListener('click', hideToast);
  // Move picker: dedicated close button.
  const moveClose = $('movePickerClose') as HTMLButtonElement | null;
  if (moveClose) moveClose.addEventListener('click', closeMovePicker);
  // Move picker scrim + outside-click + Escape (bound once, not per open).
  const scrim = $('movePickerScrim') as HTMLElement | null;
  if (scrim) scrim.addEventListener('click', closeMovePicker);
  document.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      const menu = $('nodeMenu') as HTMLElement | null;
      if (menu && !menu.hidden) {
        closeNodeMenu();
        return;
      }
      closeMovePicker();
    }
  });
  document.addEventListener(
    'click',
    (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      const picker = $('movePicker') as HTMLElement | null;
      if (picker && !picker.hidden) {
        if (!target.closest('#movePicker') && !target.closest('.kebab-btn')) closeMovePicker();
      }
      const menu = $('nodeMenu') as HTMLElement | null;
      if (menu && !menu.hidden) {
        if (!target.closest('#nodeMenu') && !target.closest('.kebab-btn')) closeNodeMenu(false);
      }
    },
    false,
  );
  // chrome.runtime.onMessage hears background tree-change pings.
  chrome.runtime.onMessage.addListener((msg: BackgroundNotification) => {
    if (msg && (msg.type === 'TREE_CHANGED' || msg.type === 'BOOKMARKS_CHANGED')) {
      // Any bookmark-tree mutation (manual or external) re-loads the hierarchy.
      refreshTree();
    }
    if (msg && msg.type === 'HIGHLIGHT_BOOKMARK' && msg.bookmarkId) {
      // chrome.runtime message from background "View more" — reveal without waiting for storage poll.
      queueHighlight(msg.bookmarkId);
    }
    // PENDING_UPDATED is ignored here; verification lives in the in-page toast.
  });
  // chrome.storage.onChanged watches the API key for the warning banner.
  chrome.storage.onChanged.addListener(
    (changes: { [key: string]: chrome.storage.StorageChange }, area: string) => {
      if (area === 'local' && changes[K.apiKey]) refreshApiKeyWarning();
      if (area === 'local' && changes[K.highlight]) {
        const next = changes[K.highlight].newValue as string | null | undefined;
        // chrome.storage change from background "View more" — reveal and let reveal clear it.
        if (typeof next === 'string' && next.length > 0) queueHighlight(next);
      }
    },
  );
}

// Initial load: fill hierarchy + empty chat, then enable the buttons.
refreshApiKeyWarning();
checkStoredHighlight();
refreshTree();
bind();
syncUnifiedBucketUI();
renderChatEmpty();
renderChatSuggestions();
updateChatInputState();
