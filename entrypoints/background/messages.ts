// Background message router: side-panel requests (capture/settings/organize/verify/tree).
import { API_BASE_URL, MUSE_MODEL, STORAGE_KEYS as K } from '../../lib/defaults';
import { filterTreeByBucket } from '../../lib/analysis';
import { planChatFallback, planOrganizeFallback } from '../../lib/fallback';
import { MuseClient } from '../../lib/muse_client';
import {
  buildChatSnapshot,
  createFolderNode,
  deleteBookmarkNode,
  deleteFolderNode,
  flattenFolderOptions,
  getFullTree,
  listCategories,
  moveBookmarkNode,
} from './bookmarks';
import { captureActiveTab } from './capture';
import { previewCleanup, runAudit } from './analyze';
import { applyChatPlan, applyOrganizePlan } from './organize';
import { ensureDefaults, notifyPanel, storageGet, storageSet } from './storage';

// Route side-panel requests (capture/settings/organize/verify) and reply via sendResponse.
export function onMessage(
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
              // Walk helpers keep all Chrome fields so the planner sees the full node.
              const walk = (n: ChromeBookmarkNode): void => {
                if (n.type === 'bookmark')
                  out.push({
                    id: n.id,
                    title: n.title,
                    url: n.url,
                    parentId: n.parentId,
                    index: n.index,
                    dateAdded: n.dateAdded,
                    dateGroupModified: n.dateGroupModified,
                    dateLastUsed: n.dateLastUsed,
                    folderType: n.folderType,
                    syncing: n.syncing,
                    unmodifiable: n.unmodifiable,
                  });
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
    if (msg.type === 'CHAT_PREVIEW') {
      return ensureDefaults()
        .then(() => {
          return Promise.all([storageGet([K.apiKey]), getFullTree()]);
        })
        .then((r: [StoredSettings, ChromeBookmarkNode[]]) => {
          const settings = r[0] as StoredSettings;
          const fullTree = r[1] as ChromeBookmarkNode[];
          const bucket: AuditBucket = (msg.bucket as AuditBucket) || 'all';
          // Scope chat to the selected bucket ("In my Google account" vs "Only on this device" vs all).
          const scopedTree = filterTreeByBucket(fullTree, bucket);
          const snap = buildChatSnapshot(scopedTree);
          const client = new MuseClient({
            apiKey: settings[K.apiKey],
            baseUrl: API_BASE_URL,
            model: MUSE_MODEL,
          });
          const history = Array.isArray(msg.history)
            ? (msg.history as BookmarkChatTurn[]).slice(-10)
            : [];
          const userMessage = String(msg.userMessage || '');
          // chrome.bookmarks getTree gives full tree; duplicateInfo is precomputed on scoped tree before 300-sample truncation.
          const chatInput: PlanChatInput = {
            history: history,
            userMessage: userMessage,
            folders: snap.folders,
            bookmarks: snap.bookmarks,
            duplicateInfo: snap.duplicateInfo,
            bucket: bucket,
          };
          if (!client.isConfigured()) {
            const plan = planChatFallback(chatInput);
            sendResponse({ ok: true, chatPlan: plan });
            return;
          }
          client.planChat(chatInput).then(
            (plan: BookmarkChatPlan) => {
              sendResponse({ ok: true, chatPlan: plan });
            },
            // Muse error falls back to rules so chat still answers.
            () => {
              const plan = planChatFallback(chatInput);
              sendResponse({ ok: true, chatPlan: plan });
            },
          );
        })
        .catch((e: Error) => {
          sendResponse({ ok: false, error: e.message });
        });
    }
    if (msg.type === 'RUN_AUDIT')
      return runAudit((msg.bucket as AuditBucket) || 'all').then(
        (audit: BookmarkAudit) => {
          sendResponse({ ok: true, audit });
        },
        (e: Error) => {
          sendResponse({ ok: false, error: e.message });
        },
      );
    if (msg.type === 'AI_CLEANUP_PREVIEW')
      return previewCleanup(
        msg.userNote as string | undefined,
        (msg.bucket as AuditBucket) || 'all',
      ).then(
        (plan: BookmarkChatPlan) => {
          sendResponse({ ok: true, chatPlan: plan });
        },
        (e: Error) => {
          sendResponse({ ok: false, error: e.message });
        },
      );
    if (msg.type === 'APPLY_CHAT_PLAN')
      return applyChatPlan(msg.plan as BookmarkChatPlan).then(
        (r: { applied: number; errors: string[] }) => {
          notifyPanel('TREE_CHANGED');
          notifyPanel('PENDING_UPDATED');
          sendResponse({ ok: true, result: r });
        },
        (e: Error) => {
          sendResponse({ ok: false, error: e.message });
        },
      );
    return sendResponse({ ok: false, error: 'unknown message' });
  })();
  return true;
}
