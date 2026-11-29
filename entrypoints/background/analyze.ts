// Background audit handler: runs the deterministic audit.
// Uses chrome.bookmarks.getTree (chrome.bookmarks) for the authoritative tree.
import { analyzeTree } from '../../lib/analysis';
import { getFullTree } from './bookmarks';

// Fetch tree via chrome.bookmarks and run audit; pure for reuse in messages.
// Bucket scopes the analysis to "In my Google account" vs "Only on this device".
export function runAudit(bucket: AuditBucket = 'all'): Promise<BookmarkAudit> {
  return getFullTree().then((tree) => analyzeTree(tree, Date.now(), bucket));
}
