/* Side-panel controller: hierarchy browser (1) + organize/capture (2), both collapsible. */
import './style.css';
import { STORAGE_KEYS as K } from '../../lib/defaults';

// Shorthand for getElementById; keeps UI wiring terse.
function $(id: string): HTMLElement {
  return document.getElementById(id) as HTMLElement;
}
// Send a message to the background worker and unwrap its reply as a Promise.
function send(msg: PanelRequest): Promise<PanelResponse> {
  return new Promise<PanelResponse>((resolve, reject) => {
    try {
      // chrome.runtime.sendMessage talks to the MV3 service worker for storage/settings.
      chrome.runtime.sendMessage(msg, (resp: PanelResponse) => {
        if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
        resolve(resp || { ok: false, error: 'No response.' });
      });
    } catch (e) {
      reject(e);
    }
  });
}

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
let bucketFilter: 'all' | 'account' | 'device' = 'all';
// Dragged bookmark id during HTML5 drag-and-drop (folder drag uses same field for folder id).
let dragId: string | null = null;
// Type of dragged node ('bookmark' | 'folder') so dragover/drop can validate.
let dragType: 'bookmark' | 'folder' | null = null;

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
  // isEmptyMobileFolder is defined later; hoisted via function declaration order in module.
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

// Build flattened FolderOption list client-side so Move selects stay in sync.
// Uses children/url fallback when Chrome omits `type` on some nodes.
function isFolderNode(n: ChromeBookmarkNode): boolean {
  if (n.type === 'folder') return true;
  if (n.type === 'bookmark') return false;
  // No type: presence of children and absence of url indicates a folder.
  return Boolean(n.children && !n.url);
}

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

// Apply a fetched tree to state and re-render; extracts the first-load auto-expand.
function applyTree(tree: ChromeBookmarkNode[]): void {
  lastTree = tree || [];
  folderOptions = buildFolderOptions(lastTree);
  // First load: expand all folders so bookmarks are visible without extra clicks.
  // The user can collapse any folder with its toggle.
  if (expandedFolders.size === 0 && lastTree.length) {
    const expandAll = (n: ChromeBookmarkNode): void => {
      // Use robust folder detection so nested folders expand even if type varies.
      if (isFolderNode(n) && n.id !== '0') expandedFolders.add(n.id);
      (n.children || []).forEach(expandAll);
    };
    (lastTree || []).forEach(expandAll);
    // Keep bar/root expanded even if walk missed them due to shape.
    const barId = findBookmarksBarId(lastTree);
    expandedFolders.add(barId);
    const rootChildren = lastTree[0] ? lastTree[0].children || [] : lastTree;
    rootChildren.forEach((n: ChromeBookmarkNode) => {
      if (isFolderNode(n) && n.type !== 'bookmark') expandedFolders.add(n.id);
      else if (n.type === 'folder') expandedFolders.add(n.id);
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

/* ---------- Rendering ---------- */

// Render the full hierarchy into #bookmarkTree, grouped by bucket.
// Chrome merges two stores into one tree: "In my Google account" (synced) and
// "Only on this device" (local). When titles collide (two "Bookmarks bar" etc.)
// they are different ids — we surface them as two buckets, not merged.
function renderBookmarkTree(): void {
  const container = $('bookmarkTree') as HTMLElement;
  if (!container) return;
  container.innerHTML = '';
  updateTreeCount();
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
    else if (occ === 1) bucketNodes.device.push(n);
    else bucketNodes.device.push(n); // 3rd+ also to device to keep total
  });
  const hasTwoBuckets = bucketNodes.account.length > 0 && bucketNodes.device.length > 0;
  const bucketsToShow: Array<{
    key: 'account' | 'device';
    label: string;
    nodes: ChromeBookmarkNode[];
  }> = [];
  if (bucketFilter === 'all') {
    if (hasTwoBuckets) {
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
  bucketsToShow.forEach((b) => {
    if (b.label) {
      const head = document.createElement('div');
      head.className = 'bucket-header';
      head.textContent = b.label;
      container.appendChild(head);
      if (b.nodes.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'muted bucket-empty';
        empty.textContent = 'No bookmarks in this bucket.';
        container.appendChild(empty);
        return;
      }
    } else if (b.nodes.length === 0 && !bucketFilter) {
      return;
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

// Render a folder: collapsible header + children container; header is a drop target.
function renderFolder(node: ChromeBookmarkNode): HTMLElement {
  const wrapper = document.createElement('div');
  wrapper.className = 'tree-node folder-node';
  wrapper.dataset.id = node.id;

  const hasChildren = (node.children || []).length > 0;
  const expanded = expandedFolders.has(node.id) || Boolean(treeFilter && hasChildren);
  if (treeFilter && hasChildren) expandedFolders.add(node.id);

  // Header — click toggles, drag-over highlights as a move target.
  const header = document.createElement('div');
  header.className = 'folder-header';
  header.dataset.folderId = node.id;
  header.draggable = true; // folders can be dragged onto another folder to re-parent

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'toggle-btn';
  toggle.textContent = hasChildren ? (expanded ? '▾' : '▸') : '·';
  toggle.title = hasChildren ? (expanded ? 'Collapse' : 'Expand') : 'Empty folder';
  toggle.setAttribute(
    'aria-label',
    (expanded ? 'Collapse ' : 'Expand ') + (node.title || 'folder'),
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

  const title = document.createElement('span');
  title.className = 'folder-title';
  title.textContent = node.title || '(untitled)';
  title.title = node.id + (node.title ? ' — ' + node.title : '');

  const count = document.createElement('span');
  count.className = 'badge';
  const childCount = (node.children || []).length;
  count.textContent = childCount ? String(childCount) : '';

  // Per-folder actions: new sub-folder and delete subtree.
  const actions = document.createElement('span');
  actions.className = 'node-actions';

  const addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.className = 'mini-btn';
  addBtn.textContent = '+ Folder';
  addBtn.title = 'New folder in ' + (node.title || 'this folder');
  addBtn.addEventListener('click', (e: Event) => {
    e.stopPropagation();
    const name = window.prompt(
      'New folder name in "' + (node.title || 'folder') + '":',
      'New folder',
    );
    if (!name) return;
    createFolder(name.trim() || 'New folder', node.id)
      .then(() => refreshTree())
      .catch((err: Error) => {
        $('treeError').textContent = err.message;
      });
  });

  const delBtn = document.createElement('button');
  delBtn.type = 'button';
  delBtn.className = 'mini-btn danger';
  delBtn.textContent = '✕';
  delBtn.title = 'Delete folder and contents';
  delBtn.addEventListener('click', (e: Event) => {
    e.stopPropagation();
    const label = node.title || 'this folder';
    if (!window.confirm('Delete "' + label + '" and all its bookmarks? This cannot be undone.'))
      return;
    deleteFolder(node.id)
      .then(() => {
        expandedFolders.delete(node.id);
        refreshTree();
        refreshCategories();
      })
      .catch((err: Error) => {
        $('treeError').textContent = err.message;
      });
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
      try {
        e.dataTransfer.setData('text/' + node.id, 'folder');
      } catch {
        /* ignore: not all browsers accept custom mime */
      }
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
    const id = (e.dataTransfer && e.dataTransfer.getData('text/plain')) || dragId;
    const type = dragType;
    if (!id) return;
    if (id === node.id) return; // cannot drop onto itself
    // Do not allow dropping a folder into its own descendant.
    if (type === 'folder' && isDescendant(lastTree, id, node.id)) return;
    if (type === 'bookmark' || type === 'folder') {
      moveNode(id, node.id)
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

// Render a bookmark row: draggable, with Open link, Move-to select, and Delete.
function renderBookmark(node: ChromeBookmarkNode): HTMLElement {
  const row = document.createElement('div');
  row.className = 'bookmark-row';
  row.dataset.id = node.id;
  row.draggable = true;

  const handle = document.createElement('span');
  handle.className = 'drag-handle';
  handle.textContent = '⋮⋮';
  handle.title = 'Drag to move';

  const icon = document.createElement('span');
  icon.className = 'bm-icon';
  icon.textContent = '🔗';

  const link = document.createElement('a');
  link.href = node.url || '#';
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.className = 'bm-title';
  link.textContent = node.title || node.url || '(untitled)';
  link.title = node.url || '';

  const urlSpan = document.createElement('span');
  urlSpan.className = 'bm-url muted';
  // Show host + path truncated; full URL in title attribute.
  const short = (node.url || '').replace(/^https?:\/\//, '').slice(0, 42);
  urlSpan.textContent = short;
  urlSpan.title = node.url || '';

  // Compact Move pill — hover-revealed so rows stay single-line in narrow panel.
  const moveWrap = document.createElement('span');
  moveWrap.className = 'move-wrap';
  const sel = document.createElement('select');
  sel.className = 'move-select';
  sel.setAttribute('aria-label', 'Move "' + (node.title || 'bookmark') + '" to folder');
  sel.title = 'Move to… (or drag to folder)';
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = '↪';
  sel.appendChild(placeholder);
  folderOptions.forEach((opt: FolderOption) => {
    if (opt.id === node.parentId) return; // no need to move to current folder
    const o = document.createElement('option');
    o.value = opt.id;
    // Indent by depth so hierarchy is readable in the dropdown.
    o.textContent = '─'.repeat(opt.depth) + ' ' + opt.path;
    sel.appendChild(o);
  });
  sel.value = '';
  sel.addEventListener('change', () => {
    const dest = sel.value;
    if (!dest) return;
    moveNode(node.id, dest)
      .then(() => {
        expandedFolders.add(dest);
        refreshTree();
        refreshCategories();
      })
      .catch((err: Error) => {
        $('treeError').textContent = err.message;
      });
  });
  // Prevent row drag when interacting with the select.
  sel.addEventListener('mousedown', (e: Event) => e.stopPropagation());
  sel.addEventListener('click', (e: Event) => e.stopPropagation());
  moveWrap.appendChild(sel);

  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'mini-btn danger del-btn';
  del.textContent = '✕';
  del.title = 'Delete bookmark';
  del.addEventListener('click', (e: Event) => {
    e.stopPropagation();
    if (!window.confirm('Delete "' + (node.title || node.url || 'bookmark') + '"?')) return;
    deleteBookmark(node.id)
      .then(() => {
        refreshTree();
        refreshCategories();
      })
      .catch((err: Error) => {
        $('treeError').textContent = err.message;
      });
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
  row.appendChild(urlSpan);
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
  const search = $('treeSearch') as HTMLInputElement | null;
  if (search)
    search.addEventListener('input', () => {
      treeFilter = (search.value || '').trim();
      // When filtering, force-expand all folders so matches are visible.
      if (treeFilter) {
        const walk = (n: ChromeBookmarkNode): void => {
          if (n.type === 'folder') expandedFolders.add(n.id);
          (n.children || []).forEach(walk);
        };
        (lastTree || []).forEach(walk);
      }
      renderBookmarkTree();
    });
  const bucketSel = $('bucketSelect') as HTMLSelectElement | null;
  if (bucketSel)
    bucketSel.addEventListener('change', () => {
      const v = bucketSel.value as 'all' | 'account' | 'device';
      bucketFilter = v === 'account' || v === 'device' ? v : 'all';
      renderBookmarkTree();
    });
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

// Initial load: fill categories/verify + hierarchy, then enable the buttons.
refreshCategories();
refreshPending();
refreshTree();
bind();
