// Background bookmark helpers: chrome.bookmarks wrappers for folders, tree, and CRUD.
export function listCategories(): Promise<Category[]> {
  return new Promise<Category[]>((resolve, reject) => {
    // chrome.bookmarks.getTree fetches the full tree; we only need top-level folders.
    chrome.bookmarks.getTree((tree: chrome.bookmarks.BookmarkTreeNode[]) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      const nodes = tree as unknown as ChromeBookmarkNode[];
      const byId: Record<string, ChromeBookmarkNode> = {};
      (nodes || []).forEach((n: ChromeBookmarkNode) => {
        const walk = (node: ChromeBookmarkNode): void => {
          byId[node.id] = node;
          (node.children || []).forEach(walk);
        };
        walk(n);
      });
      const root: ChromeBookmarkNode =
        (nodes && nodes[0]) || ({ children: [] } as unknown as ChromeBookmarkNode);
      const bar: ChromeBookmarkNode | null = ((root.children || []).filter(
        (n: ChromeBookmarkNode) => n.type === 'folder',
      )[0] || null) as ChromeBookmarkNode | null;
      // Prefer top-level folders under the bookmarks bar; fall back to all first-level folders.
      const pool: ChromeBookmarkNode[] =
        bar && bar.children
          ? bar.children.filter((n: ChromeBookmarkNode) => n.type === 'folder')
          : (root.children || []).filter((n: ChromeBookmarkNode) => n.type === 'folder');
      resolve(
        pool.map((f: ChromeBookmarkNode) => {
          return { id: f.id, title: f.title, parentId: f.parentId };
        }),
      );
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

// Return the existing folder id for name, or create it; avoids duplicate category folders.
export function getOrCreateFolder(name: string, categories: Category[]): Promise<string> {
  const existing = (categories || []).filter((c: Category) => {
    return c.title.toLowerCase() === String(name).toLowerCase();
  })[0];
  if (existing) return Promise.resolve(existing.id);
  return new Promise<string>((resolve, reject) => {
    // chrome.bookmarks.create without a parent lands under the default location.
    chrome.bookmarks.create({ title: name }, (node: chrome.bookmarks.BookmarkTreeNode) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve(node.id);
    });
  });
}

// Find an existing bookmark by URL so re-capture updates it instead of duplicating.
export function findBookmarkByUrl(url: string): Promise<ChromeBookmarkNode | null> {
  return new Promise<ChromeBookmarkNode | null>((resolve, reject) => {
    chrome.bookmarks.search({ url: url }, (nodes: chrome.bookmarks.BookmarkTreeNode[]) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      const asNodes = nodes as unknown as ChromeBookmarkNode[];
      const b =
        (asNodes || []).filter((n: ChromeBookmarkNode) => {
          return n.type === 'bookmark';
        })[0] || null;
      resolve(b);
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

// Move a bookmark or folder to a new parent folder.
// chrome.bookmarks.move re-parents the node; for hierarchy browser drag-drop and dropdown.
export function moveBookmarkNode(bookmarkId: string, newParentId: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    chrome.bookmarks.move(bookmarkId, { parentId: newParentId }, () => {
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
export function deleteFolderNode(folderId: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    chrome.bookmarks.removeTree(folderId, () => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve();
    });
  });
}

// Create a folder under the given parent for the hierarchy browser "New folder" action.
// chrome.bookmarks.create with parentId nests under the chosen folder.
export function createFolderNode(title: string, parentId: string): Promise<ChromeBookmarkNode> {
  return new Promise<ChromeBookmarkNode>((resolve, reject) => {
    chrome.bookmarks.create({ title: title, parentId: parentId }, (node) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve(node as unknown as ChromeBookmarkNode);
    });
  });
}
