// Background bookmark helpers: chrome.bookmarks wrappers for folders, tree, and CRUD.
import {
  buildBucketOf,
  buildDuplicateInfo,
  normalizeUrl,
  splitTreeByBucket,
} from '../../lib/analysis';
import { assertFolderNameAllowed, isProtectedFolderNode } from '../../lib/protected';

// Check whether a node is a folder (tolerates missing `type`).
function isChromeFolderNode(n: ChromeBookmarkNode): boolean {
  if (n.type === 'folder') return true;
  if (n.type === 'bookmark') return false;
  return Boolean(n.children && !n.url);
}

// Recursively collect every folder under the given nodes into Category entries with path.
function collectCategories(nodes: ChromeBookmarkNode[], parentPath: string): Category[] {
  const out: Category[] = [];
  const walk = (list: ChromeBookmarkNode[], curPath: string): void => {
    (list || []).forEach((n: ChromeBookmarkNode) => {
      if (isChromeFolderNode(n) && n.id !== '0') {
        const path = curPath ? curPath + ' / ' + n.title : n.title;
        out.push({ id: n.id, title: n.title, parentId: n.parentId, path: path });
        walk(n.children || [], path);
      }
    });
  };
  walk(nodes || [], parentPath);
  return out;
}

export function listCategories(): Promise<Category[]> {
  return new Promise<Category[]>((resolve, reject) => {
    // chrome.bookmarks.getTree fetches the full tree; collect all folders under the bar (nested included).
    chrome.bookmarks.getTree((tree: chrome.bookmarks.BookmarkTreeNode[]) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      const nodes = tree as unknown as ChromeBookmarkNode[];
      const root: ChromeBookmarkNode =
        (nodes && nodes[0]) || ({ children: [] } as unknown as ChromeBookmarkNode);
      const bar: ChromeBookmarkNode | null = ((root.children || []).filter(
        (n: ChromeBookmarkNode) => n.type === 'folder',
      )[0] || null) as ChromeBookmarkNode | null;
      // Prefer all folders under the bookmarks bar; fall back to all folders anywhere.
      const categories =
        bar && bar.children
          ? collectCategories(bar.children || [], bar.title || '')
          : collectCategories(root.children || [], '');
      resolve(categories);
    });
  });
}

// All folders plus bar id for one bucket; capture classifies within this bucket only (nested included).
export function getBucketContext(
  bucket: 'account' | 'device',
): Promise<{ categories: Category[]; barId: string | null }> {
  return new Promise<{ categories: Category[]; barId: string | null }>((resolve, reject) => {
    // chrome.bookmarks.getTree returns the merged tree; split by first/second title occurrence.
    chrome.bookmarks.getTree((tree: chrome.bookmarks.BookmarkTreeNode[]) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      const nodes = tree as unknown as ChromeBookmarkNode[];
      const split = splitTreeByBucket(nodes || []);
      let bucketNodes = bucket === 'account' ? split.account : split.device;
      // Single-bucket profiles put everything in account; device falls back to account.
      if (!bucketNodes.length) bucketNodes = split.account;
      // The bar is the "Bookmarks bar" node within this bucket's top level.
      const bar =
        bucketNodes.filter((n: ChromeBookmarkNode) => {
          return (n.title || '').toLowerCase() === 'bookmarks bar';
        })[0] ||
        bucketNodes.filter((n: ChromeBookmarkNode) => n.type === 'folder')[0] ||
        null;
      const categories = bar ? collectCategories(bar.children || [], bar.title || '') : [];
      resolve({
        categories: categories,
        barId: bar ? bar.id : null,
      });
    });
  });
}

// Resolve a folder id to its node plus full path for the verify toast hierarchy.
export function findFolderWithPath(
  _tree: unknown,
  id: string,
): Promise<{ folder: ChromeBookmarkNode | null; path: string }> {
  return new Promise<{ folder: ChromeBookmarkNode | null; path: string }>((resolve, reject) => {
    chrome.bookmarks.getTree((t: chrome.bookmarks.BookmarkTreeNode[]) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      const nodes = t as unknown as ChromeBookmarkNode[];
      let found: ChromeBookmarkNode | null = null;
      let foundPath = '';
      let foundTitle = '';
      // Walk the tree tracking the " / "-joined folder names so the toast can show the hierarchy.
      const walk = (n: ChromeBookmarkNode, curPath: string): void => {
        if (found) return;
        const isFolder = n.type === 'folder' || (n.type !== 'bookmark' && n.children && !n.url);
        const nextPath =
          isFolder && n.id !== '0' ? (curPath ? curPath + ' / ' + n.title : n.title) : curPath;
        if (n.id === id) {
          found = n;
          foundTitle = n.title || '';
          foundPath = nextPath || n.title || 'Folder';
          return;
        }
        (n.children || []).forEach((c: ChromeBookmarkNode) => walk(c, nextPath));
      };
      walk((nodes && nodes[0]) || ({ children: [] } as unknown as ChromeBookmarkNode), '');
      resolve({ folder: found, path: foundPath || foundTitle || 'Folder' });
    });
  });
}

// Resolve a folder id to its node so we can name the target in the verify card.
export function findFolderById(_tree: unknown, id: string): Promise<ChromeBookmarkNode | null> {
  return new Promise<ChromeBookmarkNode | null>((resolve, reject) => {
    chrome.bookmarks.getTree((t: chrome.bookmarks.BookmarkTreeNode[]) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      const nodes = t as unknown as ChromeBookmarkNode[];
      let found: ChromeBookmarkNode | null = null;
      const walk = (n: ChromeBookmarkNode): void => {
        if (n.id === id) found = n;
        (n.children || []).forEach(walk);
      };
      walk((nodes && nodes[0]) || ({ children: [] } as unknown as ChromeBookmarkNode));
      resolve(found);
    });
  });
}

// Reject when a folder id refers to a protected system folder (Bookmarks bar / Other bookmarks).
// Fetches the live tree via chrome.bookmarks so bucket duplicates are both covered.
function assertNotProtectedFolder(folderId: string): Promise<void> {
  return findFolderById(null, folderId).then((node) => {
    if (node && isProtectedFolderNode(node)) {
      throw new Error(
        'Cannot change "' + (node.title || folderId) + '". It is a protected system folder.',
      );
    }
  });
}

// Normalize a folder title for exact duplicate comparison (trim, collapse spaces, lowercase).
function normalizeFolderName(name: string): string {
  return String(name || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

// Search the live tree for an existing folder whose title exactly matches the requested name.
// Prefers a folder under the same parentId when given; falls back to any folder with that name
// anywhere in the tree so classify never creates a duplicate-named folder.
export function findFolderByName(
  title: string,
  parentId?: string | null,
): Promise<ChromeBookmarkNode | null> {
  const want = normalizeFolderName(title);
  if (!want) return Promise.resolve(null);
  return new Promise<ChromeBookmarkNode | null>((resolve, reject) => {
    // chrome.bookmarks.getTree returns the full live tree, so nested folders are covered too.
    chrome.bookmarks.getTree((t: chrome.bookmarks.BookmarkTreeNode[]) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      const nodes = t as unknown as ChromeBookmarkNode[];
      let sameParent: ChromeBookmarkNode | null = null;
      let anyMatch: ChromeBookmarkNode | null = null;
      const isFolder = (n: ChromeBookmarkNode): boolean => {
        if (n.type === 'folder') return true;
        if (n.type === 'bookmark') return false;
        return Boolean(n.children && !n.url);
      };
      const walk = (n: ChromeBookmarkNode): void => {
        if (isFolder(n) && n.id !== '0' && normalizeFolderName(n.title) === want) {
          if (!anyMatch) anyMatch = n;
          if (parentId != null && String(parentId).length > 0) {
            if (String(n.parentId || '') === String(parentId) && !sameParent) sameParent = n;
          }
        }
        (n.children || []).forEach(walk);
      };
      (nodes || []).forEach(walk);
      resolve(sameParent || anyMatch);
    });
  });
}

// Create a new folder for the given name under parentId; duplicate avoidance relies on the prompt.
export function getOrCreateFolder(
  name: string,
  categories: Category[],
  parentId?: string | null,
): Promise<string> {
  void categories;
  const trimmed = String(name || '')
    .trim()
    .replace(/\s+/g, ' ');
  try {
    // chrome.bookmarks.create is skipped for reserved names — capture falls back instead.
    assertFolderNameAllowed(trimmed);
  } catch (e) {
    // Genuinely-new reserved names are rejected, never created.
    return Promise.reject(e);
  }
  return new Promise<string>((resolve, reject) => {
    // chrome.bookmarks.create with parentId lands in the target bucket's bar.
    const props: chrome.bookmarks.CreateDetails =
      parentId != null && String(parentId).length > 0
        ? { title: trimmed, parentId: String(parentId) }
        : ({ title: trimmed } as chrome.bookmarks.CreateDetails);
    chrome.bookmarks.create(props, (node: chrome.bookmarks.BookmarkTreeNode) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve(node.id);
    });
  });
}

// Find an existing bookmark by URL so re-capture updates it instead of duplicating.
// Uses chrome.bookmarks.search for fast path, then falls back to a normalized tree walk
// to catch trailing-slash / tracking-param / fragment variants that search misses.
export function findBookmarkByUrl(url: string): Promise<ChromeBookmarkNode | null> {
  return new Promise<ChromeBookmarkNode | null>((resolve, reject) => {
    // chrome.bookmarks.search with { url } finds exact-ish matches; normalize fallback covers the rest.
    chrome.bookmarks.search({ url: url }, (nodes: chrome.bookmarks.BookmarkTreeNode[]) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      const asNodes = nodes as unknown as ChromeBookmarkNode[];
      const b =
        (asNodes || []).filter((n: ChromeBookmarkNode) => {
          return n.type === 'bookmark';
        })[0] || null;
      if (b) return resolve(b);
      // Fallback: walk the full tree and compare normalizeUrl so variants like
      // https://example.com/ vs https://example.com?fbclid=.. are treated as duplicates.
      // chrome.bookmarks.getTree gives the entire tree for the walk.
      chrome.bookmarks.getTree((tree: chrome.bookmarks.BookmarkTreeNode[]) => {
        if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
        const target = normalizeUrl(url);
        const nodes2 = tree as unknown as ChromeBookmarkNode[];
        let found: ChromeBookmarkNode | null = null;
        const isBm = (n: ChromeBookmarkNode): boolean => {
          if (n.type === 'bookmark') return true;
          if (n.type === 'folder') return false;
          return Boolean(n.url);
        };
        const walk = (n: ChromeBookmarkNode): void => {
          if (found) return;
          if (isBm(n) && n.url && normalizeUrl(n.url) === target) {
            found = n;
            return;
          }
          (n.children || []).forEach(walk);
        };
        (nodes2 || []).forEach(walk);
        resolve(found);
      });
    });
  });
}

// Find a bookmark whose normalized URL matches (authoritative duplicate check for capture).
// Uses chrome.bookmarks.getTree + normalizeUrl so capture reliably blocks re-bookmarking.
export function findBookmarkByNormalizedUrl(url: string): Promise<ChromeBookmarkNode | null> {
  return new Promise<ChromeBookmarkNode | null>((resolve, reject) => {
    // chrome.bookmarks.getTree returns the full live tree, so nested folders are covered too.
    chrome.bookmarks.getTree((tree: chrome.bookmarks.BookmarkTreeNode[]) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      const target = normalizeUrl(url);
      const nodes = tree as unknown as ChromeBookmarkNode[];
      let found: ChromeBookmarkNode | null = null;
      const isBm = (n: ChromeBookmarkNode): boolean => {
        if (n.type === 'bookmark') return true;
        if (n.type === 'folder') return false;
        return Boolean(n.url);
      };
      const walk = (n: ChromeBookmarkNode): void => {
        if (found) return;
        if (isBm(n) && n.url && normalizeUrl(n.url) === target) {
          found = n;
          return;
        }
        (n.children || []).forEach(walk);
      };
      (nodes || []).forEach(walk);
      resolve(found);
    });
  });
}

// Move an existing bookmark or create a new one in the target folder.
export function moveOrCreateBookmark(opts: {
  existingId: string | null;
  title: string;
  url: string;
  targetParentId: string;
}): Promise<ChromeBookmarkNode> {
  return new Promise<ChromeBookmarkNode>((resolve, reject) => {
    if (opts.existingId) {
      chrome.bookmarks.move(
        opts.existingId,
        { parentId: opts.targetParentId },
        (moved: chrome.bookmarks.BookmarkTreeNode) => {
          if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
          resolve(moved as unknown as ChromeBookmarkNode);
        },
      );
    } else {
      chrome.bookmarks.create(
        { title: opts.title, parentId: opts.targetParentId, url: opts.url },
        (created: chrome.bookmarks.BookmarkTreeNode) => {
          if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
          resolve(created as unknown as ChromeBookmarkNode);
        },
      );
    }
  });
}

// Fetch the full bookmark tree for the hierarchy browser (nested folders + bookmarks).
export function getFullTree(): Promise<ChromeBookmarkNode[]> {
  return new Promise<ChromeBookmarkNode[]>((resolve, reject) => {
    // chrome.bookmarks.getTree returns the entire hierarchy from the root.
    chrome.bookmarks.getTree((tree: chrome.bookmarks.BookmarkTreeNode[]) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve((tree as unknown as ChromeBookmarkNode[]) || []);
    });
  });
}

// Flatten all folders (except synthetic root "0") with depth/path for Move-to dropdowns.
// Tolerates missing `type` by checking children vs url, mirroring side-panel logic.
export function flattenFolderOptions(
  tree: ChromeBookmarkNode[],
  parentPath = '',
  depth = 0,
): FolderOption[] {
  const out: FolderOption[] = [];
  const isFolder = (n: ChromeBookmarkNode): boolean => {
    if (n.type === 'folder') return true;
    if (n.type === 'bookmark') return false;
    return Boolean(n.children && !n.url);
  };
  const walk = (node: ChromeBookmarkNode, curPath: string, curDepth: number): void => {
    if (isFolder(node) && node.id !== '0') {
      const path = curPath ? curPath + ' / ' + node.title : node.title;
      out.push({ id: node.id, title: node.title, depth: curDepth, path: path });
      (node.children || []).forEach((c: ChromeBookmarkNode) => {
        if (isFolder(c)) walk(c, path, curDepth + 1);
      });
    } else {
      // Non-folder or root container: still descend, forwarding depth.
      (node.children || []).forEach((c: ChromeBookmarkNode) => walk(c, curPath, curDepth));
    }
  };
  (tree || []).forEach((n: ChromeBookmarkNode) => walk(n, parentPath, depth));
  return out;
}

// Move a bookmark/folder to a new parent and/or a new sibling position.
// chrome.bookmarks.move takes { parentId?, index? }: parentId re-parents, index sets the 0-based slot.
// Omit parentId to reorder within the current folder; omit index to append to the end.
// Moving a protected system folder itself is rejected; moving items into it stays allowed.
export function moveBookmarkNode(
  bookmarkId: string,
  newParentId?: string,
  index?: number,
): Promise<void> {
  return assertNotProtectedFolder(bookmarkId).then(() => {
    return moveBookmarkNodeImpl(bookmarkId, newParentId, index);
  });
}

// Shared chrome.bookmarks.move body; callers run the protected check first.
function moveBookmarkNodeImpl(
  bookmarkId: string,
  newParentId?: string,
  index?: number,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const destination: chrome.bookmarks.MoveDestination = {};
    if (newParentId) destination.parentId = newParentId;
    if (index !== undefined) {
      if (!Number.isInteger(index) || index < 0)
        return reject(new Error('invalid move index: ' + index));
      destination.index = index;
    }
    if (!destination.parentId && destination.index === undefined)
      return reject(new Error('move needs a destination or index'));
    chrome.bookmarks.move(bookmarkId, destination, () => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve();
    });
  });
}

// Delete a single bookmark (non-folder).
// chrome.bookmarks.remove deletes one bookmark; bookmarks have no children to cascade.
export function deleteBookmarkNode(bookmarkId: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    chrome.bookmarks.remove(bookmarkId, () => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve();
    });
  });
}

// Delete a folder and its subtree. Chrome's removeTree cascades to children.
// Deleting a protected system folder is rejected before chrome.bookmarks.removeTree runs.
export function deleteFolderNode(folderId: string): Promise<void> {
  return assertNotProtectedFolder(folderId).then(() => {
    return deleteFolderNodeImpl(folderId);
  });
}

// Shared chrome.bookmarks.removeTree body; callers run the protected check first.
function deleteFolderNodeImpl(folderId: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    chrome.bookmarks.removeTree(folderId, () => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve();
    });
  });
}

// Create a folder under the given parent for the hierarchy browser "New folder" action.
// chrome.bookmarks.create with parentId nests under the chosen folder.
// Reserved system names ("Bookmarks bar" / "Other bookmarks") are rejected pre-call.
export function createFolderNode(title: string, parentId?: string): Promise<ChromeBookmarkNode> {
  try {
    assertFolderNameAllowed(title);
  } catch (e) {
    return Promise.reject(e);
  }
  return new Promise<ChromeBookmarkNode>((resolve, reject) => {
    const props: chrome.bookmarks.CreateDetails =
      parentId != null && String(parentId).length > 0
        ? { title: title, parentId: String(parentId) }
        : ({ title: title } as chrome.bookmarks.CreateDetails);
    chrome.bookmarks.create(props, (node) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve(node as unknown as ChromeBookmarkNode);
    });
  });
}

// Create a bookmark under a folder for chat create_bookmark actions.
export function createBookmarkNode(
  title: string,
  url: string,
  parentId?: string,
): Promise<ChromeBookmarkNode> {
  return new Promise<ChromeBookmarkNode>((resolve, reject) => {
    const props: chrome.bookmarks.CreateDetails =
      parentId != null && String(parentId).length > 0
        ? { title: title, url: url, parentId: String(parentId) }
        : ({ title: title, url: url } as chrome.bookmarks.CreateDetails);
    chrome.bookmarks.create(props, (node) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve(node as unknown as ChromeBookmarkNode);
    });
  });
}

// Rename a folder by id; chrome.bookmarks.update carries the new title.
// Renaming a protected system folder, or renaming any folder to a reserved name, is rejected.
export function updateFolderNode(folderId: string, title: string): Promise<ChromeBookmarkNode> {
  try {
    assertFolderNameAllowed(title);
  } catch (e) {
    return Promise.reject(e);
  }
  return assertNotProtectedFolder(folderId).then(() => {
    return updateFolderNodeImpl(folderId, title);
  });
}

// Shared chrome.bookmarks.update body; callers run reserved + protected checks first.
function updateFolderNodeImpl(folderId: string, title: string): Promise<ChromeBookmarkNode> {
  return new Promise<ChromeBookmarkNode>((resolve, reject) => {
    chrome.bookmarks.update(folderId, { title }, (node) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve(node as unknown as ChromeBookmarkNode);
    });
  });
}

// Rename a bookmark and optionally update its URL.
export function updateBookmarkNode(
  bookmarkId: string,
  changes: { title?: string; url?: string },
): Promise<ChromeBookmarkNode> {
  return new Promise<ChromeBookmarkNode>((resolve, reject) => {
    chrome.bookmarks.update(
      bookmarkId,
      { title: changes.title, url: changes.url } as chrome.bookmarks.UpdateChanges,
      (node) => {
        if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
        resolve(node as unknown as ChromeBookmarkNode);
      },
    );
  });
}

// Snapshot the tree into the compact lists the chat model needs; keeps all Chrome fields on bookmarks.
// Also computes authoritative duplicate groups on the full tree via normalizeUrl before truncation.
// Every entry is tagged with its bucket so duplicate grouping stays per-bucket even for 'all'.
export function buildChatSnapshot(
  tree: ChromeBookmarkNode[],
  bucket: AuditBucket = 'all',
): {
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
    } else if (n_type_isBookmark(node)) {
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
  // Bookmark check used by walk(); separated so closures stay simple.
  const n_type_isBookmark = (n: ChromeBookmarkNode): boolean => !isFolder(n) && Boolean(n.url);
  // chrome.bookmarks tree is already bucket-scoped; map ids to buckets for tagging.
  const scopedTree = tree || [];
  const bucketOf = buildBucketOf(scopedTree);
  // Single-bucket scoped trees mislabel via split; force the requested bucket.
  if (bucket !== 'all') bucketOf.forEach((_, id) => bucketOf.set(id, bucket));
  scopedTree.forEach((n) => walk(n, ''));
  // chrome.bookmarks read above gives full list; duplicate detection uses full before slice.
  const duplicateInfo = buildDuplicateInfo(bookmarksWithPath, folders, bucketOf);
  return { folders, bookmarks: bookmarks.slice(0, 300), duplicateInfo };
}
