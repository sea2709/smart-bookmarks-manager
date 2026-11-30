// Background capture flow: active tab to classified bookmark plus pending-verify ticket.
import { FALLBACK_FOLDER, STORAGE_KEYS as K } from '../../lib/defaults';
import { isReservedFolderName } from '../../lib/protected';
import {
  findBookmarkByUrl,
  findFolderById,
  getOrCreateFolder,
  listCategories,
  moveOrCreateBookmark,
} from './bookmarks';
import { classify, getActiveTab, getExcerpt } from './classify';
import { ensureDefaults, notifyPanel, storageGet, storageSet } from './storage';

// Main shortcut flow: tab -> classify -> move/create -> stash pending for verification.
export function captureActiveTab(): Promise<PendingVerification> {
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
          // chrome.bookmarks.create is never used for reserved names; capture falls back.
          else if (pick.newCategoryName && !isReservedFolderName(pick.newCategoryName))
            targetPromise = getOrCreateFolder(pick.newCategoryName, categories);
          else if (pick.newCategoryName && isReservedFolderName(pick.newCategoryName))
            targetPromise = getOrCreateFolder(
              settings[K.fallbackFolder] || FALLBACK_FOLDER,
              categories,
            );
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
