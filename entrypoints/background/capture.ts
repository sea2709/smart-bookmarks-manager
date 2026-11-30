// Background capture flow: active tab to classified bookmark plus pending-verify ticket.
import { DEFAULT_CLASSIFIER_PROMPT, FALLBACK_FOLDER, STORAGE_KEYS as K } from '../../lib/defaults';
import { resolveTargetBucket } from '../../lib/analysis';
import { isReservedFolderName } from '../../lib/protected';
import {
  findBookmarkByUrl,
  findFolderWithPath,
  getBucketContext,
  getOrCreateFolder,
  moveOrCreateBookmark,
} from './bookmarks';
import { showVerifyToast } from '../../lib/verify_overlay';
import { classify, getActiveTab, getExcerpt } from './classify';
import { ensureDefaults, notifyPanel, storageGet, storageSet } from './storage';

// Main shortcut flow: tab -> classify -> move/create -> stash pending for verification.
export function captureActiveTab(): Promise<PendingVerification> {
  return ensureDefaults()
    .then(() => {
      return getActiveTab();
    })
    .then((tab: chrome.tabs.Tab | null) => {
      if (!tab) throw new Error('No active tab to capture.');
      // chrome.tabs hides the URL on restricted pages (chrome://, New Tab, etc.).
      if (!tab.url)
        throw new Error(
          'Active tab URL is unreadable. Open a regular https page first — Chrome pages and the New Tab page cannot be captured.',
        );
      const url: string = tab.url;
      const title: string = tab.title || url;
      return storageGet([K.apiKey, K.classifierPrompt, K.fallbackFolder]).then(
        (settings: StoredSettings) => {
          // Classify within the target bucket; default account unless the prompt asks for device.
          const bucket = resolveTargetBucket(
            settings[K.classifierPrompt] || DEFAULT_CLASSIFIER_PROMPT,
          );
          return Promise.all([
            getBucketContext(bucket),
            findBookmarkByUrl(url),
            getExcerpt(tab),
          ]).then(
            (
              parts: [
                { categories: Category[]; barId: string | null },
                ChromeBookmarkNode | null,
                string,
              ],
            ) => {
              const ctx = parts[0],
                categories = ctx.categories,
                barId = ctx.barId,
                existing = parts[1],
                excerpt = parts[2];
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
                  targetPromise = getOrCreateFolder(pick.newCategoryName, categories, barId);
                else if (pick.newCategoryName && isReservedFolderName(pick.newCategoryName))
                  targetPromise = getOrCreateFolder(
                    settings[K.fallbackFolder] || FALLBACK_FOLDER,
                    categories,
                    barId,
                  );
                else
                  targetPromise = getOrCreateFolder(
                    settings[K.fallbackFolder] || FALLBACK_FOLDER,
                    categories,
                    barId,
                  );
                return targetPromise.then((targetParentId: string) => {
                  return moveOrCreateBookmark({
                    existingId: existing ? existing.id : null,
                    title: title,
                    url: url,
                    targetParentId: targetParentId,
                  }).then((saved: ChromeBookmarkNode) => {
                    return findFolderWithPath(null, targetParentId).then(
                      (ctx: { folder: ChromeBookmarkNode | null; path: string }) => {
                        const pending: PendingVerification = {
                          bookmarkId: saved.id,
                          title: title,
                          url: url,
                          previousParentId: existing ? (existing.parentId ?? null) : null,
                          targetParentId: targetParentId,
                          targetParentName: (ctx.folder && ctx.folder.title) || 'Folder',
                          reason: pick.reason || '',
                          source: pick.source || 'muse',
                          timestamp: Date.now(),
                          bucket: bucket,
                          targetParentPath: ctx.path,
                        };
                        return storageSet({ [K.pending]: pending }).then(() => {
                          notifyPanel();
                          // Show Keep/Undo on the captured page itself so verification stays in context.
                          // Fire-and-forget: restricted pages cannot host the toast and keep the tab untouched.
                          void showVerifyToast(tab.id as number, pending);
                          return pending;
                        });
                      },
                    );
                  });
                });
              });
            },
          );
        },
      );
    });
}
