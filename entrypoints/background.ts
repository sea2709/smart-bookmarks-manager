/* MV3 service worker: capture, dedupe, auto-move, verify plumbing. */
import {
  API_BASE_URL,
  DEFAULT_CLASSIFIER_PROMPT,
  FALLBACK_FOLDER,
  MUSE_MODEL,
  STORAGE_KEYS as K,
} from '../lib/defaults';
import { extractExcerpt } from '../lib/excerpt';
import { classifyByRules, planOrganizeFallback } from '../lib/fallback';
import { MuseClient } from '../lib/muse_client';

// Read keys from local storage (API key stays device-only, never synced).
function storageGet(keys: string[]): Promise<StoredSettings> {
  return chrome.storage.local.get(keys).then((r: { [key: string]: any }) => r || {});
}
// Write keys to local storage; used for settings and the pending-verify ticket.
function storageSet(obj: Record<string, unknown>): Promise<void> {
  return chrome.storage.local.set(obj);
}

// Remove legacy apiBaseUrl/museModel left by older versions; they now live in build-time env vars.
// chrome.storage.local.remove deletes keys without touching other settings.
function cleanupLegacyEnvSettings(): void {
  try {
    chrome.storage.local.remove(['apiBaseUrl', 'museModel']);
  } catch {
    /* ignore: keys may not exist on fresh installs */
  }
}

// Seed missing settings from defaults so first run works without manual setup.
function ensureDefaults(): Promise<Record<string, string>> {
  cleanupLegacyEnvSettings();
  return storageGet([K.classifierPrompt, K.fallbackFolder]).then((s: StoredSettings) => {
    const next: Record<string, string> = {};
    if (!s[K.classifierPrompt]) next[K.classifierPrompt] = DEFAULT_CLASSIFIER_PROMPT;
    if (!s[K.fallbackFolder]) next[K.fallbackFolder] = FALLBACK_FOLDER;
    if (Object.keys(next).length) return storageSet(next).then(() => next);
    return {};
  });
}

// List one-level categories from the bookmark tree; this is the classifier's folder list.
function listCategories(): Promise<Category[]> {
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
function findFolderById(_tree: unknown, id: string): Promise<ChromeBookmarkNode | null> {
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
function getOrCreateFolder(name: string, categories: Category[]): Promise<string> {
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

// Get the foreground tab so shortcut capture has something to bookmark.
function getActiveTab(): Promise<chrome.tabs.Tab | null> {
  return new Promise<chrome.tabs.Tab | null>((resolve, reject) => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs: chrome.tabs.Tab[]) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve(tabs && tabs[0] ? tabs[0] : null);
    });
  });
}

// Find an existing bookmark by URL so re-capture updates it instead of duplicating.
function findBookmarkByUrl(url: string): Promise<ChromeBookmarkNode | null> {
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

// Get page text for richer classification; restricted pages yield empty excerpt by design.
function getExcerpt(tab: chrome.tabs.Tab | null): Promise<string> {
  if (!tab || typeof tab.id !== 'number') return Promise.resolve('');
  if (/^(chrome:\/\/|chrome-extension:\/\/|about:)/.test(tab.url || '')) return Promise.resolve('');
  // chrome.scripting runs the excerpt fn in the tab; fail quietly to title/URL-only.
  return chrome.scripting
    .executeScript({ target: { tabId: tab.id }, func: extractExcerpt, args: [3000] })
    .then((results) => {
      return (results && results[0] && results[0].result) || '';
    })
    .catch(() => {
      return '';
    });
}

// Classify with Muse when configured; always resolve to a placement suggestion, never reject.
// baseUrl and model come from build-time env constants, not per-user storage.
function classify(input: ClassifyInput, settings: StoredSettings): Promise<ClassifyResult> {
  const client = new MuseClient({
    apiKey: settings[K.apiKey],
    baseUrl: API_BASE_URL,
    model: MUSE_MODEL,
  });
  if (!client.isConfigured()) return Promise.resolve(classifyByRules(input));
  const prompt = settings[K.classifierPrompt] || DEFAULT_CLASSIFIER_PROMPT;
  return client.classify(input, prompt).catch((err: Error) => {
    const fb = classifyByRules(input);
    fb.reason = 'Muse error (' + err.message + '); ' + fb.reason;
    return fb;
  });
}

// Move an existing bookmark or create a new one in the target folder.
function moveOrCreateBookmark(opts: {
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

// Tell the side panel to re-read pending state; harmless when the panel is closed.
function notifyPanel(type: BackgroundNotification['type'] = 'PENDING_UPDATED'): void {
  try {
    chrome.runtime.sendMessage({ type: type }).catch(() => {});
  } catch {
    /* side panel may be closed */
  }
}

// Fetch the full bookmark tree for the hierarchy browser (nested folders + bookmarks).
function getFullTree(): Promise<ChromeBookmarkNode[]> {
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
function flattenFolderOptions(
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
function moveBookmarkNode(bookmarkId: string, newParentId: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    chrome.bookmarks.move(bookmarkId, { parentId: newParentId }, () => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve();
    });
  });
}

// Delete a single bookmark (non-folder).
// chrome.bookmarks.remove deletes one bookmark; bookmarks have no children to cascade.
function deleteBookmarkNode(bookmarkId: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    chrome.bookmarks.remove(bookmarkId, () => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve();
    });
  });
}

// Delete a folder and its subtree. Chrome's removeTree cascades to children.
function deleteFolderNode(folderId: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    chrome.bookmarks.removeTree(folderId, () => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve();
    });
  });
}

// Create a folder under the given parent for the hierarchy browser "New folder" action.
// chrome.bookmarks.create with parentId nests under the chosen folder.
function createFolderNode(title: string, parentId: string): Promise<ChromeBookmarkNode> {
  return new Promise<ChromeBookmarkNode>((resolve, reject) => {
    chrome.bookmarks.create({ title: title, parentId: parentId }, (node) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve(node as unknown as ChromeBookmarkNode);
    });
  });
}

// Main shortcut flow: tab -> classify -> move/create -> stash pending for verification.
function captureActiveTab(): Promise<PendingVerification> {
  return ensureDefaults()
    .then(() => {
      return getActiveTab();
    })
    .then((tab: chrome.tabs.Tab | null) => {
      if (!tab || !tab.url) throw new Error('No active tab to capture.');
      const url: string = tab.url;
      const title: string = tab.title || url;
      return Promise.all([
        storageGet([K.apiKey, K.classifierPrompt, K.fallbackFolder]),
        listCategories(),
        findBookmarkByUrl(url),
        getExcerpt(tab),
      ]).then((parts: [StoredSettings, Category[], ChromeBookmarkNode | null, string]) => {
        const settings = parts[0],
          categories = parts[1],
          existing = parts[2],
          excerpt = parts[3];
        const input: ClassifyInput = {
          title: title,
          url: url,
          excerpt: excerpt,
          categories: categories,
        };
        return classify(input, settings).then((pick: ClassifyResult) => {
          let targetPromise: Promise<string>;
          if (pick.folderId) targetPromise = Promise.resolve(pick.folderId);
          else if (pick.newCategoryName)
            targetPromise = getOrCreateFolder(pick.newCategoryName, categories);
          else
            targetPromise = getOrCreateFolder(
              settings[K.fallbackFolder] || FALLBACK_FOLDER,
              categories,
            );
          return targetPromise.then((targetParentId: string) => {
            return moveOrCreateBookmark({
              existingId: existing ? existing.id : null,
              title: title,
              url: url,
              targetParentId: targetParentId,
            }).then((saved: ChromeBookmarkNode) => {
              return findFolderById(null, targetParentId).then(
                (folder: ChromeBookmarkNode | null) => {
                  const pending: PendingVerification = {
                    bookmarkId: saved.id,
                    title: title,
                    url: url,
                    previousParentId: existing ? (existing.parentId ?? null) : null,
                    targetParentId: targetParentId,
                    targetParentName: (folder && folder.title) || 'Folder',
                    reason: pick.reason || '',
                    source: pick.source || 'muse',
                    timestamp: Date.now(),
                  };
                  return storageSet({ [K.pending]: pending }).then(() => {
                    notifyPanel();
                    return pending;
                  });
                },
              );
            });
          });
        });
      });
    });
}

// Apply a previewed organize plan in order; clientName lets later moves target new folders.
function applyOrganizePlan(plan: OrganizePlan): Promise<{ applied: number }> {
  const createdByClient: Record<string, string> = {};
  const ops: OrganizeOp[] = ((plan && plan.operations) || []).filter((o: OrganizeOp) => {
    return o && (o.op === 'create_folder' || o.op === 'rename_folder' || o.op === 'move_bookmark');
  });
  let chain: Promise<unknown> = Promise.resolve();
  ops.forEach((op: OrganizeOp) => {
    chain = chain.then((): Promise<unknown> | null => {
      if (op.op === 'create_folder') {
        return getOrCreateFolder(op.name, []).then((id: string) => {
          createdByClient[op.clientName || op.name] = id;
          return id;
        });
      }
      if (op.op === 'rename_folder') {
        return new Promise<void>((resolve, reject) => {
          chrome.bookmarks.update(op.folderId, { title: op.newName }, () => {
            if (chrome.runtime.lastError)
              return reject(new Error(chrome.runtime.lastError.message));
            resolve();
          });
        });
      }
      const toId = op.toFolderId || (op.toFolderRef ? createdByClient[op.toFolderRef] : null);
      if (!toId) return null;
      return new Promise<void>((resolve) => {
        chrome.bookmarks.move(op.bookmarkId, { parentId: toId }, () => {
          resolve();
        });
      });
    });
  });
  return chain.then(() => {
    return { applied: ops.length };
  });
}

// Route side-panel requests (capture/settings/organize/verify) and reply via sendResponse.
function onMessage(
  msg: any,
  _sender: chrome.runtime.MessageSender,
  sendResponse: (response?: PanelResponse) => void,
): boolean {
  (function () {
    if (!msg || !msg.type) return sendResponse({ ok: false, error: 'unknown message' });
    if (msg.type === 'CAPTURE')
      return captureActiveTab().then(
        (p: PendingVerification) => {
          sendResponse({ ok: true, pending: p });
        },
        (e: Error) => {
          sendResponse({ ok: false, error: e.message });
        },
      );
    if (msg.type === 'GET_SETTINGS')
      return storageGet([K.apiKey, K.classifierPrompt, K.fallbackFolder]).then(
        (s: StoredSettings) => {
          sendResponse({ ok: true, settings: s });
        },
      );
    if (msg.type === 'SAVE_SETTINGS')
      return storageSet(msg.settings || {}).then(
        () => {
          sendResponse({ ok: true });
        },
        (e: Error) => {
          sendResponse({ ok: false, error: e.message });
        },
      );
    if (msg.type === 'GET_CATEGORIES')
      return listCategories().then(
        (c: Category[]) => {
          sendResponse({ ok: true, categories: c });
        },
        (e: Error) => {
          sendResponse({ ok: false, error: e.message });
        },
      );
    if (msg.type === 'GET_PENDING')
      return storageGet([K.pending]).then((s: StoredSettings) => {
        sendResponse({ ok: true, pending: s[K.pending] || null });
      });
    if (msg.type === 'KEEP_PENDING')
      return storageSet({ [K.pending]: null }).then(() => {
        notifyPanel();
        sendResponse({ ok: true });
      });
    if (msg.type === 'UNDO_PENDING') {
      return storageGet([K.pending]).then(
        (s: StoredSettings) => {
          const p = s[K.pending];
          if (!p) return sendResponse({ ok: false, error: 'Nothing to undo.' });
          const act: Promise<unknown> = p.previousParentId
            ? new Promise<chrome.bookmarks.BookmarkTreeNode>((res, rej) => {
                chrome.bookmarks.move(
                  p.bookmarkId,
                  { parentId: p.previousParentId as string },
                  (m: chrome.bookmarks.BookmarkTreeNode) => {
                    if (chrome.runtime.lastError)
                      return rej(new Error(chrome.runtime.lastError.message));
                    res(m);
                  },
                );
              })
            : new Promise<void>((res, rej) => {
                chrome.bookmarks.remove(p.bookmarkId, () => {
                  if (chrome.runtime.lastError)
                    return rej(new Error(chrome.runtime.lastError.message));
                  res();
                });
              });
          return act
            .then(() => {
              return storageSet({ [K.pending]: null });
            })
            .then(() => {
              notifyPanel();
              sendResponse({ ok: true });
            });
        },
        (e: Error) => {
          sendResponse({ ok: false, error: e.message });
        },
      );
    }
    if (msg.type === 'MOVE_PENDING') {
      return storageGet([K.pending]).then(
        (s: StoredSettings) => {
          const p = s[K.pending];
          if (!p) return sendResponse({ ok: false, error: 'Nothing to move.' });
          return new Promise<chrome.bookmarks.BookmarkTreeNode>((res, rej) => {
            chrome.bookmarks.move(
              p.bookmarkId,
              { parentId: msg.toFolderId },
              (m: chrome.bookmarks.BookmarkTreeNode) => {
                if (chrome.runtime.lastError)
                  return rej(new Error(chrome.runtime.lastError.message));
                res(m);
              },
            );
          })
            .then(() => {
              return storageSet({ [K.pending]: null });
            })
            .then(() => {
              notifyPanel();
              sendResponse({ ok: true });
            });
        },
        (e: Error) => {
          sendResponse({ ok: false, error: e.message });
        },
      );
    }
    if (msg.type === 'ORGANIZE_PREVIEW') {
      return ensureDefaults()
        .then(() => {
          return Promise.all([storageGet([K.apiKey]), listCategories()]);
        })
        .then((r: [StoredSettings, Category[]]) => {
          const settings = r[0],
            cats = r[1];
          const client = new MuseClient({
            apiKey: settings[K.apiKey],
            baseUrl: API_BASE_URL,
            model: MUSE_MODEL,
          });
          if (!client.isConfigured())
            return sendResponse({ ok: true, plan: planOrganizeFallback(msg.userPrompt) });
          return new Promise<BookmarkSummary[]>((resolve, reject) => {
            chrome.bookmarks.getTree((tree: chrome.bookmarks.BookmarkTreeNode[]) => {
              if (chrome.runtime.lastError)
                return reject(new Error(chrome.runtime.lastError.message));
              const nodes = tree as unknown as ChromeBookmarkNode[];
              const out: BookmarkSummary[] = [];
              const walk = (n: ChromeBookmarkNode): void => {
                if (n.type === 'bookmark')
                  out.push({ id: n.id, title: n.title, url: n.url, parentId: n.parentId });
                (n.children || []).forEach(walk);
              };
              walk((nodes && nodes[0]) || ({ children: [] } as unknown as ChromeBookmarkNode));
              resolve(out);
            });
          })
            .then((bookmarks: BookmarkSummary[]) => {
              return client.planOrganize({
                userPrompt: msg.userPrompt,
                categories: cats,
                bookmarks: bookmarks.slice(0, 200),
              });
            })
            .then(
              (plan: OrganizePlan) => {
                sendResponse({ ok: true, plan: plan });
              },
              (e: Error) => {
                sendResponse({ ok: false, error: e.message });
              },
            );
        });
    }
    if (msg.type === 'APPLY_ORGANIZE')
      return applyOrganizePlan(msg.plan).then(
        (r: { applied: number }) => {
          sendResponse({ ok: true, result: r });
        },
        (e: Error) => {
          sendResponse({ ok: false, error: e.message });
        },
      );
    if (msg.type === 'TEST_CONNECTION')
      return storageGet([K.apiKey]).then((s: StoredSettings) => {
        const client = new MuseClient({
          apiKey: s[K.apiKey],
          baseUrl: API_BASE_URL,
          model: MUSE_MODEL,
        });
        if (!client.isConfigured())
          return sendResponse({
            ok: false,
            error: 'Not configured. Fill key (base URL and model are set via env at build time).',
          });
        return client.testConnection().then(
          () => {
            sendResponse({ ok: true });
          },
          (e: Error) => {
            sendResponse({ ok: false, error: e.message });
          },
        );
      });
    if (msg.type === 'GET_BOOKMARK_TREE')
      return getFullTree().then(
        (tree: ChromeBookmarkNode[]) => {
          sendResponse({ ok: true, tree: tree });
        },
        (e: Error) => {
          sendResponse({ ok: false, error: e.message });
        },
      );
    if (msg.type === 'GET_FOLDER_OPTIONS')
      return getFullTree().then(
        (tree: ChromeBookmarkNode[]) => {
          const opts = flattenFolderOptions(tree);
          sendResponse({ ok: true, folderOptions: opts });
        },
        (e: Error) => {
          sendResponse({ ok: false, error: e.message });
        },
      );
    if (msg.type === 'MOVE_BOOKMARK')
      return moveBookmarkNode(msg.bookmarkId, msg.newParentId).then(
        () => {
          notifyPanel('TREE_CHANGED');
          notifyPanel('PENDING_UPDATED');
          sendResponse({ ok: true });
        },
        (e: Error) => {
          sendResponse({ ok: false, error: e.message });
        },
      );
    if (msg.type === 'DELETE_BOOKMARK')
      return deleteBookmarkNode(msg.bookmarkId).then(
        () => {
          notifyPanel('TREE_CHANGED');
          notifyPanel('PENDING_UPDATED');
          sendResponse({ ok: true });
        },
        (e: Error) => {
          sendResponse({ ok: false, error: e.message });
        },
      );
    if (msg.type === 'DELETE_FOLDER')
      return deleteFolderNode(msg.folderId).then(
        () => {
          notifyPanel('TREE_CHANGED');
          notifyPanel('PENDING_UPDATED');
          sendResponse({ ok: true });
        },
        (e: Error) => {
          sendResponse({ ok: false, error: e.message });
        },
      );
    if (msg.type === 'CREATE_FOLDER')
      return createFolderNode(msg.title || 'Untitled', msg.parentId).then(
        () => {
          notifyPanel('TREE_CHANGED');
          notifyPanel('PENDING_UPDATED');
          sendResponse({ ok: true });
        },
        (e: Error) => {
          sendResponse({ ok: false, error: e.message });
        },
      );
    return sendResponse({ ok: false, error: 'unknown message' });
  })();
  return true;
}

// Register listeners inside defineBackground so WXT can import this file at build time.
// Forward panel messages to the router above.
export default defineBackground(() => {
  chrome.runtime.onMessage.addListener(onMessage);
  // Seed defaults on install so first open has prompt/model/fallback ready.
  chrome.runtime.onInstalled.addListener(() => {
    ensureDefaults().catch(() => {});
  });
  // chrome.commands implements the user-configured shortcut (default Ctrl/Cmd+Shift+S).
  chrome.commands.onCommand.addListener((command: string) => {
    if (command === 'capture-tab') captureActiveTab().catch(() => {});
  });
  // chrome.sidePanel.open shows the panel from the toolbar button; needs sidePanel permission.
  chrome.action.onClicked.addListener((tab: chrome.tabs.Tab) => {
    if (tab && tab.windowId) chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  });
  // Keep hierarchy browser in sync: any bookmark-tree mutation triggers a panel refresh.
  // chrome.bookmarks events fire for create/move/remove/edit/reorder/import.
  const onTreeChange = (): void => {
    notifyPanel('TREE_CHANGED');
    notifyPanel('PENDING_UPDATED');
  };
  try {
    chrome.bookmarks.onCreated.addListener(onTreeChange);
    chrome.bookmarks.onRemoved.addListener(onTreeChange);
    chrome.bookmarks.onChanged.addListener(onTreeChange);
    chrome.bookmarks.onMoved.addListener(onTreeChange);
    chrome.bookmarks.onChildrenReordered.addListener(onTreeChange);
  } catch {
    /* older Chrome may lack some events */
  }
});
