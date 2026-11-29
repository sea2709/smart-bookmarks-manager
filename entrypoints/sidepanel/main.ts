/* Side-panel controller: hierarchy browser (1) + bookmark chat (2) + analyze (3) + organize/capture (4). */
import './style.css';
import { STORAGE_KEYS as K } from '../../lib/defaults';
import {
  analyzeTree,
  buildDuplicateInfo,
  buildRuleCleanupPlan,
  filterTreeByBucket,
  projectHealthAfterCleanup,
} from '../../lib/analysis';
import { planChatFallback, planCleanupFallback } from '../../lib/fallback';
import { $, send } from '../../lib/panel';

// Last previewed organize plan awaiting Apply; cleared after apply or empty preview.
let lastPlan: OrganizePlan | null = null;
// Last pending-verify ticket shown; kept for UI consistency.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
let cachedPending: PendingVerification | null = null;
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
// Defaults to account (synced) so Browse opens scoped to the Google account bucket.
let bucketFilter: 'all' | 'account' | 'device' = 'account';
// Dragged bookmark id during HTML5 drag-and-drop (folder drag uses same field for folder id).
let dragId: string | null = null;
// Type of dragged node ('bookmark' | 'folder') so dragover/drop can validate.
let dragType: 'bookmark' | 'folder' | null = null;
// True after first tree is applied; prevents re-seeding expanded set on later refreshes.
let hasInitializedTree = false;
// Snapshot of expandedFolders before filtering; restored when filter clears.
let preFilterExpanded: Set<string> | null = null;
// Timer id for auto-dismissing the undo toast.
let toastTimer: number | null = null;
// Pending create-folder parent id for the dialog flow.
let pendingCreateParentId: string | null = null;
// Pending delete snapshot for custom confirm flow.
let pendingDeleteNode: ChromeBookmarkNode | null = null;
// Node that triggered the move picker for focus restoration.
let movePickerTrigger: HTMLElement | null = null;
// --- Bookmark chat state ---
// Conversation thread; history is sent to Muse on each turn for follow-ups.
let chatHistory: BookmarkChatTurn[] = [];
// Previewed chat plan awaiting confirmation; cleared after apply/discard.
let pendingChatPlan: BookmarkChatPlan | null = null;
// True while a chat request is in flight; disables the send button to prevent doubles.
let chatBusy = false;
// Selected chat bucket: all | account (synced) | device (local) — scopes chat snapshot.
// Defaults to account (synced) so chat opens scoped to the Google account bucket.
let chatBucket: 'all' | 'account' | 'device' = 'account';
// True when chat log is scrolled near bottom; auto-scroll only in this state.
let chatNearBottom = true;
// True when last chat plan came from offline fallback (shows offline badge).
let chatOffline = false;
// --- Analyze & Cleanup state ---
// Latest audit result from analyzeTree; drives health ring and findings list.
let lastAudit: BookmarkAudit | null = null;
// Findings user checked to include in the next local cleanup preview.
// Broken is intentionally not pre-checked — unsafe links require explicit opt-in to avoid accidental loss.
const auditSelectedKinds = new Set<string>([
  'duplicates',
  'empty_folders',
  'duplicate_folders',
  'tracking',
]);
// Previewed cleanup plan from local selections or AI; cleared after apply/discard.
let pendingAuditPlan: BookmarkChatPlan | null = null;
// Selected audit bucket: all | account (synced) | device (local) — scoped analysis.
// Defaults to account (synced) so Analyze & Cleanup opens scoped to the Google account bucket.
let auditBucket: 'all' | 'account' | 'device' = 'account';
// True while audit or AI cleanup is running; disables buttons to prevent doubles.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
let auditBusy = false;
// True after first audit completes; controls empty-state vs results.
let hasAuditedOnce = false;
// Findings filter text, collapsed findings, and persisted history.
let auditFindingsFilter = '';
const auditCollapsed = new Set<string>();
let auditHistoryCache: AuditHistoryEntry[] = [];
const AUDIT_HISTORY_KEY = 'auditHistory';
// Empty-folder review state: per-folder exclusions and collapsed list.
const emptyFolderExcluded = new Set<string>();
let emptyFolderExpanded = false;
const EMPTY_PREVIEW_N = 8;
// Broken tier filter and per-tier expanded state for grouped triage.
const BROKEN_TIER_ORDER: BrokenTier[] = ['unsafe', 'device-only', 'broken'];
const BROKEN_TIER_META: Record<BrokenTier, { label: string; icon: string; color: string }> = {
  unsafe: { label: 'Unsafe', icon: '⛔', color: '#b3261e' },
  'device-only': { label: 'Device-only', icon: '🔒', color: '#1a73e8' },
  broken: { label: 'Broken', icon: '❌', color: '#b06000' },
};
let brokenFilterTier: BrokenTier | 'all' = 'all';
const brokenExpandedByTier = new Map<BrokenTier, boolean>();
// Default: unsafe collapsed a bit more, others expanded — encourages selective review.
brokenExpandedByTier.set('unsafe', true);
brokenExpandedByTier.set('device-only', true);
brokenExpandedByTier.set('broken', true);
const brokenSeededFor = new Map<string, number>();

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

// Move directly via chrome.bookmarks.move when background lacks the handler.
function directMove(id: string, parentId: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    chrome.bookmarks.move(id, { parentId: parentId }, () => {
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

// Update the "N folders · M bookmarks" hint in the Section 1 header.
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
function moveNode(id: string, newParentId: string): Promise<void> {
  return send({ type: 'MOVE_BOOKMARK', bookmarkId: id, newParentId: newParentId })
    .then((r: PanelResponse) => {
      if (!r.ok) {
        if (r.error === 'unknown message') return directMove(id, newParentId);
        throw new Error(r.error || 'move failed');
      }
    })
    .catch((e: Error) => {
      // send() rejects on lastError; also fall back to direct.
      if (e.message && e.message.includes('unknown message')) return directMove(id, newParentId);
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

// Recursively restore a deleted node via chrome.bookmarks.create (undo path).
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
    return;
  }
  // Bookmark leaf: recreate with title + url.
  await directCreateBookmark(snapshot.title || snapshot.url || '', snapshot.url || '', parentId);
}

/* ---------- Toast + undo ---------- */

// Show a transient toast with an optional Undo action; auto-dismiss after 6s.
function showToast(message: string, onUndo?: () => void): void {
  const toast = $('undoToast') as HTMLElement | null;
  const msg = $('toastMessage') as HTMLElement | null;
  const undoBtn = $('toastUndoBtn') as HTMLButtonElement | null;
  if (!toast || !msg || !undoBtn) return;
  msg.textContent = message;
  toast.hidden = false;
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
  if (toastTimer != null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => hideToast(), 6000);
}

// Hide the toast and clear its timer.
function hideToast(): void {
  const toast = $('undoToast') as HTMLElement | null;
  if (toast) toast.hidden = true;
  if (toastTimer != null) {
    window.clearTimeout(toastTimer);
    toastTimer = null;
  }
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
  if (!pendingCreateParentId) return;
  createFolder(name, pendingCreateParentId)
    .then(() => {
      closeCreateFolderDialog();
      expandedFolders.add(pendingCreateParentId || '');
      refreshTree();
      refreshCategories();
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
  const snapshot = cloneNode(node);
  const parentId = node.parentId || findBookmarksBarId(lastTree);
  const label = node.title || 'item';
  closeDeleteDialog();
  const del = isFolder ? deleteFolder(node.id) : deleteBookmark(node.id);
  del
    .then(() => {
      if (isFolder) expandedFolders.delete(node.id);
      refreshTree();
      refreshCategories();
      if (hasAuditedOnce) setTimeout(() => handleRunAudit(), 300);
      showToast('Deleted "' + label + '".', () => {
        restoreNode(snapshot, parentId)
          .then(() => {
            refreshTree();
            refreshCategories();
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

/* ---------- Move picker (replaces 64px select) ---------- */

// Open the folder-picker popover anchored to the trigger; supports search.
// Toggles closed when the same trigger is clicked again.
function openMovePicker(trigger: HTMLElement, bookmarkId: string, currentParentId?: string): void {
  const picker = $('movePicker') as HTMLElement | null;
  if (!picker) return;
  if (!picker.hidden && movePickerTrigger === trigger) {
    closeMovePicker();
    return;
  }
  movePickerTrigger = trigger;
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
  renderMovePickerList(bookmarkId, currentParentId || '', '');
  if (search) setTimeout(() => search.focus(), 0);
  if (search) {
    search.oninput = () => {
      renderMovePickerList(bookmarkId, currentParentId || '', search.value || '');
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
}

// Render picker rows filtered by query, excluding the current folder.
function renderMovePickerList(bookmarkId: string, currentParentId: string, query: string): void {
  const list = $('movePickerList') as HTMLElement | null;
  if (!list) return;
  list.innerHTML = '';
  const q = query.trim().toLowerCase();
  const options = folderOptions.filter((o: FolderOption) => o.id !== currentParentId);
  const filtered = q
    ? options.filter((o: FolderOption) => o.path.toLowerCase().includes(q))
    : options;
  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'move-picker-empty';
    empty.textContent = q ? 'No folders match "' + query + '".' : 'No folders.';
    list.appendChild(empty);
    return;
  }
  filtered.slice(0, 120).forEach((opt: FolderOption) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'move-picker-item';
    const indent = document.createElement('span');
    indent.className = 'indent';
    indent.textContent = '─'.repeat(opt.depth) + ' ';
    const label = document.createElement('span');
    label.textContent = opt.path;
    btn.appendChild(indent);
    btn.appendChild(label);
    btn.addEventListener('click', () => {
      closeMovePicker();
      moveNode(bookmarkId, opt.id)
        .then(() => {
          expandedFolders.add(opt.id);
          refreshTree();
          refreshCategories();
        })
        .catch((err: Error) => {
          $('treeError').textContent = err.message;
        });
    });
    list.appendChild(btn);
  });
}

// Apply a fetched tree to state and re-render; extracts the first-load auto-expand.
function applyTree(tree: ChromeBookmarkNode[]): void {
  lastTree = tree || [];
  folderOptions = buildFolderOptions(lastTree);
  // Sync chat bucket hint to new tree counts.
  if (typeof chatBucket !== 'undefined') {
    // Small timeout to ensure chatBucket is initialized on first load.
    try {
      const chatHint = $('chatHint') as HTMLElement | null;
      if (chatHint) {
        const snap = buildChatSnapshot();
        chatHint.textContent =
          snap.folders.length +
          ' folders · ' +
          snap.bookmarks.length +
          ' bookmarks (' +
          chatBucketLabel(chatBucket) +
          ')';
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
}

// Re-fetch the full tree; prefers background but falls back to direct chrome.bookmarks.
function refreshTree(): void {
  const err = $('treeError');
  if (err) err.textContent = '';
  if (!hasInitializedTree) {
    showSkeleton();
  }
  send({ type: 'GET_BOOKMARK_TREE' })
    .then((r: PanelResponse) => {
      if (r.ok && r.tree) {
        applyTree(r.tree);
        return;
      }
      // Stale background returns "unknown message" — use direct fetch from this page instead.
      if (r.error === 'unknown message') return directGetTree().then((tree) => applyTree(tree));
      if (err) err.textContent = r.error || 'Failed to load tree.';
    })
    .catch(() => {
      // Background worker inactive / lastError — try direct; show reload hint if that also fails.
      directGetTree()
        .then((tree: ChromeBookmarkNode[]) => applyTree(tree))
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

/* ---------- Rendering ---------- */

// Render the full hierarchy into #bookmarkTree, grouped by bucket.
// Chrome merges two stores into one tree: "In my Google account" (synced) and
// "Only on this device" (local). When titles collide (two "Bookmarks bar" etc.)
// they are different ids — we surface them as two buckets, not merged.
// Preserves scroll position and keyboard focus across re-renders.
function renderBookmarkTree(): void {
  const container = $('bookmarkTree') as HTMLElement;
  if (!container) return;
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
  header.draggable = true; // folders can be dragged onto another folder to re-parent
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
  // Per-folder actions: new sub-folder and delete subtree (always visible).
  const actions = document.createElement('span');
  actions.className = 'node-actions';
  const addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.className = 'mini-btn';
  addBtn.textContent = '+ Folder';
  addBtn.title = 'New folder in ' + (node.title || 'this folder');
  addBtn.setAttribute('aria-label', 'New folder in ' + (node.title || 'this folder'));
  addBtn.addEventListener('click', (e: Event) => {
    e.stopPropagation();
    openCreateFolderDialog(node.id, node.title || 'folder');
  });
  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'mini-btn danger';
  delBtn.textContent = '✕';
  delBtn.title = 'Delete folder and contents';
  delBtn.setAttribute('aria-label', 'Delete folder ' + (node.title || ''));
  delBtn.addEventListener('click', (e: Event) => {
    e.stopPropagation();
    openDeleteDialog(node, true);
  });
  actions.appendChild(addBtn);
  actions.appendChild(delBtn);
  header.appendChild(toggle);
  header.appendChild(icon);
  header.appendChild(title);
  if (childCount) header.appendChild(count);
  header.appendChild(actions);
  // Drag source for folders (move folder onto another folder).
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
    document
      .querySelectorAll('.drag-over')
      .forEach((el: Element) => el.classList.remove('drag-over'));
  });
  // Drop target: accept bookmarks/folders dragged onto this folder.
  header.addEventListener('dragover', (e: DragEvent) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    header.classList.add('drag-over');
  });
  header.addEventListener('dragleave', () => header.classList.remove('drag-over'));
  header.addEventListener('drop', (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    header.classList.remove('drag-over');
    const dragoverId = (e.dataTransfer && e.dataTransfer.getData('text/plain')) || dragId;
    const type = dragType;
    if (!dragoverId) return;
    if (dragoverId === node.id) return; // cannot drop onto itself
    // Do not allow dropping a folder into its own descendant.
    if (type === 'folder' && isDescendant(lastTree, dragoverId, node.id)) return;
    if (type === 'bookmark' || type === 'folder') {
      moveNode(dragoverId, node.id)
        .then(() => {
          // Ensure target stays expanded so the moved item is visible.
          expandedFolders.add(node.id);
          refreshTree();
          refreshCategories();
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

// Render a bookmark row: draggable, with real favicon, hostname, Move picker, and Delete.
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
  // Move picker trigger — persistent, not a 64px select.
  const moveWrap = document.createElement('span');
  moveWrap.className = 'move-wrap';
  const moveBtn = document.createElement('button');
  moveBtn.type = 'button';
  moveBtn.className = 'move-btn';
  moveBtn.textContent = '↪ Move';
  moveBtn.title = 'Move to folder… (or drag to folder)';
  moveBtn.setAttribute('aria-label', 'Move "' + (node.title || 'bookmark') + '" to folder');
  moveBtn.addEventListener('click', (e: Event) => {
    e.stopPropagation();
    openMovePicker(moveBtn, node.id, node.parentId);
  });
  moveWrap.appendChild(moveBtn);
  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'mini-btn danger del-btn';
  del.textContent = 'Delete';
  del.title = 'Delete bookmark';
  del.setAttribute('aria-label', 'Delete "' + (node.title || node.url || 'bookmark') + '"');
  del.addEventListener('click', (e: Event) => {
    e.stopPropagation();
    openDeleteDialog(node, false);
  });
  // Keep row click-opening on title link only; drag handle handled by draggable row.
  row.addEventListener('click', (e: Event) => {
    // Prevent accidental navigation when clicking non-link areas.
    if ((e.target as HTMLElement).closest('a, button')) return;
  });
  // Drag source for bookmarks.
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
    document
      .querySelectorAll('.drag-over')
      .forEach((el: Element) => el.classList.remove('drag-over'));
  });
  row.appendChild(handle);
  row.appendChild(icon);
  row.appendChild(link);
  row.appendChild(hostSpan);
  row.appendChild(moveWrap);
  row.appendChild(del);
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
// Scoped to the active chatBucket via filterTreeByBucket; duplicateInfo is precomputed on scoped full list before truncation.
function buildChatSnapshot(): {
  folders: { id: string; title: string; path: string }[];
  bookmarks: BookmarkSummary[];
  duplicateInfo: DuplicateInfo;
} {
  const folders: { id: string; title: string; path: string }[] = [];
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
      folders.push({ id: node.id, title: node.title, path: next });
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
      bookmarks.push(bm);
      bookmarksWithPath.push({ ...bm, folderPath: path || '(root)' });
    } else {
      (node.children || []).forEach((c) => walk(c, path));
    }
  };
  const scoped = filterTreeByBucket(lastTree || [], chatBucket);
  (scoped || []).forEach((n) => walk(n, ''));
  const duplicateInfo = buildDuplicateInfo(bookmarksWithPath, folders);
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
    const dest = (op as { toFolderId?: string; toFolderRef?: string }).toFolderId
      ? displayTitleFor((op as { toFolderId?: string }).toFolderId || '')
      : (op as { toFolderRef?: string }).toFolderRef || 'new folder';
    return 'Move folder "' + displayPathFor(op.folderId) + '" into "' + dest + '"';
  }
  if (op.op === 'move_bookmark') {
    const dest = op.toFolderId ? displayTitleFor(op.toFolderId) : op.toFolderRef || 'new folder';
    return 'Move bookmark "' + displayTitleFor(op.bookmarkId) + '" → "' + dest + '"';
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
  if (snap.bookmarks.length === 0 && chatBucket !== 'all') {
    p.textContent =
      chatBucket === 'account'
        ? 'No bookmarks in this Google account bucket.'
        : 'No bookmarks on this device bucket.';
    const switchBtn = document.createElement('button');
    switchBtn.type = 'button';
    switchBtn.className = 'toolbar-btn';
    switchBtn.textContent = 'Switch to All →';
    switchBtn.addEventListener('click', () => setChatBucket('all'));
    const cta = document.createElement('div');
    cta.className = 'empty-cta';
    cta.appendChild(switchBtn);
    empty.appendChild(p);
    empty.appendChild(cta);
  } else {
    const label =
      chatBucket === 'account'
        ? 'Account (synced)'
        : chatBucket === 'device'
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
  if (role === 'assistant' && chatBucket) {
    const b = document.createElement('span');
    b.className = 'msg-bucket';
    b.textContent =
      chatBucket === 'account' ? 'Account' : chatBucket === 'device' ? 'Device' : 'All';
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
  list.innerHTML = '';
  const hasActions = plan.actions && plan.actions.length > 0;
  const deletes = (plan.actions || []).filter(
    (op) => op.op === 'delete_bookmark' || op.op === 'delete_folder',
  ).length;
  const label = chatBucket === 'account' ? 'Account' : chatBucket === 'device' ? 'Device' : 'All';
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
    hint.textContent =
      snap.folders.length +
      ' folders · ' +
      snap.bookmarks.length +
      ' bookmarks (' +
      chatBucketLabel(chatBucket) +
      ')';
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
        const id = await directCreateFolderAny(op.name, parent || undefined);
        created[op.clientName || op.name] = id;
        applied++;
      } else if (op.op === 'rename_folder') {
        await directUpdateFolder(op.folderId, op.newName);
        applied++;
      } else if (op.op === 'move_folder') {
        const toId = resolveDirectFolderId(op, created);
        if (!toId) throw new Error('move_folder missing destination');
        await directMove(op.folderId, toId);
        applied++;
      } else if (op.op === 'move_bookmark') {
        const toId = resolveDirectFolderId(op, created);
        if (!toId) throw new Error('move_bookmark missing destination');
        await directMove(op.bookmarkId, toId);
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
      bucket: chatBucket,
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
    if (hint)
      hint.textContent =
        snap.folders.length +
        ' folders · ' +
        snap.bookmarks.length +
        ' bookmarks (' +
        chatBucketLabel(chatBucket) +
        ')';
  };
  send({
    type: 'CHAT_PREVIEW',
    history: chatHistory.slice(),
    userMessage: msgText,
    bucket: chatBucket,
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
      if (hint)
        hint.textContent =
          snap.folders.length +
          ' folders · ' +
          snap.bookmarks.length +
          ' bookmarks (' +
          chatBucketLabel(chatBucket) +
          ')';
      // Keep history bounded for future turns.
      if (chatHistory.length > 30) chatHistory = chatHistory.slice(-20);
    })
    .catch(() => {
      removeTypingIndicator();
      setChatBusy(false);
      doLocalFallback();
    });
}

// Apply the previewed chat plan, then refresh Browse + Organize panels.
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
    refreshCategories();
    refreshPending();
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

/* ---------- Analyze & Cleanup — health audit, findings, cleanup plan ---------- */

// Color for the health ring; red->amber->green based on score.
function healthColor(score: number): string {
  if (score >= 85) return '#188038';
  if (score >= 70) return '#1a73e8';
  if (score >= 45) return '#b06000';
  return '#b3261e';
}

// Format a timestamp for stats (e.g. "Nov 2024").
function formatDate(ts: number | null): string {
  if (!ts) return '—';
  try {
    return new Date(ts).toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
  } catch {
    return '—';
  }
}

// Set audit busy state on buttons + hint.
function setAuditBusy(busy: boolean): void {
  auditBusy = busy;
  const runBtn = $('runAuditBtn') as HTMLButtonElement | null;
  const aiBtn = $('aiCleanupBtn') as HTMLButtonElement | null;
  if (runBtn) {
    runBtn.disabled = busy;
    runBtn.textContent = busy ? 'Scanning…' : '🔍 Run analysis';
  }
  if (aiBtn) {
    aiBtn.disabled = busy;
    aiBtn.textContent = busy ? 'Thinking…' : '✨ Ask AI to suggest cleanup';
  }
  const hint = $('auditHint') as HTMLElement | null;
  if (hint)
    hint.textContent = busy ? 'Scanning…' : lastAudit ? lastAudit.summary.split('.')[0] : '';
  const status = $('auditStatus') as HTMLElement | null;
  if (status && busy) status.textContent = 'Scanning bookmark tree…';
}

// Persist audit history (last 10) for sparkline and delta.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function loadAuditHistory(): AuditHistoryEntry[] {
  return auditHistoryCache || [];
}

// Save current audit to history; chrome.storage.local persists across sessions.
function saveAuditHistory(audit: BookmarkAudit): void {
  const entry: AuditHistoryEntry = {
    scannedAt: audit.scannedAt,
    healthScore: audit.healthScore,
    grade: audit.grade,
    bucket: (audit.bucket as AuditBucket) || auditBucket,
    bookmarks: audit.totals.bookmarks,
    folders: audit.totals.folders,
  };
  auditHistoryCache = [...auditHistoryCache, entry].slice(-10);
  try {
    // chrome.storage.local writes history for sparkline; no sync.
    chrome.storage.local
      .set({ [AUDIT_HISTORY_KEY]: auditHistoryCache } as Record<string, unknown>)
      .catch(() => {});
  } catch {
    /* ignore storage failures */
  }
}

// Build a tiny inline SVG sparkline for health history (aria-hidden + label).
function renderSparkline(): void {
  const wrap = $('auditHistorySpark') as HTMLElement | null;
  if (!wrap) return;
  const hist = auditHistoryCache.filter((h) => h.bucket === auditBucket || auditBucket === 'all');
  if (hist.length < 2) {
    wrap.hidden = true;
    return;
  }
  wrap.hidden = false;
  wrap.innerHTML = '';
  const scores = hist.map((h) => h.healthScore);
  const min = Math.min(...scores, 0);
  const max = Math.max(...scores, 100);
  const w = 120;
  const h = 28;
  const pad = 4;
  const xStep = scores.length === 1 ? 0 : (w - pad * 2) / (scores.length - 1);
  const points = scores
    .map((s, i) => {
      const x = pad + i * xStep;
      const y = pad + (1 - (s - min) / (max - min || 1)) * (h - pad * 2);
      return x.toFixed(1) + ',' + y.toFixed(1);
    })
    .join(' ');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('width', String(w));
  svg.setAttribute('height', String(h));
  svg.setAttribute('aria-label', 'Health history ' + scores.join(', '));
  const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
  poly.setAttribute('points', points);
  poly.setAttribute('fill', 'none');
  poly.setAttribute('stroke', '#1a73e8');
  poly.setAttribute('stroke-width', '1.5');
  svg.appendChild(poly);
  const label = document.createElement('span');
  label.className = 'spark-label';
  label.textContent =
    scores[0] +
    ' → ' +
    scores[scores.length - 1] +
    ' (' +
    (scores[scores.length - 1] - scores[0] >= 0 ? '+' : '') +
    (scores[scores.length - 1] - scores[0]) +
    ')';
  const svgWrap = document.createElement('div');
  svgWrap.className = 'sparkline';
  svgWrap.appendChild(svg);
  wrap.appendChild(svgWrap);
  wrap.appendChild(label);
}

// Render health breakdown rows (deductions) with title tooltip.
function renderBreakdown(audit: BookmarkAudit): void {
  const wrap = $('healthBreakdown') as HTMLElement | null;
  const list = $('breakdownList') as HTMLElement | null;
  if (!wrap || !list) return;
  const ring = $('healthRing') as HTMLElement | null;
  if (ring) {
    const parts = (audit.breakdown || []).map((b) => b.label + ' -' + b.deduction);
    ring.title = parts.length
      ? 'Deductions: ' + parts.join(', ')
      : 'No deductions — perfect health';
    ring.setAttribute('aria-label', 'Health ' + audit.healthScore + ' out of 100, ' + audit.grade);
  }
  if (!audit.breakdown || audit.breakdown.length === 0) {
    wrap.hidden = false;
    list.innerHTML = '<div class="muted">No deductions — all checks pass.</div>';
    return;
  }
  wrap.hidden = false;
  list.innerHTML = '';
  audit.breakdown.forEach((b) => {
    const row = document.createElement('div');
    row.className = 'breakdown-row';
    const l = document.createElement('span');
    l.textContent = b.label;
    const v = document.createElement('b');
    v.textContent = '-' + b.deduction;
    row.appendChild(l);
    row.appendChild(v);
    list.appendChild(row);
  });
}

// Render account vs device compare when bucket is "all" and two buckets exist.
function renderBucketCompare(audit: BookmarkAudit, tree: ChromeBookmarkNode[]): void {
  const wrap = $('auditCompare') as HTMLElement | null;
  if (!wrap) return;
  if (audit.bucket !== 'all' || !audit.hasTwoBuckets) {
    wrap.hidden = true;
    wrap.innerHTML = '';
    return;
  }
  const accountAudit = analyzeTree(filterTreeByBucket(tree, 'account'), Date.now(), 'account');
  const deviceAudit = analyzeTree(filterTreeByBucket(tree, 'device'), Date.now(), 'device');
  wrap.hidden = false;
  wrap.innerHTML = '';
  const title = document.createElement('div');
  title.className = 'muted';
  title.style.fontSize = '11px';
  title.textContent = 'Bucket comparison (auto-scoped per bucket)';
  const grid = document.createElement('div');
  grid.className = 'compare-grid';
  const mkCard = (label: string, a: BookmarkAudit): HTMLElement => {
    const card = document.createElement('div');
    card.className = 'compare-card';
    const h = document.createElement('h5');
    h.textContent = label + ' — ' + a.healthScore + '/100 (' + a.grade + ')';
    card.appendChild(h);
    const rows: Array<[string, string]> = [
      ['bookmarks', String(a.totals.bookmarks)],
      ['folders', String(a.totals.folders)],
      ['duplicates', String(a.totals.duplicateBookmarks)],
      ['empty', String(a.totals.emptyFolders)],
    ];
    rows.forEach(([k, v]) => {
      const r = document.createElement('div');
      r.className = 'compare-row';
      const kk = document.createElement('span');
      kk.textContent = k;
      kk.className = 'muted';
      const vv = document.createElement('b');
      vv.textContent = v;
      r.appendChild(kk);
      r.appendChild(vv);
      card.appendChild(r);
    });
    return card;
  };
  grid.appendChild(mkCard('Account', accountAudit));
  grid.appendChild(mkCard('Device', deviceAudit));
  wrap.appendChild(title);
  wrap.appendChild(grid);
}

// Update sticky bar visibility and text based on selection.
function updateAuditSticky(): void {
  const bar = $('auditStickyBar') as HTMLElement | null;
  const txt = $('auditStickyText') as HTMLElement | null;
  if (!bar || !txt) return;
  if (!lastAudit || !hasAuditedOnce) {
    bar.hidden = true;
    return;
  }
  const selectedCount = auditSelectedKinds.size;
  const pendingOps = pendingAuditPlan ? pendingAuditPlan.actions.length : 0;
  if (selectedCount === 0 && pendingOps === 0) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  txt.textContent =
    selectedCount +
    ' finding(s) checked' +
    (pendingOps ? ' · ' + pendingOps + ' op(s) in preview' : ' · not yet previewed');
  const gen = $('auditStickyGenerate') as HTMLButtonElement | null;
  if (gen) gen.disabled = selectedCount === 0;
}

// Filter findings by search text (title/path/url).
function findingMatches(f: AuditFinding, q: string): boolean {
  if (!q) return true;
  const lower = q.toLowerCase();
  if (f.title.toLowerCase().includes(lower)) return true;
  if (f.description.toLowerCase().includes(lower)) return true;
  if (
    (f.items || []).some(
      (it) =>
        (it.title || '').toLowerCase().includes(lower) ||
        (it.url || '').toLowerCase().includes(lower) ||
        (it.path || '').toLowerCase().includes(lower) ||
        (it.extra || '').toLowerCase().includes(lower) ||
        (it.tier || '').toLowerCase().includes(lower),
    )
  )
    return true;
  return false;
}

// Toggle collapse for a single finding kind.
function toggleFindingCollapsed(kind: string): void {
  if (auditCollapsed.has(kind)) auditCollapsed.delete(kind);
  else auditCollapsed.add(kind);
  // Re-render only the affected card's collapsed class; cheapest is re-render findings.
  if (lastAudit) renderFindings(lastAudit);
}

// Highlight and scroll to a finding by kind (used by suggestions and domains).
function highlightFinding(kind: string): void {
  auditCollapsed.delete(kind);
  if (lastAudit) renderFindings(lastAudit);
  requestAnimationFrame(() => {
    const card = document.querySelector(`.finding[data-kind="${kind}"]`) as HTMLElement | null;
    if (!card) return;
    card.classList.add('is-highlighted');
    setTimeout(() => card.classList.remove('is-highlighted'), 1800);
    card.scrollIntoView({ block: 'center', behavior: 'smooth' });
  });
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
function locateFolderInBrowse(id: string): void {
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
  const auditD = document.querySelector('#auditSection') as HTMLDetailsElement | null;
  if (auditD) auditD.open = true;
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
  const set = excludedFor(f.kind);
  Array.from(set).forEach((id) => {
    if (!valid.has(id)) set.delete(id);
  });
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

// Sync the broken card master checkbox to the per-row selection (always enabled, indeterminate when partial).
// Keeps auditSelectedKinds in sync so the global preview reflects actual per-row choices.
function syncBrokenMasterState(
  body: HTMLElement,
  finding: AuditFinding,
  excluded: Set<string>,
  countEl?: HTMLElement,
): void {
  const master = body
    .closest('.finding')
    ?.querySelector('.finding-check') as HTMLInputElement | null;
  if (!master) return;
  const visible = (finding.items || []).filter(
    (it) => brokenFilterTier === 'all' || brokenTierForItem(it) === brokenFilterTier,
  );
  const avail = visible.filter((it) => !excluded.has(it.id)).length;
  if (avail === 0) {
    master.checked = false;
    master.indeterminate = false;
    auditSelectedKinds.delete(finding.kind);
  } else if (avail === visible.length) {
    master.checked = true;
    master.indeterminate = false;
    auditSelectedKinds.add(finding.kind);
  } else {
    master.checked = false;
    master.indeterminate = true;
    auditSelectedKinds.add(finding.kind);
  }
  if (countEl) {
    countEl.textContent = `${avail} of ${finding.count} selected`;
  }
}

// Human label for a per-section bulk button; delete vs clean.
function bulkActionLabelFor(f: AuditFinding, n: number): string {
  const verb =
    f.kind === 'tracking'
      ? 'Clean URLs'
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
        refreshCategories();
        handleRunAudit();
      },
    );
    // After per-section delete, drop this kind from global selection so preview doesn't re-delete stale ids.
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
      });
    }
    refreshTree();
    refreshCategories();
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
    const master = body
      .closest('.finding')
      ?.querySelector('.finding-check') as HTMLInputElement | null;
    const sync = (): void => {
      const ok = Boolean(master?.checked);
      btn.disabled = !ok;
      btn.textContent = ctlText(safeOps.length);
    };
    const ctlText = (n: number): string => bulkActionLabelFor(finding, n);
    btn.addEventListener('click', () => {
      const plan: BookmarkChatPlan = {
        answer: 'Merge duplicate folders — ' + safeOps.length + ' op(s).',
        actions: safeOps,
        note: 'Local — per-section merge',
        source: 'fallback',
      };
      applyFindingDirect(finding, plan, btn);
    });
    // master change keeps button enabled in sync
    if (master) master.addEventListener('change', sync);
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
    sync();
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
    const master = body
      .closest('.finding')
      ?.querySelector('.finding-check') as HTMLInputElement | null;
    const masterOn = Boolean(master?.checked);
    const avail = (finding.items || []).filter((x) => !excluded.has(x.id));
    const eff = masterOn ? avail.length : 0;
    countEl.textContent = eff + ' of ' + finding.count + ' selected';
    deleteBtn.textContent = bulkActionLabelFor(
      finding,
      (finding.sampleOps || []).filter((op) => {
        if (!masterOn) return false;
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
    const master = body
      .closest('.finding')
      ?.querySelector('.finding-check') as HTMLInputElement | null;
    const masterOn = Boolean(master?.checked);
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
      row.className =
        'finding-item-row' + (isEx ? ' is-excluded' : '') + (masterOn ? '' : ' is-disabled');
      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.checked = !isEx;
      chk.disabled = !masterOn;
      chk.setAttribute('aria-label', 'Include ' + (it.title || it.id) + ' in cleanup');
      chk.addEventListener('change', () => {
        if (chk.checked) excluded.delete(it.id);
        else excluded.add(it.id);
        row.classList.toggle('is-excluded', !chk.checked);
        refreshLocalCleanupPreview();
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
    const master = body
      .closest('.finding')
      ?.querySelector('.finding-check') as HTMLInputElement | null;
    if (master && !master.checked) master.checked = true;
    renderList();
    refreshLocalCleanupPreview();
  });
  clearAll.addEventListener('click', () => {
    (finding.items || []).forEach((it) => excluded.add(it.id));
    renderList();
    refreshLocalCleanupPreview();
  });
  deleteBtn.addEventListener('click', () => {
    const masterOn = Boolean(
      (body.closest('.finding')?.querySelector('.finding-check') as HTMLInputElement | null)
        ?.checked,
    );
    if (!masterOn) return;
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
  // Keep bulk state in sync when master toggles.
  const masterEl = body
    .closest('.finding')
    ?.querySelector('.finding-check') as HTMLInputElement | null;
  if (masterEl) masterEl.addEventListener('change', syncBulk);
  renderList();
}

// Append interactive review controls for the Empty folders finding.
// Title-only list hid location, so each row shows full path/bucket/depth + per-folder checkbox,
// select-all/clear, show-more/less, and Locate/Delete actions.
// Per-folder exclusion lets users keep placeholders while bulk-deleting the rest.
function appendEmptyFolderControls(body: HTMLElement, finding: AuditFinding): void {
  const kind = finding.kind;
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
  // Keep the bulk delete button in sync with selection and master checkbox.
  function updateEmptyDeleteBtn(): void {
    const eff = auditSelectedKinds.has(kind)
      ? (finding.items || []).filter((x) => !emptyFolderExcluded.has(x.id)).length
      : 0;
    deleteSelected.textContent = 'Delete selected (' + eff + ')';
    deleteSelected.disabled = eff === 0;
    deleteSelected.setAttribute('aria-label', 'Delete ' + eff + ' selected empty folders now');
  }
  // Bulk delete selected empty folders without going through the global preview.
  deleteSelected.addEventListener('click', () => {
    const eff = auditSelectedKinds.has(kind)
      ? (finding.items || []).filter((x) => !emptyFolderExcluded.has(x.id))
      : [];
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
    const effectiveSelected = auditSelectedKinds.has(kind)
      ? all.filter((it) => !emptyFolderExcluded.has(it.id)).length
      : 0;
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
      const isDisabled = !auditSelectedKinds.has(kind);
      const row = document.createElement('div');
      row.className =
        'empty-row' + (isExcluded ? ' is-excluded' : '') + (isDisabled ? ' is-disabled' : '');
      row.dataset.id = it.id;
      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.className = 'empty-check';
      chk.checked = !isExcluded;
      chk.disabled = isDisabled;
      chk.setAttribute('aria-label', 'Include ' + (it.title || 'folder') + ' in cleanup');
      chk.title = 'Untick to keep this empty folder as a placeholder';
      chk.addEventListener('change', () => {
        if (chk.checked) emptyFolderExcluded.delete(it.id);
        else emptyFolderExcluded.add(it.id);
        row.classList.toggle('is-excluded', !chk.checked);
        refreshLocalCleanupPreview();
        // Update count without re-rendering rows (keeps scroll).
        const eff = auditSelectedKinds.has(kind)
          ? (finding.items || []).filter((x) => !emptyFolderExcluded.has(x.id)).length
          : 0;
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
    // Ensure master is checked so Select all takes effect.
    if (!auditSelectedKinds.has(kind)) {
      auditSelectedKinds.add(kind);
      const master = body
        .closest('.finding')
        ?.querySelector('.finding-check') as HTMLInputElement | null;
      if (master) master.checked = true;
    }
    renderList();
    refreshLocalCleanupPreview();
  });
  clearAll.addEventListener('click', () => {
    (finding.items || []).forEach((it) => emptyFolderExcluded.add(it.id));
    renderList();
    refreshLocalCleanupPreview();
  });
  toggleList.addEventListener('click', () => {
    emptyFolderExpanded = !emptyFolderExpanded;
    renderList();
  });
  renderList();
}

// Append grouped review controls for Risky / non-portable links (broken tier).
// Splits flat list into Unsafe / Device-only / Broken with filter chips, per-tier bulk, and rich rows.
function appendBrokenControls(body: HTMLElement, finding: AuditFinding): void {
  pruneGenericExcluded(finding);
  const kind = finding.kind;
  const excluded = excludedFor(kind);
  // Helper paragraph — explains tiered triage and that unsafe is excluded by default.
  const hint = document.createElement('div');
  hint.className = 'empty-hint muted broken-hint';
  hint.textContent =
    "Grouped by risk. Untick to keep a link. Unsafe (javascript:/data:) starts unticked — tick only if you're sure. Device-only is safe to keep.";
  body.appendChild(hint);
  // Filter chips — quick way to show one tier at a time.
  const chipsRow = document.createElement('div');
  chipsRow.className = 'broken-chips';
  chipsRow.setAttribute('role', 'toolbar');
  chipsRow.setAttribute('aria-label', 'Filter broken links by risk tier');
  const tiers = [...BROKEN_TIER_ORDER];
  const counts = new Map<BrokenTier, number>();
  tiers.forEach((t) => counts.set(t, 0));
  (finding.items || []).forEach((it) => {
    const t = brokenTierForItem(it);
    counts.set(t, (counts.get(t) || 0) + 1);
  });
  const allChip = document.createElement('button');
  allChip.type = 'button';
  allChip.className = 'broken-chip' + (brokenFilterTier === 'all' ? ' is-active' : '');
  allChip.textContent = `All · ${finding.count}`;
  allChip.title = 'Show all risk levels';
  allChip.setAttribute('aria-pressed', String(brokenFilterTier === 'all'));
  allChip.addEventListener('click', () => {
    brokenFilterTier = 'all';
    renderGrouped();
  });
  chipsRow.appendChild(allChip);
  tiers.forEach((t) => {
    const c = counts.get(t) || 0;
    if (c === 0) return;
    const meta = BROKEN_TIER_META[t];
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'broken-chip broken-chip--' + t + (brokenFilterTier === t ? ' is-active' : '');
    chip.textContent = `${meta.icon} ${meta.label} · ${c}`;
    chip.title =
      t === 'unsafe'
        ? 'Security risk — delete unless intentional'
        : t === 'device-only'
          ? 'Only works on this device — keep or delete'
          : 'Likely broken — safe to delete';
    chip.setAttribute('aria-pressed', String(brokenFilterTier === t));
    chip.addEventListener('click', () => {
      brokenFilterTier = brokenFilterTier === t ? 'all' : t;
      renderGrouped();
    });
    chipsRow.appendChild(chip);
  });
  body.appendChild(chipsRow);
  // Global controls row — select/clear across visible tiers.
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
  function syncCounts(): void {
    const visible = (finding.items || []).filter(
      (it) => brokenFilterTier === 'all' || brokenTierForItem(it) === brokenFilterTier,
    );
    const avail = visible.filter((it) => !excluded.has(it.id));
    const eff = avail.length;
    countEl.textContent = `${eff} of ${finding.count} selected`;
    deleteSelected.textContent = `Delete selected (${eff})`;
    deleteSelected.disabled = eff === 0;
    deleteSelected.setAttribute('aria-label', `Delete ${eff} selected risky links now`);
    // Keep master indeterminate in sync with per-row selection without disabling rows.
    syncBrokenMasterState(body, finding, excluded, countEl);
  }
  function renderGrouped(): void {
    // Refresh chip active states.
    const chips = Array.from(chipsRow.querySelectorAll('.broken-chip')) as HTMLButtonElement[];
    chips.forEach((c) => {
      const isAll = c.textContent?.startsWith('All');
      if (isAll) {
        c.classList.toggle('is-active', brokenFilterTier === 'all');
        c.setAttribute('aria-pressed', String(brokenFilterTier === 'all'));
      } else {
        const t = (c.className.match(/broken-chip--(\S+)/)?.[1] || '') as BrokenTier;
        c.classList.toggle('is-active', brokenFilterTier === t);
        c.setAttribute('aria-pressed', String(brokenFilterTier === t));
      }
    });
    groupsWrap.innerHTML = '';
    const grouped = groupBrokenItems(finding.items || []);
    BROKEN_TIER_ORDER.forEach((tier) => {
      if (brokenFilterTier !== 'all' && brokenFilterTier !== tier) return;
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
          refreshLocalCleanupPreview();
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
    refreshLocalCleanupPreview();
  }
  selectAll.addEventListener('click', () => {
    const visible = (finding.items || []).filter(
      (it) => brokenFilterTier === 'all' || brokenTierForItem(it) === brokenFilterTier,
    );
    visible.forEach((it) => excluded.delete(it.id));
    const master = body
      .closest('.finding')
      ?.querySelector('.finding-check') as HTMLInputElement | null;
    if (master && !master.checked) master.checked = true;
    syncAll();
  });
  clearAll.addEventListener('click', () => {
    const visible = (finding.items || []).filter(
      (it) => brokenFilterTier === 'all' || brokenTierForItem(it) === brokenFilterTier,
    );
    visible.forEach((it) => excluded.add(it.id));
    syncAll();
  });
  deleteSelected.addEventListener('click', () => {
    const visible = (finding.items || []).filter(
      (it) => brokenFilterTier === 'all' || brokenTierForItem(it) === brokenFilterTier,
    );
    const ids = new Set(visible.filter((it) => !excluded.has(it.id)).map((it) => it.id));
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
  const masterEl = body
    .closest('.finding')
    ?.querySelector('.finding-check') as HTMLInputElement | null;
  if (masterEl) masterEl.addEventListener('change', syncCounts);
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

// Render a healthy empty state when no tree is available.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function renderAuditEmpty(msg: string): void {
  const empty = $('auditEmpty') as HTMLElement | null;
  if (empty) {
    empty.hidden = false;
    empty.textContent = msg;
  }
  ($('auditHealth') as HTMLElement).hidden = true;
  ($('auditDomains') as HTMLElement).hidden = true;
  ($('auditSuggestions') as HTMLElement).hidden = true;
  ($('auditFindings') as HTMLElement).hidden = true;
}

// Build one stat tile for the health card.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function statTile(value: string, label: string): string {
  return '<div class="stat"><b>' + value + '</b><span>' + label + '</span></div>';
}

// Render the full audit result: health ring, stats, domains, suggestions, findings.
function renderAudit(audit: BookmarkAudit): void {
  lastAudit = audit;
  hasAuditedOnce = true;
  brokenSeededFor.clear();
  setAuditBusy(false);
  // Persist history for sparkline; load first if cache empty.
  try {
    chrome.storage.local
      .get(AUDIT_HISTORY_KEY)
      .then((r) => {
        const prev = Array.isArray(r[AUDIT_HISTORY_KEY]) ? r[AUDIT_HISTORY_KEY] : [];
        auditHistoryCache = prev.slice(-9);
        saveAuditHistory(audit);
        renderSparkline();
      })
      .catch(() => {
        saveAuditHistory(audit);
        renderSparkline();
      });
  } catch {
    saveAuditHistory(audit);
    renderSparkline();
  }

  const treeForCompare = lastTree.length ? lastTree : [];
  // Empty bucket: show helpful empty state with switch CTA, hide health.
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
    const cmp = $('auditCompare') as HTMLElement | null;
    if (cmp) cmp.hidden = true;
    ($('auditDomains') as HTMLElement).hidden = true;
    ($('auditSuggestions') as HTMLElement).hidden = true;
    ($('auditFindings') as HTMLElement).hidden = true;
    ($('auditFindingsToolbar') as HTMLElement).hidden = true;
    updateAuditSticky();
    const hint = $('auditHint') as HTMLElement | null;
    if (hint) hint.textContent = 'Empty bucket';
    return;
  } else {
    ($('auditEmpty') as HTMLElement).hidden = true;
  }
  ($('auditEmpty') as HTMLElement).hidden = true;
  const health = $('auditHealth') as HTMLElement;
  health.hidden = false;
  const ring = $('healthRing') as HTMLElement;
  const scoreEl = $('healthScore') as HTMLElement;
  const gradeEl = $('healthGrade') as HTMLElement;
  const color = healthColor(audit.healthScore);
  ring.style.setProperty('--hv', String(audit.healthScore));
  ring.style.setProperty('--hc', color);
  scoreEl.textContent = String(audit.healthScore);
  gradeEl.textContent = audit.grade;
  ring.setAttribute('aria-label', 'Health ' + audit.healthScore + ' out of 100, ' + audit.grade);
  renderBreakdown(audit);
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
  if (hint) hint.textContent = audit.healthScore + '/100 · ' + audit.grade;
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
  renderBucketCompare(audit, treeForCompare);
  // Suggestions — clickable to select the linked finding and highlight it.
  const suggWrap = $('auditSuggestions') as HTMLElement;
  const suggList = $('auditSuggestionList') as HTMLElement;
  suggList.innerHTML = '';
  if (audit.suggestions && audit.suggestions.length) {
    suggWrap.hidden = false;
    audit.suggestions.forEach((s) => {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      const b = document.createElement('b');
      b.textContent = s.title;
      const span = document.createElement('span');
      span.textContent = s.description;
      btn.appendChild(b);
      btn.appendChild(span);
      const map: Record<string, AuditFindingKind> = {
        's-dup': 'duplicates',
        's-empty': 'empty_folders',
        's-dupfolder': 'duplicate_folders',
        's-orphan': 'orphans',
        's-broken': 'broken',
        's-tracking': 'tracking',
        's-stale': 'stale',
      };
      const kind = map[s.id];
      if (kind) {
        btn.title = 'Jump to ' + s.title;
        btn.addEventListener('click', () => {
          auditSelectedKinds.add(kind);
          // Keep manual kinds selectable even without ops.
          highlightFinding(kind);
          updateAuditSticky();
          refreshLocalCleanupPreview();
        });
      }
      li.appendChild(btn);
      suggList.appendChild(li);
    });
  } else {
    suggWrap.hidden = true;
  }
  renderFindings(audit);
  hideAuditCleanupPlan();
  const aiNote = $('auditAiNote') as HTMLElement | null;
  if (aiNote) aiNote.hidden = true;
  updateAuditSticky();
}

// Render findings list with checkboxes; selection drives local cleanup preview.
function renderFindings(audit: BookmarkAudit): void {
  const wrap = $('auditFindings') as HTMLElement;
  const toolbar = $('auditFindingsToolbar') as HTMLElement | null;
  const countEl = $('auditSelectionCount') as HTMLElement | null;
  wrap.innerHTML = '';
  if (!audit.findings || audit.findings.length === 0) {
    if (toolbar) toolbar.hidden = true;
    wrap.hidden = false;
    const empty = document.createElement('div');
    empty.className = 'audit-empty';
    empty.textContent = 'No issues — your collection is in good shape.';
    wrap.appendChild(empty);
    if (countEl) countEl.textContent = '';
    updateAuditSticky();
    return;
  }
  const filtered = audit.findings.filter((f) => findingMatches(f, auditFindingsFilter));
  if (filtered.length === 0) {
    wrap.hidden = false;
    const empty = document.createElement('div');
    empty.className = 'audit-empty';
    empty.textContent = 'No findings match "' + auditFindingsFilter + '".';
    wrap.appendChild(empty);
    if (toolbar) toolbar.hidden = false;
    if (countEl) countEl.textContent = '0 of ' + audit.findings.length + ' shown';
    updateAuditSticky();
    return;
  }
  if (toolbar) toolbar.hidden = false;
  if (countEl)
    countEl.textContent =
      filtered.length +
      ' of ' +
      audit.findings.length +
      ' shown · ' +
      auditSelectedKinds.size +
      ' checked';
  wrap.hidden = false;
  // Sorted by severity then count for scannability.
  const sorted = [...filtered].sort((a, b) => {
    const sev = { high: 3, medium: 2, low: 1 } as Record<string, number>;
    return sev[b.severity] - sev[a.severity] || b.count - a.count;
  });
  sorted.forEach((f) => {
    const isManualOnly = !f.sampleOps || f.sampleOps.length === 0;
    const card = document.createElement('article');
    card.className = 'finding' + (auditCollapsed.has(f.kind) ? ' is-collapsed' : '');
    card.dataset.kind = f.kind;
    const head = document.createElement('div');
    head.className = 'finding-head';
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.className = 'finding-check';
    chk.checked = auditSelectedKinds.has(f.kind);
    chk.setAttribute('aria-label', 'Include ' + f.title + ' in cleanup');
    // All kinds are selectable; manual-only kinds produce no ops but inform AI/preview note.
    chk.title = isManualOnly
      ? 'Manual only — will be noted in preview, no auto-delete'
      : 'Include in cleanup plan';
    chk.addEventListener('change', () => {
      if (chk.checked) auditSelectedKinds.add(f.kind);
      else auditSelectedKinds.delete(f.kind);
      // Sync per-folder checkboxes so unchecking the card disables row-level controls.
      if (f.kind === 'broken') {
        // Broken uses derived master (per-row is source of truth) — never disable rows.
        // Master toggles all visible tiers, and indeterminate reflects partial selection.
        const cardEl = chk.closest('.finding') as HTMLElement | null;
        if (cardEl) {
          const ex = excludedFor(f.kind);
          const visible = (f.items || []).filter(
            (it) => brokenFilterTier === 'all' || brokenTierForItem(it) === brokenFilterTier,
          );
          if (chk.checked) {
            visible.forEach((it) => ex.delete(it.id));
            cardEl.querySelectorAll('.broken-row').forEach((r) => {
              const cb = r.querySelector('.broken-check') as HTMLInputElement | null;
              if (cb) {
                cb.checked = true;
                cb.disabled = false;
              }
              r.classList.remove('is-excluded');
              r.classList.remove('is-disabled');
            });
          } else {
            visible.forEach((it) => ex.add(it.id));
            cardEl.querySelectorAll('.broken-row').forEach((r) => {
              const cb = r.querySelector('.broken-check') as HTMLInputElement | null;
              if (cb) cb.checked = false;
              r.classList.add('is-excluded');
            });
          }
          chk.indeterminate = false;
          const countInBroken = cardEl.querySelector(
            '.broken-controls .empty-count',
          ) as HTMLElement | null;
          if (countInBroken) {
            const eff = (f.items || []).filter((x) => !ex.has(x.id)).length;
            countInBroken.textContent = eff + ' of ' + f.count + ' selected';
          }
          const delBtn = cardEl.querySelector(
            '.broken-delete-selected',
          ) as HTMLButtonElement | null;
          if (delBtn) {
            const eff = (f.items || []).filter((x) => !ex.has(x.id)).length;
            delBtn.textContent = 'Delete selected (' + eff + ')';
            delBtn.disabled = eff === 0;
          }
          // Per-group delete buttons stay in sync.
          cardEl.querySelectorAll('.broken-group').forEach((g) => {
            const tier = (g as HTMLElement).dataset.tier as BrokenTier;
            const list = (f.items || []).filter((it) => brokenTierForItem(it) === tier);
            const avail = list.filter((x) => !ex.has(x.id)).length;
            const btn = g.querySelector(
              '.broken-group-actions .danger',
            ) as HTMLButtonElement | null;
            if (btn) {
              btn.textContent = `Delete (${avail})`;
              btn.disabled = avail === 0;
            }
          });
        }
      } else if (f.kind === 'empty_folders') {
        const cardEl = chk.closest('.finding') as HTMLElement | null;
        const rows = cardEl
          ? (cardEl.querySelectorAll('.empty-row') as NodeListOf<HTMLElement>)
          : [];
        rows.forEach((r) => {
          const cb = r.querySelector('.empty-check') as HTMLInputElement | null;
          if (cb) cb.disabled = !chk.checked;
          r.classList.toggle('is-disabled', !chk.checked);
        });
        // Refresh count text inside empty controls without rebuilding the list.
        const countInEmpty = cardEl?.querySelector('.empty-count') as HTMLElement | null;
        if (countInEmpty) {
          const eff = chk.checked
            ? (f.items || []).filter((it) => !emptyFolderExcluded.has(it.id)).length
            : 0;
          countInEmpty.textContent = eff + ' of ' + f.count + ' selected';
        }
        // Keep the per-section delete button in sync with the master.
        const delBtn = cardEl?.querySelector('.empty-delete-selected') as HTMLButtonElement | null;
        if (delBtn) {
          const eff = chk.checked
            ? (f.items || []).filter((it) => !emptyFolderExcluded.has(it.id)).length
            : 0;
          delBtn.textContent = 'Delete selected (' + eff + ')';
          delBtn.disabled = eff === 0;
          delBtn.setAttribute('aria-label', 'Delete ' + eff + ' selected empty folders now');
        }
      } else {
        // Generic findings: disable per-item checkboxes and bulk button when master is off.
        const cardEl = chk.closest('.finding') as HTMLElement | null;
        if (cardEl) {
          const itemRows = cardEl.querySelectorAll('.finding-item-row');
          itemRows.forEach((r) => {
            const cb = r.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
            if (cb) cb.disabled = !chk.checked;
            r.classList.toggle('is-disabled', !chk.checked);
          });
          const genCount = cardEl.querySelector('.empty-count') as HTMLElement | null;
          if (genCount) {
            const ex = excludedFor(f.kind);
            const eff = chk.checked ? (f.items || []).filter((x) => !ex.has(x.id)).length : 0;
            genCount.textContent = eff + ' of ' + f.count + ' selected';
          }
          const bulkBtn = cardEl.querySelector(
            '.finding-bulk-btn, .finding-bulk-row .toolbar-btn',
          ) as HTMLButtonElement | null;
          if (bulkBtn) {
            const ex = excludedFor(f.kind);
            const eff = chk.checked ? (f.items || []).filter((x) => !ex.has(x.id)).length : 0;
            bulkBtn.disabled = eff === 0;
            bulkBtn.textContent = bulkActionLabelFor(
              f,
              (f.sampleOps || []).filter((op: ChatOp) => {
                if (!chk.checked) return false;
                if (op.op === 'delete_bookmark' || op.op === 'rename_bookmark')
                  return !ex.has((op as { bookmarkId: string }).bookmarkId);
                if (op.op === 'delete_folder')
                  return !ex.has((op as { folderId: string }).folderId);
                return true;
              }).length,
            );
          }
        }
      }
      refreshLocalCleanupPreview();
      if (countEl)
        countEl.textContent =
          filtered.length +
          ' of ' +
          audit.findings.length +
          ' shown · ' +
          auditSelectedKinds.size +
          ' checked';
      updateAuditSticky();
    });
    const title = document.createElement('span');
    title.className = 'finding-title';
    title.textContent = f.title;
    const badge = document.createElement('span');
    badge.className = 'finding-count sev-' + f.severity;
    badge.textContent = String(f.count);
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
    head.appendChild(chk);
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
      if ((e.target as HTMLElement).closest('input, button')) return;
      toggleFindingCollapsed(f.kind);
    });
    card.appendChild(head);
    const body = document.createElement('div');
    body.className = 'finding-body';
    const desc = document.createElement('p');
    desc.className = 'finding-desc';
    desc.textContent = f.description;
    body.appendChild(desc);
    // Empty folders keeps its rich review list; broken gets grouped tiered triage; other deletable findings get per-item checkboxes + bulk delete.
    if (f.kind === 'empty_folders') {
      appendEmptyFolderControls(body, f);
    } else if (f.kind === 'broken') {
      appendBrokenControls(body, f);
    } else {
      appendGenericFindingControls(body, f);
    }
    card.appendChild(body);
    wrap.appendChild(card);
  });
  updateAuditSticky();
}

// Hide the cleanup preview card and clear its state.
function hideAuditCleanupPlan(): void {
  const card = $('auditCleanupCard') as HTMLElement | null;
  if (card) card.hidden = true;
  const list = $('auditCleanupList') as HTMLElement | null;
  if (list) list.innerHTML = '';
  const summary = $('auditCleanupSummary') as HTMLElement | null;
  if (summary) summary.textContent = '';
  const title = $('auditCleanupTitle') as HTMLElement | null;
  if (title) title.textContent = 'Cleanup preview — review before applying';
  const proj = $('auditProjected') as HTMLElement | null;
  if (proj) proj.textContent = '';
  const bulk = $('auditBulkHint') as HTMLElement | null;
  if (bulk) bulk.textContent = '';
  pendingAuditPlan = null;
  const err = $('auditApplyError') as HTMLElement | null;
  if (err) err.textContent = '';
  updateAuditSticky();
}

// Show a cleanup plan in the preview card (reuses chat-action visuals).
function showAuditCleanupPlan(plan: BookmarkChatPlan): void {
  pendingAuditPlan = plan;
  const card = $('auditCleanupCard') as HTMLElement | null;
  const list = $('auditCleanupList') as HTMLElement | null;
  const summary = $('auditCleanupSummary') as HTMLElement | null;
  const title = $('auditCleanupTitle') as HTMLElement | null;
  const proj = $('auditProjected') as HTMLElement | null;
  const bulk = $('auditBulkHint') as HTMLElement | null;
  const applyBtn = $('auditApplyBtn') as HTMLButtonElement | null;
  if (!card || !list) return;
  list.innerHTML = '';
  if (summary) summary.textContent = plan.answer || 'Review the actions below.';
  // Dynamic title counts + projected health.
  const delCount = (plan.actions || []).filter(
    (a) => a.op === 'delete_bookmark' || a.op === 'delete_folder',
  ).length;
  const moveCount = (plan.actions || []).filter(
    (a) => a.op === 'move_bookmark' || a.op === 'move_folder',
  ).length;
  const editCount = (plan.actions || []).filter(
    (a) => a.op === 'rename_bookmark' || a.op === 'rename_folder',
  ).length;
  const createCount = (plan.actions || []).filter(
    (a) => a.op === 'create_folder' || a.op === 'create_bookmark',
  ).length;
  const totalOps = (plan.actions || []).length;
  if (title) {
    const parts: string[] = [];
    if (delCount) parts.push(delCount + ' deletes');
    if (moveCount) parts.push(moveCount + ' moves');
    if (editCount) parts.push(editCount + ' edits');
    if (createCount) parts.push(createCount + ' creates');
    title.textContent = totalOps
      ? 'Cleanup preview — ' + parts.join(', ') + ' (' + totalOps + ' ops)'
      : 'Cleanup preview — review before applying';
  }
  if (proj && lastAudit) {
    const p = projectHealthAfterCleanup(lastAudit, auditSelectedKinds);
    proj.textContent =
      'Projected health after cleanup: ' +
      p.score +
      '/100 (' +
      p.grade +
      ')' +
      (p.delta ? ' (+' + p.delta + ')' : '');
  }
  if (bulk) {
    bulk.textContent =
      totalOps > 20 ? 'Bulk operation — apply will run each step with per-op error handling.' : '';
  }
  if (!plan.actions || plan.actions.length === 0) {
    if (applyBtn) applyBtn.disabled = true;
    card.hidden = false;
    const hasManual = auditSelectedKinds.size > 0;
    const empty = document.createElement('div');
    empty.className = 'muted';
    empty.textContent = hasManual
      ? 'Selected findings need manual review — no safe batch deletes. Try "Ask AI" for nuanced plan.'
      : 'No safe actions — choose checkboxes above and regenerate, or ask AI.';
    list.appendChild(empty);
    updateAuditSticky();
    return;
  }
  plan.actions.forEach((op) => {
    const li = document.createElement('li');
    li.className =
      'chat-action' + (op.op === 'delete_bookmark' || op.op === 'delete_folder' ? ' danger' : '');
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
                  : op.op === 'delete_bookmark' || op.op === 'delete_folder'
                    ? 'Delete'
                    : 'Action';
    const tag = document.createElement('span');
    tag.className = 'op-tag';
    tag.textContent = kind;
    const txt = document.createElement('span');
    txt.className = 'op-text';
    // Reuse describeChatOp when possible; fallback to JSON for unknown ids.
    try {
      txt.textContent = describeChatOp(op);
    } catch {
      txt.textContent = JSON.stringify(op).slice(0, 180);
    }
    li.appendChild(tag);
    li.appendChild(txt);
    list.appendChild(li);
  });
  card.hidden = false;
  if (applyBtn) applyBtn.disabled = false;
  updateAuditSticky();
}

// Rebuild a local cleanup preview from the current checkbox selection.
// Empty-folders ops are filtered through per-folder exclusions so unticked placeholders are kept.
function refreshLocalCleanupPreview(): void {
  if (!lastAudit) return;
  const allChecked = (lastAudit.findings || []).filter((f) => auditSelectedKinds.has(f.kind));
  const selected = allChecked.filter((f) => f.sampleOps && f.sampleOps.length);
  const hasManualChecked = allChecked.some((f) => !f.sampleOps || f.sampleOps.length === 0);
  if (allChecked.length === 0) {
    hideAuditCleanupPlan();
    return;
  }
  // Include tracking/broken etc. already in audit.sampleOps; dedupe.
  const seen = new Set<string>();
  const ops: ChatOp[] = [];
  selected.forEach((f) => {
    (f.sampleOps || []).forEach((op) => {
      // Per-item exclusions from row unticks (empty folders + duplicates/broken/tracking).
      const exSet = excludedFor(f.kind);
      if (op.op === 'delete_folder' && exSet.has((op as { folderId: string }).folderId)) return;
      if (op.op === 'delete_bookmark' && exSet.has((op as { bookmarkId: string }).bookmarkId))
        return;
      if (op.op === 'rename_bookmark' && exSet.has((op as { bookmarkId: string }).bookmarkId))
        return;
      const sig = JSON.stringify(op);
      if (!seen.has(sig)) {
        seen.add(sig);
        ops.push(op);
      }
    });
  });
  if (ops.length === 0) {
    // Only manual finds checked — show empty preview with AI hint instead of hiding.
    const plan: BookmarkChatPlan = {
      answer: hasManualChecked
        ? 'Selected findings need manual review (stale, untitled, etc.). No safe batch deletes — ask AI for a plan or review manually above.'
        : 'No safe actions for the selected findings.',
      actions: [],
      note: 'Local — manual findings require human decision.',
      source: 'fallback',
    };
    showAuditCleanupPlan(plan);
    return;
  }
  const kinds = selected.map((f) => f.title).join(', ');
  const plan: BookmarkChatPlan = {
    answer:
      'Local cleanup: ' +
      ops.length +
      ' action' +
      (ops.length === 1 ? '' : 's') +
      ' for ' +
      kinds +
      '. Apply reviews each step; undo via toast restore.',
    actions: ops,
    note: 'Local — tick findings above to include them.',
    source: 'fallback',
  };
  showAuditCleanupPlan(plan);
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
    // Scope subsequent audit + cleanup to the newly picked bucket without clearing selection.
    handleRunAudit();
  } else {
    hideAuditCleanupPlan();
  }
}

// Label for the active chat bucket as shown in the hint row.
// Chat stays in its selected bucket until the user switches; history is kept.
function chatBucketLabel(b: 'all' | 'account' | 'device'): string {
  if (b === 'all') return 'All — both buckets';
  if (b === 'account') return 'Account (synced)';
  return 'Device (local)';
}

// Sync chat bucket segmented control and hint.
function syncChatBucketUI(): void {
  const btns = Array.from(document.querySelectorAll<HTMLButtonElement>('#chatSection .seg-btn'));
  btns.forEach((b) => {
    const active = b.dataset.chatBucket === chatBucket;
    b.classList.toggle('is-active', active);
    b.setAttribute('aria-selected', String(active));
  });
  const hint = $('chatBucketHint') as HTMLElement | null;
  if (hint) hint.textContent = chatBucketLabel(chatBucket);
  const chatHint = $('chatHint') as HTMLElement | null;
  if (chatHint && lastTree) {
    const snap = buildChatSnapshot();
    chatHint.textContent =
      snap.folders.length +
      ' folders · ' +
      snap.bookmarks.length +
      ' bookmarks ' +
      '(' +
      chatBucketLabel(chatBucket) +
      ')';
  }
}

// Change chat bucket; updates next chat snapshot, shows banner, and refreshes suggestions.
function setChatBucket(next: 'all' | 'account' | 'device'): void {
  if (chatBucket === next) return;
  const prev = chatBucket;
  chatBucket = next;
  syncChatBucketUI();
  // Refresh hint immediately so counts reflect new bucket.
  const snap = buildChatSnapshot();
  chatNearBottom = true;
  renderChatSuggestions();
  const chatHint = $('chatHint') as HTMLElement | null;
  if (chatHint)
    chatHint.textContent =
      snap.folders.length +
      ' folders · ' +
      snap.bookmarks.length +
      ' bookmarks (' +
      chatBucketLabel(chatBucket) +
      ')';
  if (snap.bookmarks.length === 0 && chatBucket !== 'all') {
    const hint = $('chatBucketHint') as HTMLElement | null;
    if (hint)
      hint.textContent =
        chatBucket === 'account'
          ? 'Account (synced) — no bookmarks in this bucket'
          : 'Device (local) — no bookmarks in this bucket';
  }
  const prevLabel = prev === 'all' ? 'All' : prev === 'account' ? 'Account' : 'Device';
  const nextLabel = next === 'all' ? 'All' : next === 'account' ? 'Account' : 'Device';
  appendChatBanner(
    `Switched to ${nextLabel} — prior replies were scoped to ${prevLabel}. New answers will use ${nextLabel} only.`,
  );
  // Keep search filter; re-apply to new snapshot context is not needed (existing bubbles stay).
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
    const scoped = filterTreeByBucket(tree, auditBucket);
    const audit = analyzeTree(scoped, Date.now(), auditBucket);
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
  hideAuditCleanupPlan();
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

// Ask Muse (background) for an AI cleanup plan; falls back to rule plan when offline.
function handleAICleanup(): void {
  const err = $('auditError') as HTMLElement | null;
  if (err) err.textContent = '';
  setAuditBusy(true);
  hideAuditCleanupPlan();
  const doFallback = (): void => {
    if (!lastAudit) {
      // No audit yet — run one first, then plan.
      handleRunAudit();
      setTimeout(() => {
        if (lastAudit) {
          const plan = planCleanupFallback(lastAudit);
          if (plan) showAuditCleanupPlan(plan);
        }
        setAuditBusy(false);
      }, 400);
      return;
    }
    const plan = planCleanupFallback(lastAudit);
    showAuditCleanupPlan(plan);
    const note = $('auditAiNote') as HTMLElement | null;
    if (note) {
      note.hidden = false;
      note.textContent =
        'Offline / not configured — showing rule-based suggestions. Configure Muse key in Settings for AI planning.';
    }
    setAuditBusy(false);
  };
  send({ type: 'AI_CLEANUP_PREVIEW', bucket: auditBucket })
    .then((r: PanelResponse) => {
      if (r.ok && r.chatPlan) {
        const plan = r.chatPlan as BookmarkChatPlan;
        showAuditCleanupPlan(plan);
        const note = $('auditAiNote') as HTMLElement | null;
        if (note) {
          note.hidden = false;
          note.textContent = plan.answer || 'AI plan ready.';
        }
        setAuditBusy(false);
        return;
      }
      if (r.error === 'unknown message') {
        // Stale background — use local rule plan.
        if (lastAudit) {
          const plan = buildRuleCleanupPlan(lastAudit);
          showAuditCleanupPlan(plan);
          const note = $('auditAiNote') as HTMLElement | null;
          if (note) {
            note.hidden = false;
            note.textContent =
              'Background is older — showing local rule-based plan. Reload the extension to enable AI cleanup.';
          }
          setAuditBusy(false);
        } else {
          doFallback();
        }
        return;
      }
      if (err) err.textContent = r.error || 'AI cleanup failed.';
      setAuditBusy(false);
    })
    .catch(() => {
      doFallback();
    });
}

// Apply the previewed audit cleanup plan, then refresh Browse + Audit.
function applyAuditCleanupPlan(): void {
  if (!pendingAuditPlan) return;
  const plan = pendingAuditPlan;
  const err = $('auditApplyError') as HTMLElement | null;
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
    showToast(
      'Cleanup applied ' +
        applied +
        ' change(s).' +
        (errs.length ? ' Errors: ' + errs.join('; ') : ''),
      () => {
        refreshTree();
        refreshCategories();
        handleRunAudit();
      },
    );
    hideAuditCleanupPlan();
    refreshTree();
    refreshCategories();
    // Re-audit after a tick so counts reflect applied deletes.
    setTimeout(() => handleRunAudit(), 350);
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

/* ---------- Existing organize/capture/verify helpers (unchanged contracts) ---------- */

// Open the Options page; keeps settings out of the narrow side panel.
function openOptionsPage(): void {
  // chrome.runtime.openOptionsPage opens options.html declared in the manifest.
  chrome.runtime.openOptionsPage().catch(() => {});
}

// Render category list and the Move-elsewhere dropdown from the latest categories.
function renderCategories(cats: Category[]): void {
  const ul = $('categories') as HTMLUListElement;
  ul.innerHTML = '';
  (cats || []).forEach((c: Category) => {
    const li = document.createElement('li');
    li.textContent = c.title;
    ul.appendChild(li);
  });
  const sel = $('moveSelect') as HTMLSelectElement;
  sel.innerHTML = '';
  (cats || []).forEach((c: Category) => {
    const o = document.createElement('option');
    o.value = c.id;
    o.textContent = c.title;
    sel.appendChild(o);
  });
}

// Re-fetch categories from the background after capture/organize/verify changes.
function refreshCategories(): void {
  send({ type: 'GET_CATEGORIES' }).then((r: PanelResponse) => {
    if (r && r.ok) renderCategories(r.categories || []);
  });
}

// Show or hide the Verify card for the latest auto-moved bookmark.
function renderPending(p: PendingVerification | null): void {
  cachedPending = p || null;
  const card = $('verifyCard');
  if (!p) {
    card.hidden = true;
    return;
  }
  card.hidden = false;
  $('verifyText').textContent = 'Moved "' + p.title + '" to ' + p.targetParentName + '.';
  $('verifyReason').textContent = (p.source ? '[' + p.source + '] ' : '') + (p.reason || '');
}

// Check for a pending verification from storage; called on open and after updates.
function refreshPending(): void {
  send({ type: 'GET_PENDING' }).then((r: PanelResponse) => {
    renderPending(r && r.ok ? r.pending || null : null);
  });
}

// Show the organize preview diff and enable Apply only when there are operations.
function showPreview(plan: OrganizePlan | null): void {
  lastPlan = plan && plan.operations ? plan : null;
  const pre = $('organizePreview');
  if (!lastPlan) {
    pre.hidden = true;
    ($('applyBtn') as HTMLButtonElement).disabled = true;
    return;
  }
  pre.hidden = false;
  pre.textContent =
    JSON.stringify(plan, null, 2) + (plan && plan.note ? '\n\nNote: ' + plan.note : '');
  ($('applyBtn') as HTMLButtonElement).disabled =
    plan && plan.operations ? plan.operations.length === 0 : true;
}

// Keyboard + roving-focus navigation for the tree (WAI-ARIA tree pattern).
function handleTreeKeydown(e: KeyboardEvent): void {
  const target = e.target as HTMLElement;
  if (!target.closest || !target.closest('#bookmarkTree')) return;
  // Ignore keys inside buttons/inputs inside the tree.
  if (
    target.tagName === 'INPUT' ||
    target.tagName === 'SELECT' ||
    (target.tagName === 'BUTTON' && target.classList.contains('mini-btn'))
  ) {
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

// Wire all buttons to background calls; also refresh on tab-switch style updates.
function bind(): void {
  ($('openSettingsBtn') as HTMLButtonElement).addEventListener('click', openOptionsPage);
  ($('refreshCats') as HTMLButtonElement).addEventListener('click', () => {
    refreshCategories();
  });
  ($('previewBtn') as HTMLButtonElement).addEventListener('click', () => {
    $('organizeError').textContent = '';
    const prompt = ($('organizePrompt') as HTMLTextAreaElement).value.trim();
    if (!prompt) {
      $('organizeError').textContent = 'Type a prompt first.';
      return;
    }
    send({ type: 'ORGANIZE_PREVIEW', userPrompt: prompt }).then((r: PanelResponse) => {
      if (!r.ok) {
        $('organizeError').textContent = r.error || 'preview failed';
        return;
      }
      showPreview(r.plan || null);
    });
  });
  ($('applyBtn') as HTMLButtonElement).addEventListener('click', () => {
    if (!lastPlan) return;
    $('organizeError').textContent = '';
    send({ type: 'APPLY_ORGANIZE', plan: lastPlan }).then((r: PanelResponse) => {
      if (!r.ok) {
        $('organizeError').textContent = r.error || 'apply failed';
        return;
      }
      $('organizeError').textContent =
        'Applied ' + (r.result ? r.result.applied : 0) + ' operation(s).';
      showPreview(null);
      refreshCategories();
      refreshTree();
      refreshPending();
    });
  });
  ($('keepBtn') as HTMLButtonElement).addEventListener('click', () => {
    $('verifyError').textContent = '';
    send({ type: 'KEEP_PENDING' }).then((r: PanelResponse) => {
      if (r.ok) renderPending(null);
      else $('verifyError').textContent = r.error || '';
    });
  });
  ($('undoBtn') as HTMLButtonElement).addEventListener('click', () => {
    $('verifyError').textContent = '';
    send({ type: 'UNDO_PENDING' }).then((r: PanelResponse) => {
      if (r.ok) renderPending(null);
      else $('verifyError').textContent = r.error || '';
    });
  });
  ($('moveBtn') as HTMLButtonElement).addEventListener('click', () => {
    $('verifyError').textContent = '';
    const to = ($('moveSelect') as HTMLSelectElement).value;
    if (!to) {
      $('verifyError').textContent = 'Pick a folder.';
      return;
    }
    send({ type: 'MOVE_PENDING', toFolderId: to }).then((r: PanelResponse) => {
      if (r.ok) {
        renderPending(null);
        refreshCategories();
        refreshTree();
      } else $('verifyError').textContent = r.error || '';
    });
  });
  ($('captureBtn') as HTMLButtonElement).addEventListener('click', () => {
    $('captureError').textContent = '';
    send({ type: 'CAPTURE' }).then((r: PanelResponse) => {
      if (r.ok) {
        renderPending(r.pending || null);
        refreshCategories();
        refreshTree();
      } else $('captureError').textContent = r.error || 'capture failed';
    });
  });
  // --- Hierarchy browser bindings ---
  const refreshBtn = $('refreshTreeBtn') as HTMLButtonElement | null;
  if (refreshBtn)
    refreshBtn.addEventListener('click', () => {
      refreshTree();
    });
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
  };
  segBtns.forEach((b: HTMLButtonElement) =>
    b.addEventListener('click', () => setBucket(b.dataset.filter as 'all' | 'account' | 'device')),
  );
  // Sync browse bucket UI to the default (account) on first load.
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
  // Chat bucket segmented control — scopes chat snapshot to all/account/device.
  const chatSegBtns = Array.from(
    document.querySelectorAll<HTMLButtonElement>('#chatSection .seg-btn'),
  );
  chatSegBtns.forEach((b) =>
    b.addEventListener('click', () =>
      setChatBucket(b.dataset.chatBucket as 'all' | 'account' | 'device'),
    ),
  );
  syncChatBucketUI();
  // Tree keyboard navigation.
  const treeEl = $('bookmarkTree') as HTMLElement | null;
  if (treeEl) treeEl.addEventListener('keydown', handleTreeKeydown);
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
  // Segmented arrow-key navigation (a11y) for chat buckets — mirrors audit pattern.
  chatSegBtns.forEach((b, idx) => {
    b.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      const dir = e.key === 'ArrowRight' ? 1 : -1;
      const next = chatSegBtns[(idx + dir + chatSegBtns.length) % chatSegBtns.length];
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
  const aiCleanupBtn = $('aiCleanupBtn') as HTMLButtonElement | null;
  const auditApplyBtn = $('auditApplyBtn') as HTMLButtonElement | null;
  const auditDiscardBtn = $('auditDiscardBtn') as HTMLButtonElement | null;
  if (runAuditBtn) runAuditBtn.addEventListener('click', handleRunAudit);
  if (aiCleanupBtn) aiCleanupBtn.addEventListener('click', handleAICleanup);
  if (auditApplyBtn) auditApplyBtn.addEventListener('click', applyAuditCleanupPlan);
  if (auditDiscardBtn)
    auditDiscardBtn.addEventListener('click', () => {
      hideAuditCleanupPlan();
      const note = $('auditAiNote') as HTMLElement | null;
      if (note) note.hidden = true;
    });
  // Health explainer toggle.
  const healthInfo = $('healthInfoBtn') as HTMLButtonElement | null;
  const breakdown = $('healthBreakdown') as HTMLDetailsElement | null;
  if (healthInfo && breakdown) {
    healthInfo.addEventListener('click', () => {
      const isOpen = breakdown.open;
      breakdown.open = !isOpen;
      healthInfo.setAttribute('aria-expanded', String(!isOpen));
    });
  }
  // Findings filter + legend actions.
  const findingsSearch = $('auditFindingsSearch') as HTMLInputElement | null;
  const clearFindings = $('clearAuditFindingsSearch') as HTMLButtonElement | null;
  if (findingsSearch) {
    findingsSearch.addEventListener('input', () => {
      auditFindingsFilter = (findingsSearch.value || '').trim();
      if (clearFindings) clearFindings.hidden = !auditFindingsFilter;
      if (lastAudit) renderFindings(lastAudit);
    });
    findingsSearch.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        findingsSearch.value = '';
        auditFindingsFilter = '';
        if (clearFindings) clearFindings.hidden = true;
        if (lastAudit) renderFindings(lastAudit);
      }
    });
  }
  if (clearFindings) {
    clearFindings.addEventListener('click', () => {
      if (!findingsSearch) return;
      findingsSearch.value = '';
      auditFindingsFilter = '';
      clearFindings.hidden = true;
      if (lastAudit) renderFindings(lastAudit);
      findingsSearch.focus();
    });
  }
  const expandAll = $('auditExpandAll') as HTMLButtonElement | null;
  const collapseAll = $('auditCollapseAll') as HTMLButtonElement | null;
  const selectAll = $('auditSelectAllBtn') as HTMLButtonElement | null;
  if (expandAll)
    expandAll.addEventListener('click', () => {
      auditCollapsed.clear();
      if (lastAudit) renderFindings(lastAudit);
    });
  if (collapseAll)
    collapseAll.addEventListener('click', () => {
      (lastAudit?.findings || []).forEach((f) => auditCollapsed.add(f.kind));
      if (lastAudit) renderFindings(lastAudit);
    });
  if (selectAll)
    selectAll.addEventListener('click', () => {
      if (!lastAudit) return;
      (lastAudit.findings || []).forEach((f) => {
        if (f.sampleOps && f.sampleOps.length) auditSelectedKinds.add(f.kind);
      });
      refreshLocalCleanupPreview();
      renderFindings(lastAudit);
    });
  // Sticky bar actions.
  const stickyGen = $('auditStickyGenerate') as HTMLButtonElement | null;
  const stickyJump = $('auditStickyJump') as HTMLButtonElement | null;
  if (stickyGen)
    stickyGen.addEventListener('click', () => {
      refreshLocalCleanupPreview();
      const card = $('auditCleanupCard') as HTMLElement | null;
      if (card && !card.hidden) card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
  if (stickyJump)
    stickyJump.addEventListener('click', () => {
      const card = $('auditCleanupCard') as HTMLElement | null;
      if (card) card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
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
  // Seed audit history for sparkline on first load.
  try {
    chrome.storage.local
      .get(AUDIT_HISTORY_KEY)
      .then((r) => {
        const h = Array.isArray(r[AUDIT_HISTORY_KEY]) ? r[AUDIT_HISTORY_KEY] : [];
        auditHistoryCache = h.slice(-10);
        renderSparkline();
      })
      .catch(() => {
        // ignore missing history
      });
  } catch {
    // ignore storage read failures
  }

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
    if (e.key === 'Escape') closeMovePicker();
  });
  document.addEventListener(
    'click',
    (e: MouseEvent) => {
      const picker = $('movePicker') as HTMLElement | null;
      if (!picker || picker.hidden) return;
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (target.closest('#movePicker')) return;
      if (target.closest('.move-btn')) return;
      closeMovePicker();
    },
    false,
  );
  // chrome.runtime.onMessage hears background notifyPanel pings (e.g. shortcut capture).
  chrome.runtime.onMessage.addListener((msg: BackgroundNotification) => {
    if (msg && msg.type === 'PENDING_UPDATED') {
      refreshPending();
      refreshCategories();
    }
    if (msg && (msg.type === 'TREE_CHANGED' || msg.type === 'BOOKMARKS_CHANGED')) {
      // Any bookmark-tree mutation (manual or external) re-loads the hierarchy.
      refreshTree();
    }
  });
  // chrome.storage.onChanged catches out-of-band pending clears (e.g. another panel).
  chrome.storage.onChanged.addListener(
    (changes: { [key: string]: chrome.storage.StorageChange }, area: string) => {
      if (area === 'local' && changes[K.pending]) refreshPending();
    },
  );
}

// Initial load: fill categories/verify + hierarchy + empty chat, then enable the buttons.
refreshCategories();
refreshPending();
refreshTree();
bind();
syncChatBucketUI();
renderChatEmpty();
renderChatSuggestions();
updateChatInputState();
