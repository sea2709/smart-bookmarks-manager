// Background audit handler: runs the deterministic audit and AI cleanup planning.
// Uses chrome.bookmarks.getTree (chrome.bookmarks) for the authoritative tree;
// falls back to the rule-based plan when Muse is unreachable.
import { API_BASE_URL, MUSE_MODEL, STORAGE_KEYS as K } from '../../lib/defaults';
import { analyzeTree, filterTreeByBucket } from '../../lib/analysis';
import { planCleanupFallback } from '../../lib/fallback';
import { MuseClient } from '../../lib/muse_client';
import { buildChatSnapshot, getFullTree } from './bookmarks';
import { ensureDefaults, storageGet } from './storage';

// Fetch tree via chrome.bookmarks and run audit; pure for reuse in messages.
// Bucket scopes the analysis to "In my Google account" vs "Only on this device".
export function runAudit(bucket: AuditBucket = 'all'): Promise<BookmarkAudit> {
  return getFullTree().then((tree) => analyzeTree(tree, Date.now(), bucket));
}

// Generate AI or fallback cleanup plan for the current audit, scoped to bucket.
export function previewCleanup(
  userNote?: string,
  bucket: AuditBucket = 'all',
): Promise<BookmarkChatPlan> {
  return ensureDefaults()
    .then(() => {
      return Promise.all([storageGet([K.apiKey]), getFullTree()]);
    })
    .then((r: [StoredSettings, ChromeBookmarkNode[]]) => {
      const settings = r[0];
      const tree = r[1];
      const audit = analyzeTree(tree, Date.now(), bucket);
      const scoped = filterTreeByBucket(tree, bucket);
      const snap = buildChatSnapshot(scoped);
      const client = new MuseClient({
        apiKey: settings[K.apiKey],
        baseUrl: API_BASE_URL,
        model: MUSE_MODEL,
      });
      if (!client.isConfigured()) return planCleanupFallback(audit);
      return client
        .planCleanup({
          audit,
          folders: snap.folders,
          bookmarks: snap.bookmarks,
          userNote: userNote || '',
        })
        .catch(() => planCleanupFallback(audit));
    });
}
