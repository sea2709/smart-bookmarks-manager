// Bookmark audit and cleanup planning.
import { isReservedFolderName } from './protected';
// Pure, deterministic scan of the Chrome bookmark tree — no Chrome API calls,
// so the side panel can run it instantly on the already-loaded tree and the
// background can reuse the same logic for AI cleanup context.
const TRACKING_KEYS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'fbclid',
  'gclid',
  'msclkid',
  'mc_cid',
  'mc_eid',
  'igshid',
  'mc_li',
];

const GENERIC_TITLES = new Set(
  ['bookmark', 'untitled', '(untitled)', 'new tab', 'bookmark this tab'].map((t) =>
    t.toLowerCase(),
  ),
);

const STALE_MS = 365 * 24 * 60 * 60 * 1000;

// Top-level sync folder ("Mobile bookmarks") is hidden from Chrome UI and from the
// hierarchy browser — audit skips it so totals match the visible tree.
function isMobileSyncFolder(n: ChromeBookmarkNode): boolean {
  if (!n || !isFolderNode(n)) return false;
  if (n.id === '0') return false; // never hide the synthetic root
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
  return true;
}

// True when Chrome omits `type` and we must infer folder from children/url.
function isFolderNode(n: ChromeBookmarkNode): boolean {
  if (!n) return false;
  if (n.type === 'folder') return true;
  if (n.type === 'bookmark') return false;
  return Boolean(n.children && !n.url);
}

// Extract top-level nodes (children of root "0") for bucket splitting.
// Falls back to flat children when root shape is unexpected.
function getTopLevelNodes(tree: ChromeBookmarkNode[]): ChromeBookmarkNode[] {
  if (!tree || !tree.length) return [];
  const root = tree[0];
  if (root && root.children && root.id === '0') return root.children || [];
  if (root && root.children) return root.children || [];
  return tree;
}
// Split top nodes into account vs device by title occurrence (first -> account, second -> device).
// Chrome merges "In my Google account" and "Only on this device"; duplicates share titles.
export function splitTreeByBucket(tree: ChromeBookmarkNode[]): {
  account: ChromeBookmarkNode[];
  device: ChromeBookmarkNode[];
} {
  const top = getTopLevelNodes(tree).filter((n) => !isMobileSyncFolder(n));
  const titleCount: Record<string, number> = {};
  const account: ChromeBookmarkNode[] = [];
  const device: ChromeBookmarkNode[] = [];
  top.forEach((n) => {
    const key = (n.title || '').toLowerCase();
    const occ = titleCount[key] || 0;
    titleCount[key] = occ + 1;
    if (occ === 0) account.push(n);
    else device.push(n);
  });
  return { account, device };
}

// Return a synthetic tree scoped to the chosen bucket; "all" returns the original.
export function filterTreeByBucket(
  tree: ChromeBookmarkNode[],
  bucket: AuditBucket,
): ChromeBookmarkNode[] {
  if (!bucket || bucket === 'all') return tree;
  const { account, device } = splitTreeByBucket(tree);
  const nodes = bucket === 'account' ? account : device;
  if (!nodes.length) return [{ id: '0', title: '', type: 'folder', children: [] }];
  return [{ id: '0', title: '', type: 'folder', children: nodes }];
}

// Walk one bucket subtree and tag every node id with its bucket scope.
function tagBucketNodes(
  nodes: ChromeBookmarkNode[],
  scope: 'account' | 'device',
  out: Map<string, 'account' | 'device'>,
): void {
  nodes.forEach((n) => {
    if (!n) return;
    out.set(n.id, scope);
    (n.children || []).forEach((c) => tagBucketNodes([c], scope, out));
  });
}

// Map every node id to its sync bucket so duplicate checks can stay per-bucket.
export function buildBucketOf(tree: ChromeBookmarkNode[]): Map<string, 'account' | 'device'> {
  const { account, device } = splitTreeByBucket(tree);
  const out = new Map<string, 'account' | 'device'>();
  tagBucketNodes(account, 'account', out);
  tagBucketNodes(device, 'device', out);
  return out;
}

// Pick the capture target bucket from the classifier prompt; default account unless device is asked for.
export function resolveTargetBucket(prompt: string): 'account' | 'device' {
  if (prompt && /\bdevice\b/i.test(prompt)) return 'device';
  return 'account';
}

// Flatten the tree into folder infos and bookmark summaries with paths.
// Keeps all Chrome fields on bookmarks for date-based staleness checks.
// Bucket tags come from bucketOf so duplicate grouping can stay per-bucket.
function flattenTree(
  tree: ChromeBookmarkNode[],
  bucketOf?: Map<string, 'account' | 'device'>,
): {
  folders: AuditFolderInfo[];
  bookmarks: (BookmarkSummary & { folderPath: string })[];
} {
  const folders: AuditFolderInfo[] = [];
  const bookmarks: (BookmarkSummary & { folderPath: string })[] = [];
  const walk = (node: ChromeBookmarkNode, curPath: string, depth: number): void => {
    if (!node) return;
    if (isMobileSyncFolder(node)) return;
    if (isFolderNode(node) && node.id !== '0') {
      const path = curPath ? curPath + ' / ' + node.title : node.title;
      const childCount = (node.children || []).length;
      let bmCount = 0;
      const count = (c: ChromeBookmarkNode): void => {
        if (!isFolderNode(c) && c.url) bmCount++;
        (c.children || []).forEach(count);
      };
      (node.children || []).forEach(count);
      folders.push({
        id: node.id,
        title: node.title,
        parentId: node.parentId,
        path,
        depth,
        childCount,
        bookmarkCount: bmCount,
        bucket: bucketOf ? bucketOf.get(node.id) : undefined,
      });
      (node.children || []).forEach((c) => walk(c, path, depth + 1));
    } else if (!isFolderNode(node) && node.url) {
      bookmarks.push({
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
        folderPath: curPath,
        bucket: bucketOf ? bucketOf.get(node.id) : undefined,
      });
    } else {
      (node.children || []).forEach((c) => walk(c, curPath, depth));
    }
  };
  (tree || []).forEach((n) => walk(n, '', 0));
  return { folders, bookmarks };
}

// Normalize URL for duplicate detection: lowercase scheme/host, drop fragment,
// drop tracking params, sort remaining query keys, trim trailing slash.
export function normalizeUrl(raw: string): string {
  const fallback = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/#.*$/, '')
    .replace(/\/$/, '');
  if (!raw) return fallback;
  try {
    const u = new URL(raw);
    const protocol = u.protocol.toLowerCase();
    const host = u.hostname.toLowerCase();
    const port = u.port ? ':' + u.port : '';
    const path = u.pathname.replace(/\/$/, '') || '/';
    const entries: [string, string][] = [];
    u.searchParams.forEach((v, k) => {
      if (TRACKING_KEYS.includes(k.toLowerCase())) return;
      entries.push([k, v]);
    });
    entries.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
    const qs = entries.length
      ? '?' + entries.map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&')
      : '';
    return protocol + '//' + host + port + path + qs;
  } catch {
    return fallback;
  }
}

// List tracking keys present in a URL so UI can show removable chips and audit can count.
export function trackingParamsInUrl(raw: string): string[] {
  if (!raw) return [];
  try {
    const u = new URL(raw);
    const found: string[] = [];
    u.searchParams.forEach((_v, k) => {
      if (TRACKING_KEYS.includes(k.toLowerCase())) found.push(k.toLowerCase());
    });
    return Array.from(new Set(found));
  } catch {
    return [];
  }
}

// Strip tracking params but keep meaningful query so cleaned URL still resolves.
export function cleanUrlWithNoTracking(raw: string): string {
  if (!raw) return '';
  try {
    const u = new URL(raw);
    TRACKING_KEYS.forEach((k) => u.searchParams.delete(k));
    return u.toString();
  } catch {
    return raw;
  }
}

// Build authoritative duplicate groups via normalizeUrl so chat does not recount from sample.
// Copies are newest-first so callers can suggest the first copy to keep.
// Grouping is per-bucket: the same URL once in each bucket is NOT a duplicate.
// Bucket comes from the bookmark tag or bucketOf; untagged inputs are single-bucket.
export function buildDuplicateInfo(
  bookmarks: (BookmarkSummary & { folderPath?: string })[],
  folders?: { id: string; title: string; path: string; bucket?: 'account' | 'device' }[],
  bucketOf?: Map<string, 'account' | 'device'>,
): DuplicateInfo {
  const pathById = new Map<string, string>();
  (folders || []).forEach((f) => pathById.set(f.id, f.path));
  const byNorm = new Map<string, DuplicateCopy[]>();
  (bookmarks || []).forEach((b) => {
    const norm = normalizeUrl(b.url || '');
    if (!norm) return;
    const folderPath =
      (b as { folderPath?: string }).folderPath || pathById.get(b.parentId || '') || '(root)';
    // Bucket scoping key keeps cross-bucket same-URL entries in separate groups.
    const bucket = b.bucket || (bucketOf ? bucketOf.get(b.id) : undefined);
    const copy: DuplicateCopy = {
      id: b.id,
      title: b.title || '(untitled)',
      url: b.url || '',
      parentId: b.parentId,
      folderPath,
      dateAdded: b.dateAdded,
      bucket,
    };
    const key = (bucket || '') + '\u0000' + norm;
    const arr = byNorm.get(key) || [];
    arr.push(copy);
    byNorm.set(key, arr);
  });
  const groups: DuplicateGroup[] = [];
  let totalExtra = 0;
  Array.from(byNorm.entries()).forEach(([, copies]) => {
    if (copies.length < 2) return;
    copies.sort((a, b) => (b.dateAdded || 0) - (a.dateAdded || 0));
    totalExtra += copies.length - 1;
    const norm = normalizeUrl(copies[0].url);
    groups.push({ normalizedUrl: norm, copies });
  });
  // Sort by bucket first so 'all' listings keep each bucket's groups together.
  groups.sort(
    (a, b) =>
      (a.copies[0]?.bucket || '').localeCompare(b.copies[0]?.bucket || '') ||
      b.copies.length - a.copies.length ||
      a.normalizedUrl.localeCompare(b.normalizedUrl),
  );
  return { totalGroups: groups.length, totalExtra, groups };
}

// Build duplicate info straight from a tree, scoped per-bucket even for 'all'.
export function buildDuplicateInfoByTree(
  tree: ChromeBookmarkNode[],
  bucket: AuditBucket = 'all',
): DuplicateInfo {
  const scoped = filterTreeByBucket(tree, bucket);
  const bucketOf = buildBucketOf(scoped);
  // Single-bucket scoped trees mislabel via split; force the requested bucket.
  if (bucket !== 'all') bucketOf.forEach((_, id) => bucketOf.set(id, bucket));
  const { folders, bookmarks } = flattenTree(scoped, bucketOf);
  return buildDuplicateInfo(bookmarks, folders, bucketOf);
}

// True when URL has any tracking param (e.g. utm_*, fbclid) worth cleaning.
function hasTrackingParams(url: string): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    let hit = false;
    u.searchParams.forEach((_v, k) => {
      if (TRACKING_KEYS.includes(k.toLowerCase())) hit = true;
    });
    return hit;
  } catch {
    return false;
  }
}

// Tier for broken-link triage: unsafe (javascript:/data:), device-only (chrome/file/localhost), or likely broken.
type BrokenTier = 'unsafe' | 'device-only' | 'broken';

// Map a brokenReason string to a triage tier for UI grouping.
// Unsafe is security-sensitive, device-only is intentional-but-non-portable, broken is truly non-resolving.
function brokenTierFromReason(reason: string | null | undefined): BrokenTier {
  const r = String(reason || '').toLowerCase();
  if (r.includes('javascript:') || r.includes('data:')) return 'unsafe';
  if (
    r.includes('chrome internal') ||
    r.includes('chrome-extension') ||
    r.includes('file://') ||
    r.includes('localhost')
  )
    return 'device-only';
  return 'broken';
}

// Map tier to ordinal for stable sorting — unsafe first, then device-only, then truly broken.
const BROKEN_TIER_RANK: Record<BrokenTier, number> = { unsafe: 0, 'device-only': 1, broken: 2 };

// Suspicious/broken URL check: bad scheme, missing host, javascript/data, or unparsable.
function brokenReason(url: string): string | null {
  if (!url || !url.trim()) return 'missing URL';
  const trimmed = url.trim();
  if (trimmed.startsWith('javascript:')) return 'javascript: URL';
  if (trimmed.startsWith('data:')) return 'data: URL';
  if (
    trimmed.startsWith('chrome://') ||
    trimmed.startsWith('chrome-extension:') ||
    trimmed.startsWith('view-source:')
  )
    return 'Chrome internal — not portable';
  if (trimmed.startsWith('file://')) return 'file:// — local only';
  try {
    const u = new URL(trimmed);
    if (!u.hostname) return 'missing host';
    if (u.hostname === 'localhost' || u.hostname === '127.0.0.1') return 'localhost — device-only';
    if (!/^https?:$/.test(u.protocol)) return 'non-http scheme ' + u.protocol;
    return null;
  } catch {
    return 'unparsable URL';
  }
}

// Title-case one URL slug segment ("array-map" -> "Array Map") for suggested titles.
function titleizeSegment(segment: string): string {
  return String(segment || '')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map((w) =>
      w.length <= 2 ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase(),
    )
    .join(' ');
}

// Suggest a searchable title from the URL: last path segment + site label.
// Falls back to the site label alone for root or index/home pages.
export function suggestedTitleFromUrl(url: string): string {
  const raw = String(url || '').trim();
  if (!raw) return 'Untitled bookmark';
  try {
    const u = new URL(raw);
    const hostRaw = u.hostname.replace(/^www\./i, '').toLowerCase();
    const labels = hostRaw.split('.').filter(Boolean);
    const siteRaw = labels.length >= 2 ? labels[labels.length - 2] : labels[0] || hostRaw;
    const site = titleizeSegment(String(siteRaw).replace(/[-_]+/g, ' ')) || 'Untitled bookmark';
    const parts = u.pathname
      .split('/')
      .filter(Boolean)
      .map((p) => {
        try {
          return decodeURIComponent(p);
        } catch {
          return p;
        }
      });
    const last = parts.length ? parts[parts.length - 1] : '';
    const cleanLast = last.replace(/\.[a-z0-9]{2,5}$/i, '').trim();
    const lowerLast = cleanLast.toLowerCase();
    if (!cleanLast || ['index', 'home', 'default', 'default.aspx'].includes(lowerLast)) return site;
    const slug_title = titleizeSegment(cleanLast);
    if (!slug_title || slug_title.toLowerCase() === site.toLowerCase()) return site;
    const combined = slug_title + ' — ' + site;
    return combined.length > 60 ? combined.slice(0, 57) + '…' : combined;
  } catch {
    const host = hostOf(raw);
    return host !== '(no host)'
      ? titleizeSegment(host) || 'Untitled bookmark'
      : 'Untitled bookmark';
  }
}

// Classify why a title is untitled; null means the title is fine.
export function untitledReasonFor(title: string, url: string): UntitledReason | null {
  const t = String(title || '').trim();
  if (!t) return 'empty';
  const u = String(url || '').trim();
  if (u && t === u) return 'url-as-title';
  if (/^https?:\/\/\S+/i.test(t) || /^www\.\S+/i.test(t)) return 'url-as-title';
  if (GENERIC_TITLES.has(t.toLowerCase())) return 'generic';
  if (/^(untitled|bookmark|new tab)(\s*\(?\d*\)?)?$/i.test(t)) return 'generic';
  if (/^\(untitled\)$/i.test(t)) return 'generic';
  return null;
}

// Detect generic/untitled titles that hurt search and display.
function isUntitled(title: string, url?: string): boolean {
  return untitledReasonFor(title, url || '') !== null;
}

// Hostname for domain stats; falls back to raw prefix for weird URLs.
function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return (
      String(url || '')
        .replace(/^https?:\/\//, '')
        .split('/')[0]
        .toLowerCase() || '(no host)'
    );
  }
}

// Age bucket label for a dateAdded milliseconds value (for finding descriptions).
function ageLabel(ts: number | undefined, now: number): string {
  if (!ts) return 'unknown age';
  const diff = now - ts;
  if (diff < 30 * 24 * 60 * 60 * 1000) return 'added this month';
  if (diff < 6 * 30 * 24 * 60 * 60 * 1000)
    return 'added ' + Math.round(diff / (30 * 24 * 60 * 60 * 1000)) + 'mo ago';
  if (diff < STALE_MS) return 'added ' + Math.round(diff / (30 * 24 * 60 * 60 * 1000)) + 'mo ago';
  const y = Math.round((diff / (365 * 24 * 60 * 60 * 1000)) * 10) / 10;
  return 'added ' + y + 'yr ago';
}

// Build domain frequency table with percentages (top 8 only).
function buildDomainStats(bookmarks: { url?: string }[]): DomainStat[] {
  const m = new Map<string, number>();
  bookmarks.forEach((b) => {
    const h = hostOf(b.url || '');
    if (h) m.set(h, (m.get(h) || 0) + 1);
  });
  const total = bookmarks.length || 1;
  return Array.from(m.entries())
    .map(([domain, count]) => ({ domain, count, pct: Math.round((count / total) * 1000) / 10 }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 8);
}

// Main audit: scan the tree and return totals, findings, and domain stats.
// Bucket filters the tree to "In my Google account" vs "Only on this device" buckets.
// Duplicate URLs and folder names are always checked per-bucket — never across buckets,
// even when auditing 'all' (which audits each bucket then merges the findings).
export function analyzeTree(
  tree: ChromeBookmarkNode[],
  now = Date.now(),
  bucket: AuditBucket = 'all',
): BookmarkAudit {
  const scoped = filterTreeByBucket(tree, bucket);
  const bucketOf = buildBucketOf(scoped);
  // Single-bucket scoped trees mislabel via split; force the requested bucket.
  if (bucket !== 'all') bucketOf.forEach((_, id) => bucketOf.set(id, bucket));
  const { folders, bookmarks } = flattenTree(scoped, bucketOf);
  const byId = new Map<string, AuditFolderInfo>();
  folders.forEach((f) => byId.set(f.id, f));
  // Duplicates: group by normalized URL per-bucket (bucket + URL key).
  const dupMap = new Map<string, (BookmarkSummary & { folderPath: string })[]>();
  bookmarks.forEach((b) => {
    const k = normalizeUrl(b.url || '');
    if (!k) return;
    // Bucket-scoped key: same URL in different buckets never forms a group.
    const scopedKey = (b.bucket || '') + '\u0000' + k;
    const arr = dupMap.get(scopedKey) || [];
    arr.push(b);
    dupMap.set(scopedKey, arr);
  });
  const duplicateGroups = Array.from(dupMap.values()).filter((g) => g.length > 1);
  const duplicateBookmarks = duplicateGroups.reduce((s, g) => s + g.length - 1, 0);
  // Empty folders: childCount 0; sorted by full path so review order is stable and scannable.
  // Protected system folders ("Bookmarks bar" / "Other bookmarks") are never suggested for delete.
  const isProtectedAuditFolder = (f: AuditFolderInfo): boolean =>
    f.id === '1' || f.id === '2' || (f.depth === 0 && isReservedFolderName(f.title));
  const emptyFolders = [...folders]
    .filter((f) => f.childCount === 0 && !isProtectedAuditFolder(f))
    .sort((a, b) => a.path.localeCompare(b.path) || a.title.localeCompare(b.title));
  // Duplicate folder names (case-insensitive) only under the same parent:
  // same name under different parents (or buckets) is not a duplicate.
  const folderByName = new Map<string, AuditFolderInfo[]>();
  // Protected system folders never take part in duplicate-folder merges.
  folders
    .filter((f) => !isProtectedAuditFolder(f))
    .forEach((f) => {
      const k = f.title.trim().toLowerCase();
      if (!k) return;
      // Parent-scoped key: same name under different parents must not group.
      // parentId is authoritative; path-derived parent is a fallback for trees without ids.
      const parentKey =
        f.parentId != null && f.parentId !== ''
          ? f.parentId
          : f.path.includes(' / ')
            ? f.path.slice(0, f.path.lastIndexOf(' / '))
            : '';
      const scopedKey = (f.bucket || '') + '\u0000' + parentKey + '\u0000' + k;
      const arr = folderByName.get(scopedKey) || [];
      arr.push(f);
      folderByName.set(scopedKey, arr);
    });
  const duplicateFolderGroups = Array.from(folderByName.values()).filter((g) => g.length > 1);
  // Orphans: bookmarks sitting outside any folder (root level).
  const orphanBookmarks = bookmarks.filter((b) => {
    // Any bookmark with empty folderPath is at root — hard to find, counts as orphan.
    if (!b.folderPath) return true;
    return false;
  });
  // Stale: older than 1yr and not used in last year (dateLastUsed absent or old).
  const stale = bookmarks.filter((b) => {
    const added = b.dateAdded || 0;
    if (!added) return false;
    const age = now - added;
    if (age < STALE_MS) return false;
    const last = (b as { dateLastUsed?: number }).dateLastUsed;
    if (last && now - last < STALE_MS) return false;
    return true;
  });
  // Untitled / generic: empty, placeholder, or URL-as-title.
  const untitled = bookmarks.filter((b) => isUntitled(b.title, b.url));
  // Broken / suspicious URLs.
  const broken = bookmarks
    .map((b) => ({ b, reason: brokenReason(b.url || '') }))
    .filter((x) => x.reason !== null) as {
    b: BookmarkSummary & { folderPath: string };
    reason: string;
  }[];
  // Tracking params.
  const tracking = bookmarks.filter((b) => hasTrackingParams(b.url || ''));
  // Deep nesting: folders with depth > 3 (depth counts from top).
  const deep = folders.filter((f) => f.depth > 3);
  // Totals
  const totalBookmarks = bookmarks.length;
  const totalFolders = folders.length;
  const maxDepth = folders.reduce((m, f) => Math.max(m, f.depth), 0);
  const oldestAdded = bookmarks.reduce(
    (m, b) => (b.dateAdded ? (m === null ? b.dateAdded : Math.min(m, b.dateAdded)) : m),
    null as number | null,
  );
  const newestAdded = bookmarks.reduce(
    (m, b) => (b.dateAdded ? (m === null ? b.dateAdded : Math.max(m, b.dateAdded)) : m),
    null as number | null,
  );
  const avgPerFolder = totalFolders ? Math.round((totalBookmarks / totalFolders) * 10) / 10 : 0;
  // Broken tier counts for the finding description.
  let brokenUnsafe = 0;
  let brokenDeviceOnly = 0;
  let brokenTrulyBroken = 0;
  broken.forEach(({ reason }) => {
    const t = brokenTierFromReason(reason);
    if (t === 'unsafe') brokenUnsafe++;
    else if (t === 'device-only') brokenDeviceOnly++;
    else brokenTrulyBroken++;
  });
  const findings: AuditFinding[] = [];
  // Prefix paths with [bucket] when auditing 'all' so same-named paths stay identifiable.
  const bucketPrefix = (b?: 'account' | 'device'): string =>
    bucket === 'all' && b ? '[' + b + '] ' : '';
  // Helper to build sample ops for safe fixes.
  // Duplicates — grouped by URL so UI can show keeper + every copy.
  // Default keeper is newest; UI lets user pick a different keeper.
  if (duplicateGroups.length) {
    // Worst-first (most copies) so review order matches cleanup value.
    const sortedGroups = [...duplicateGroups].sort(
      (a, b) =>
        b.length - a.length ||
        normalizeUrl(b[0]?.url || '').localeCompare(normalizeUrl(a[0]?.url || '')),
    );
    const MAX_DUP_GROUPS = 50;
    const visibleGroups = sortedGroups.slice(0, MAX_DUP_GROUPS);
    const items: AuditItem[] = [];
    const ops: ChatOp[] = [];
    const dupGroups: DuplicateAuditGroup[] = [];
    visibleGroups.forEach((g) => {
      const sorted = [...g].sort((a, b) => (b.dateAdded || 0) - (a.dateAdded || 0));
      const keep = sorted[0];
      const bucket = keep.bucket;
      // Full copy list (keeper first) drives grouped keep/delete review UI.
      dupGroups.push({
        normalizedUrl: normalizeUrl(keep.url || ''),
        bucket,
        keeperId: keep.id,
        copies: sorted.map((c) => ({
          id: c.id,
          title: c.title || '(untitled)',
          url: c.url,
          path: c.folderPath || '(root)',
          bucket: c.bucket,
          dateAdded: c.dateAdded,
        })),
      });
      sorted.slice(1).forEach((dup) => {
        items.push({
          id: dup.id,
          title: dup.title || keep.title || '(untitled)',
          url: dup.url,
          path: bucketPrefix(dup.bucket) + dup.folderPath,
          extra: 'dup of "' + (keep.title || keep.url || '') + '" — keep newest',
          bucket: dup.bucket,
          dateAdded: dup.dateAdded,
        });
        ops.push({ op: 'delete_bookmark', bookmarkId: dup.id });
      });
    });
    findings.push({
      id: 'duplicates',
      kind: 'duplicates',
      title: 'Duplicate URLs',
      description:
        duplicateGroups.length +
        ' URL' +
        (duplicateGroups.length === 1 ? '' : 's') +
        ' duplicated — ' +
        duplicateBookmarks +
        ' extra bookmark' +
        (duplicateBookmarks === 1 ? '' : 's') +
        ' to remove. Keep newest copy per URL.',
      severity: 'high',
      count: duplicateBookmarks,
      items: items.slice(0, 100),
      sampleOps: ops.slice(0, 200),
      groupCount: duplicateGroups.length,
      duplicateGroups: dupGroups,
    });
  }
  // Empty folders: leaf folders with no children (sorted by path above).
  // Items and ops are aligned (both capped at 100) so preview totals match the review list.
  if (emptyFolders.length) {
    findings.push({
      id: 'empty_folders',
      kind: 'empty_folders',
      title: 'Empty folders',
      description:
        emptyFolders.length +
        ' folder' +
        (emptyFolders.length === 1 ? '' : 's') +
        ' with no bookmarks.',
      severity: 'medium',
      count: emptyFolders.length,
      items: emptyFolders.slice(0, 100).map((f) => ({
        id: f.id,
        title: f.title,
        path: f.path,
        extra: f.depth > 0 ? 'depth ' + f.depth : '',
      })),
      sampleOps: emptyFolders
        .slice(0, 100)
        .map((f) => ({ op: 'delete_folder' as const, folderId: f.id })),
    });
  }
  // Orphans
  if (orphanBookmarks.length) {
    findings.push({
      id: 'orphans',
      kind: 'orphans',
      title: 'Root-level bookmarks',
      description:
        orphanBookmarks.length +
        ' bookmark' +
        (orphanBookmarks.length === 1 ? '' : 's') +
        ' sitting outside any folder — hard to find.',
      severity: 'medium',
      count: orphanBookmarks.length,
      items: orphanBookmarks.slice(0, 50).map((b) => ({
        id: b.id,
        title: b.title,
        url: b.url,
        path: b.folderPath || '(root)',
      })),
      sampleOps: [], // needs destination folder; UI will offer move to Inbox
    });
  }
  // Duplicate folder names per-bucket — canonical and dup share a bucket.
  if (duplicateFolderGroups.length) {
    const items: AuditItem[] = [];
    const ops: ChatOp[] = [];
    duplicateFolderGroups.forEach((group) => {
      const canon = group[0];
      group.slice(1).forEach((dup) => {
        items.push({
          id: dup.id,
          title: dup.title,
          path: bucketPrefix(dup.bucket) + dup.path,
          extra: 'merge into "' + bucketPrefix(canon.bucket) + canon.path + '"',
          bucket: dup.bucket,
        });
      });
    });
    // Merge ops: move bookmarks from dup to canonical, then delete dup folder.
    // Need actual bookmarks per dup folder; find via flatten.
    // Build parent->bookmarks map
    const bmByParent = new Map<string, (BookmarkSummary & { folderPath: string })[]>();
    bookmarks.forEach((b) => {
      const arr = bmByParent.get(b.parentId || '') || [];
      arr.push(b);
      bmByParent.set(b.parentId || '', arr);
    });
    duplicateFolderGroups.forEach((group) => {
      const canon = group[0];
      group.slice(1).forEach((dup) => {
        const kids = bmByParent.get(dup.id) || [];
        kids.forEach((k) => {
          ops.push({ op: 'move_bookmark', bookmarkId: k.id, toFolderId: canon.id });
        });
        ops.push({ op: 'delete_folder', folderId: dup.id });
      });
    });
    findings.push({
      id: 'duplicate_folders',
      kind: 'duplicate_folders',
      title: 'Duplicate folder names',
      description:
        duplicateFolderGroups.length +
        ' name' +
        (duplicateFolderGroups.length === 1 ? '' : 's') +
        ' reused — merge keeps one canonical folder.',
      severity: 'high',
      count: items.length,
      items: items.slice(0, 50),
      sampleOps: ops.slice(0, 150),
    });
  }
  // Stale — single flat list, oldest first, delete-only (simple, no archive or tiers).
  if (stale.length) {
    const sortedStale = [...stale].sort((a, b) => (a.dateAdded || 0) - (b.dateAdded || 0));
    const items: AuditItem[] = sortedStale.slice(0, 60).map((b) => ({
      id: b.id,
      title: b.title,
      url: b.url,
      path: b.folderPath,
      extra: ageLabel(b.dateAdded, now),
      dateAdded: b.dateAdded,
      dateLastUsed: (b as { dateLastUsed?: number }).dateLastUsed,
    }));
    findings.push({
      id: 'stale',
      kind: 'stale',
      title: 'Stale · 1yr+ not opened',
      description:
        stale.length +
        ' bookmark' +
        (stale.length === 1 ? '' : 's') +
        ' not opened in 12+ months — oldest first.',
      severity: 'low',
      count: stale.length,
      items,
      sampleOps: sortedStale
        .slice(0, 100)
        .map((b) => ({ op: 'delete_bookmark' as const, bookmarkId: b.id })),
    });
  }
  // Needs a title: group by reason and carry editable suggestions from the URL.
  if (untitled.length) {
    // Oldest first so the longest-untitled junk surfaces first.
    const sortedUntitled = [...untitled].sort((a, b) => (a.dateAdded || 0) - (b.dateAdded || 0));
    const items: AuditItem[] = sortedUntitled.slice(0, 50).map((b) => {
      const reason = untitledReasonFor(b.title, b.url || '') || 'generic';
      return {
        id: b.id,
        title: b.title || '(no title)',
        url: b.url,
        path: b.folderPath,
        dateAdded: b.dateAdded,
        bucket: b.bucket,
        untitledReason: reason,
        suggestedTitle: suggestedTitleFromUrl(b.url || ''),
      };
    });
    const ops: ChatOp[] = items
      .filter((it) => it.suggestedTitle && it.suggestedTitle.trim().length > 0)
      .map((it) => ({
        op: 'rename_bookmark' as const,
        bookmarkId: it.id,
        newTitle: it.suggestedTitle as string,
      }));
    findings.push({
      id: 'untitled',
      kind: 'untitled',
      title: 'Needs a title',
      description:
        untitled.length +
        ' bookmark' +
        (untitled.length === 1 ? '' : 's') +
        ' have no useful title — hard to search. Review the suggested names, edit any field, then apply.',
      severity: 'medium',
      count: untitled.length,
      items,
      sampleOps: ops,
    });
  }
  // Broken — grouped by tier for safe triage (unsafe > device-only > truly broken).
  if (broken.length) {
    const parts: string[] = [];
    if (brokenUnsafe) parts.push(brokenUnsafe + ' unsafe');
    if (brokenTrulyBroken) parts.push(brokenTrulyBroken + ' broken');
    if (brokenDeviceOnly) parts.push(brokenDeviceOnly + ' device-only');
    const descParts = parts.length
      ? `${broken.length} risky URLs: ${parts.join(', ')} — delete unevenly: unsafe first, then broken; device-only only if not intentional.`
      : `${broken.length} may not resolve (bad scheme, localhost, unparsable).`;
    // Sort items so tiers appear together (unsafe first, then device-only, then truly broken).
    const sorted = [...broken].sort((a, b) => {
      const ta = brokenTierFromReason(a.reason);
      const tb = brokenTierFromReason(b.reason);
      return BROKEN_TIER_RANK[ta] - BROKEN_TIER_RANK[tb] || a.b.title.localeCompare(b.b.title);
    });
    findings.push({
      id: 'broken',
      kind: 'broken',
      title: 'Broken / risky URLs',
      description: descParts,
      severity: 'high',
      count: broken.length,
      items: sorted.slice(0, 60).map(({ b, reason }) => ({
        id: b.id,
        title: b.title,
        url: b.url,
        path: b.folderPath,
        extra: reason,
        tier: brokenTierFromReason(reason),
        reasonCode: reason,
      })),
      sampleOps: broken
        .slice(0, 100)
        .map(({ b }) => ({ op: 'delete_bookmark' as const, bookmarkId: b.id })),
    });
  }
  // Tracking — low severity because cleaning only drops tracker keys and keeps the rest of the query.
  // Items carry cleanedUrl + removedParams so the panel can render a verifiable before→after diff.
  if (tracking.length) {
    const ops: ChatOp[] = [];
    const items: AuditItem[] = [];
    tracking.slice(0, 60).forEach((b) => {
      const cleaned = cleanUrlWithNoTracking(b.url || '');
      const removed = trackingParamsInUrl(b.url || '');
      items.push({
        id: b.id,
        title: b.title,
        url: b.url,
        path: b.folderPath,
        extra: cleaned,
        cleanedUrl: cleaned,
        removedParams: removed,
      });
      ops.push({ op: 'rename_bookmark', bookmarkId: b.id, newUrl: cleaned });
    });
    findings.push({
      id: 'tracking',
      kind: 'tracking',
      title: 'Tracking params in URL',
      description:
        tracking.length +
        ' URLs carry utm/fbclid/gclid — cleaning removes only those params and keeps the rest. Safe to undo.',
      severity: 'low',
      count: tracking.length,
      items,
      sampleOps: ops.slice(0, 100),
    });
  }
  // Deep
  if (deep.length) {
    findings.push({
      id: 'deep',
      kind: 'deep',
      title: 'Deeply nested',
      description:
        deep.length +
        ' folder' +
        (deep.length === 1 ? '' : 's') +
        ' depth >3 — flatten 1–2 levels.',
      severity: 'low',
      count: deep.length,
      items: deep.slice(0, 40).map((f) => ({
        id: f.id,
        title: f.title,
        path: f.path,
        extra: 'depth ' + f.depth,
      })),
      sampleOps: [],
    });
  }

  const domains = buildDomainStats(bookmarks);

  const bucketLabel = bucket === 'account' ? ' [account]' : bucket === 'device' ? ' [device]' : '';
  const summaryParts: string[] = [];
  summaryParts.push(totalBookmarks + ' bookmarks in ' + totalFolders + ' folders' + bucketLabel);
  if (duplicateBookmarks) summaryParts.push(duplicateBookmarks + ' duplicates');
  if (emptyFolders.length) summaryParts.push(emptyFolders.length + ' empty folders');
  if (duplicateFolderGroups.length)
    summaryParts.push(duplicateFolderGroups.length + ' duplicate folder names');
  if (orphanBookmarks.length) summaryParts.push(orphanBookmarks.length + ' orphans');
  if (broken.length) summaryParts.push(broken.length + ' broken');
  if (stale.length) summaryParts.push(stale.length + ' stale');
  if (domains.length && domains[0])
    summaryParts.push('top domain ' + domains[0].domain + ' (' + domains[0].pct + '%)');
  const summary = summaryParts.join(' · ') + '.';

  const bookmarkAudit: BookmarkAudit = {
    scannedAt: now,
    totals: {
      bookmarks: totalBookmarks,
      folders: totalFolders,
      emptyFolders: emptyFolders.length,
      duplicateGroups: duplicateGroups.length,
      duplicateBookmarks,
      orphanBookmarks: orphanBookmarks.length,
      avgPerFolder,
      maxDepth,
      oldestAdded,
      newestAdded,
    },
    findings,
    domains,
    summary,
    bucket,
  };
  return bookmarkAudit;
}
