// Background capture flow: active tab to classified bookmark plus pending-verify ticket.
import { DEFAULT_CLASSIFIER_PROMPT, FALLBACK_FOLDER, STORAGE_KEYS as K } from '../../lib/defaults';
import { resolveTargetBucket } from '../../lib/analysis';
import { isReservedFolderName } from '../../lib/protected';
import {
  findBookmarkByNormalizedUrl,
  findFolderWithPath,
  getBucketContext,
  getOrCreateFolder,
  moveOrCreateBookmark,
} from './bookmarks';
import { showCapturingToast, showVerifyToast } from '../../lib/verify_overlay';
import { classify, getActiveTab, getExcerpt } from './classify';
import { ensureDefaults, notifyPanel, storageGet, storageSet } from './storage';

// Resolve the folder name/path where a duplicate bookmark already lives (for the toast location).
// Uses chrome.bookmarks.getTree via findFolderWithPath so the toast shows the exact hierarchy.
function resolveExistingLocation(
  existing: ChromeBookmarkNode | null,
): Promise<{ name: string; path: string }> {
  if (!existing || !existing.parentId) return Promise.resolve({ name: '', path: '' });
  // chrome.bookmarks.getTree gives the full tree to walk for the parent folder path.
  return findFolderWithPath(null, existing.parentId).then(
    (ctx: { folder: ChromeBookmarkNode | null; path: string }) => ({
      name: (ctx.folder && ctx.folder.title) || '',
      path: ctx.path || '',
    }),
  );
}

// Build a duplicate pending that points at where the bookmark already lives (no create/move).
// Used when the URL is already bookmarked so both toasts can show the existing location.
function buildDuplicatePending(
  tab: chrome.tabs.Tab,
  url: string,
  existing: ChromeBookmarkNode,
  existingLoc: { name: string; path: string },
  bucket: 'account' | 'device',
): PendingVerification {
  const pending: PendingVerification = {
    bookmarkId: existing.id,
    title: tab.title || existing.title || url,
    url: existing.url || url,
    previousParentId: existing.parentId ?? null,
    // Keep the bookmark in its current folder; do not move or create a second entry.
    targetParentId: existing.parentId || '',
    targetParentName: existingLoc.name || 'Folder',
    reason: 'Already bookmarked',
    source: 'duplicate',
    timestamp: Date.now(),
    bucket: bucket,
    targetParentPath: existingLoc.path || existingLoc.name || 'Bookmarks bar',
    wasDuplicate: true,
    existingParentName: existingLoc.name || undefined,
    existingParentPath: existingLoc.path || undefined,
  };
  return pending;
}

// Main shortcut flow: tab -> classify -> move/create -> stash pending for verification.
// When the URL was already bookmarked, does not create/move; returns a duplicate ticket with the existing location.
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
      // Immediate in-page feedback for Ctrl/Cmd+Shift+S; verify/error toast replaces it when done.
      // chrome.scripting is fire-and-forget here so the toast shows before classify (slow) starts.
      if (typeof tab.id === 'number') void showCapturingToast(tab.id, { title: title, url: url });
      return storageGet([K.apiKey, K.classifierPrompt, K.fallbackFolder]).then(
        (settings: StoredSettings) => {
          // Classify within the target bucket; default account unless the prompt asks for device.
          const bucket = resolveTargetBucket(
            settings[K.classifierPrompt] || DEFAULT_CLASSIFIER_PROMPT,
          );
          return Promise.all([
            getBucketContext(bucket),
            findBookmarkByNormalizedUrl(url),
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
              // If the URL is already bookmarked, stop here: notify with the existing location, do not create/move.
              if (existing) {
                return resolveExistingLocation(existing).then((existingLoc) => {
                  const pending = buildDuplicatePending(tab, url, existing, existingLoc, bucket);
                  return storageSet({ [K.pending]: pending }).then(() => {
                    notifyPanel();
                    // In-page toast shows "Already bookmarked" with the existing hierarchy; side panel shows the same location.
                    // Fire-and-forget: restricted pages cannot host the toast and keep the tab untouched.
                    void showVerifyToast(tab.id as number, pending);
                    return pending;
                  });
                });
              }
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
                    existingId: null,
                    title: title,
                    url: url,
                    targetParentId: targetParentId,
                  }).then((saved: ChromeBookmarkNode) => {
                    // Anchor the toast 15s countdown to the successful save, not toast open.
                    const savedAtMs = Date.now();
                    return findFolderWithPath(null, targetParentId).then(
                      (ctx: { folder: ChromeBookmarkNode | null; path: string }) => {
                        const pending: PendingVerification = {
                          bookmarkId: saved.id,
                          title: title,
                          url: url,
                          previousParentId: null,
                          targetParentId: targetParentId,
                          targetParentName: (ctx.folder && ctx.folder.title) || 'Folder',
                          reason: pick.reason || '',
                          source: pick.source || 'muse',
                          timestamp: savedAtMs,
                          bucket: bucket,
                          targetParentPath: ctx.path,
                          wasDuplicate: false,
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
