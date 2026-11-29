// Bookmark health audit and cleanup planning.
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
const VERY_STALE_MS = 2 * 365 * 24 * 60 * 60 * 1000;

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
  hasTwoBuckets: boolean;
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
  return { account, device, hasTwoBuckets: account.length > 0 && device.length > 0 };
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

// Flatten the tree into folder infos and bookmark summaries with paths.
// Keeps all Chrome fields on bookmarks for date-based staleness checks.
function flattenTree(tree: ChromeBookmarkNode[]): {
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
        path,
        depth,
        childCount,
        bookmarkCount: bmCount,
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
export function buildDuplicateInfo(
  bookmarks: (BookmarkSummary & { folderPath?: string })[],
  folders?: { id: string; title: string; path: string }[],
): DuplicateInfo {
  const pathById = new Map<string, string>();
  (folders || []).forEach((f) => pathById.set(f.id, f.path));
  const byNorm = new Map<string, DuplicateCopy[]>();
  (bookmarks || []).forEach((b) => {
    const norm = normalizeUrl(b.url || '');
    if (!norm) return;
    const folderPath =
      (b as { folderPath?: string }).folderPath || pathById.get(b.parentId || '') || '(root)';
    const copy: DuplicateCopy = {
      id: b.id,
      title: b.title || '(untitled)',
      url: b.url || '',
      parentId: b.parentId,
      folderPath,
      dateAdded: b.dateAdded,
    };
    const arr = byNorm.get(norm) || [];
    arr.push(copy);
    byNorm.set(norm, arr);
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
  groups.sort(
    (a, b) => b.copies.length - a.copies.length || a.normalizedUrl.localeCompare(b.normalizedUrl),
  );
  return { totalGroups: groups.length, totalExtra, groups };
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

// Map a brokenReason string to a triage tier for UI grouping and weighted health scoring.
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

// Detect generic/untitled titles that hurt search and display.
function isUntitled(title: string): boolean {
  const t = String(title || '').trim();
  if (!t) return true;
  if (GENERIC_TITLES.has(t.toLowerCase())) return true;
  if (/^(untitled|bookmark|new tab)(\s*\(?\d*\)?)?$/i.test(t)) return true;
  return false;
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

// Compute health score (0..100) and friendly grade from issue counts.
function scoreHealth(counts: {
  duplicateBookmarks: number;
  emptyFolders: number;
  orphans: number;
  duplicateFolderGroups: number;
  broken: number;
  brokenUnsafe?: number;
  brokenDeviceOnly?: number;
  brokenTrulyBroken?: number;
  untitled: number;
  tracking: number;
  stale: number;
  deep: number;
}): { score: number; grade: BookmarkAudit['grade']; breakdown: AuditHealthBreakdown[] } {
  const breakdown: AuditHealthBreakdown[] = [];
  let score = 100;
  const dDup = Math.min(20, counts.duplicateBookmarks * 2);
  const dEmpty = Math.min(10, counts.emptyFolders * 1);
  const dOrphan = Math.min(10, counts.orphans * 1);
  const dDupFolder = Math.min(15, counts.duplicateFolderGroups * 3);
  // Broken health is weighted by tier — unsafe > truly broken > device-only — so it feels proportionate.
  const unsafeCount = counts.brokenUnsafe ?? 0;
  const deviceOnlyCount = counts.brokenDeviceOnly ?? 0;
  const trueBrokenCount =
    counts.brokenTrulyBroken ?? Math.max(0, counts.broken - unsafeCount - deviceOnlyCount);
  const dBroken = Math.min(15, unsafeCount * 5 + trueBrokenCount * 3 + deviceOnlyCount * 1);
  const dUntitled = Math.min(15, counts.untitled * 2);
  const dTracking = Math.min(5, counts.tracking * 0.5);
  const dStale = Math.min(10, counts.stale * 0.3);
  const dDeep = Math.min(5, counts.deep * 1);
  if (dDup)
    breakdown.push({ label: 'Duplicates (' + counts.duplicateBookmarks + ')', deduction: dDup });
  if (dEmpty)
    breakdown.push({ label: 'Empty folders (' + counts.emptyFolders + ')', deduction: dEmpty });
  if (dOrphan)
    breakdown.push({ label: 'Root orphans (' + counts.orphans + ')', deduction: dOrphan });
  if (dDupFolder)
    breakdown.push({
      label: 'Duplicate folders (' + counts.duplicateFolderGroups + ')',
      deduction: dDupFolder,
    });
  if (dBroken) {
    const parts: string[] = [];
    if (unsafeCount) parts.push(unsafeCount + ' unsafe');
    if (trueBrokenCount) parts.push(trueBrokenCount + ' broken');
    if (deviceOnlyCount) parts.push(deviceOnlyCount + ' device-only');
    const label = parts.length
      ? 'Broken (' + parts.join(', ') + ')'
      : 'Broken (' + counts.broken + ')';
    breakdown.push({ label, deduction: dBroken });
  }
  if (dUntitled)
    breakdown.push({ label: 'Untitled (' + counts.untitled + ')', deduction: dUntitled });
  if (dTracking)
    breakdown.push({ label: 'Tracking (' + counts.tracking + ')', deduction: dTracking });
  if (dStale) breakdown.push({ label: 'Stale (' + counts.stale + ')', deduction: dStale });
  if (dDeep) breakdown.push({ label: 'Deep nesting (' + counts.deep + ')', deduction: dDeep });
  score -= dDup + dEmpty + dOrphan + dDupFolder + dBroken + dUntitled + dTracking + dStale + dDeep;
  score = Math.max(0, Math.min(100, Math.round(score)));
  let grade: BookmarkAudit['grade'] = 'Excellent';
  if (score >= 85) grade = 'Excellent';
  else if (score >= 70) grade = 'Good';
  else if (score >= 45) grade = 'Fair';
  else grade = 'Needs work';
  return { score, grade, breakdown };
}

// Estimate health after applying selected findings (reverses their deductions).
export function projectHealthAfterCleanup(
  audit: BookmarkAudit,
  selectedKinds: Set<string> | string[],
): { score: number; grade: BookmarkAudit['grade']; delta: number } {
  const selected = Array.isArray(selectedKinds) ? new Set(selectedKinds) : selectedKinds;
  const findings = (audit && audit.findings) || [];
  let recovered = 0;
  findings.forEach((f) => {
    if (!selected.has(f.kind)) return;
    if (!f.sampleOps || f.sampleOps.length === 0) return;
    if (f.kind === 'duplicates') recovered += Math.min(20, f.count * 2);
    else if (f.kind === 'empty_folders') recovered += Math.min(10, f.count * 1);
    else if (f.kind === 'duplicate_folders') recovered += Math.min(15, Math.ceil(f.count / 1) * 3);
    else if (f.kind === 'broken') {
      // Re-apply tier weights — derive counts from items so the projection matches the new scoring.
      let unsafe = 0;
      let deviceOnly = 0;
      let trueBroken = 0;
      (f.items || []).forEach((it) => {
        const tier = (it as { tier?: string }).tier || brokenTierFromReason(it.extra);
        if (tier === 'unsafe') unsafe++;
        else if (tier === 'device-only') deviceOnly++;
        else trueBroken++;
      });
      // Fall back to total when items were truncated (count > items.length).
      if (f.count !== (f.items || []).length) {
        // Scale by proportion when truncated.
        const scale = (f.items || []).length ? f.count / (f.items || []).length : 1;
        unsafe = Math.round(unsafe * scale);
        deviceOnly = Math.round(deviceOnly * scale);
        trueBroken = Math.round(trueBroken * scale);
        if (unsafe + deviceOnly + trueBroken !== f.count) {
          trueBroken += f.count - (unsafe + deviceOnly + trueBroken);
        }
      }
      recovered += Math.min(15, unsafe * 5 + trueBroken * 3 + deviceOnly * 1);
    } else if (f.kind === 'tracking') recovered += Math.min(5, f.count * 0.5);
  });
  const before = audit.healthScore;
  const score = Math.max(0, Math.min(100, Math.round(before + recovered)));
  let grade: BookmarkAudit['grade'] = 'Excellent';
  if (score >= 85) grade = 'Excellent';
  else if (score >= 70) grade = 'Good';
  else if (score >= 45) grade = 'Fair';
  else grade = 'Needs work';
  return { score, grade, delta: score - before };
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

// Main audit: scan the tree and return totals, health, findings, and domain stats.
// Bucket filters the tree to "In my Google account" vs "Only on this device" buckets.
export function analyzeTree(
  tree: ChromeBookmarkNode[],
  now = Date.now(),
  bucket: AuditBucket = 'all',
): BookmarkAudit {
  const scoped = filterTreeByBucket(tree, bucket);
  const { folders, bookmarks } = flattenTree(scoped);
  const byId = new Map<string, AuditFolderInfo>();
  folders.forEach((f) => byId.set(f.id, f));
  // Duplicates: group by normalized URL.
  const dupMap = new Map<string, (BookmarkSummary & { folderPath: string })[]>();
  bookmarks.forEach((b) => {
    const k = normalizeUrl(b.url || '');
    if (!k) return;
    const arr = dupMap.get(k) || [];
    arr.push(b);
    dupMap.set(k, arr);
  });
  const duplicateGroups = Array.from(dupMap.values()).filter((g) => g.length > 1);
  const duplicateBookmarks = duplicateGroups.reduce((s, g) => s + g.length - 1, 0);
  // Empty folders: childCount 0; sorted by full path so review order is stable and scannable.
  const emptyFolders = [...folders]
    .filter((f) => f.childCount === 0)
    .sort((a, b) => a.path.localeCompare(b.path) || a.title.localeCompare(b.title));
  // Duplicate folder names (case-insensitive).
  const folderByName = new Map<string, AuditFolderInfo[]>();
  folders.forEach((f) => {
    const k = f.title.trim().toLowerCase();
    if (!k) return;
    const arr = folderByName.get(k) || [];
    arr.push(f);
    folderByName.set(k, arr);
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
  const veryStale = stale.filter((b) => !b.dateAdded || now - b.dateAdded > VERY_STALE_MS);
  // Untitled / generic.
  const untitled = bookmarks.filter((b) => isUntitled(b.title));
  // Broken / suspicious URLs.
  const broken = bookmarks
    .map((b) => ({ b, reason: brokenReason(b.url || '') }))
    .filter((x) => x.reason !== null) as {
    b: BookmarkSummary & { folderPath: string };
    reason: string;
  }[];
  // Tracking params.
  const tracking = bookmarks.filter((b) => hasTrackingParams(b.url || ''));
  // Long titles.
  const longTitles = bookmarks.filter((b) => (b.title || '').length > 90);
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
  // Broken tier counts for weighted health scoring and descriptive header.
  let brokenUnsafe = 0;
  let brokenDeviceOnly = 0;
  let brokenTrulyBroken = 0;
  broken.forEach(({ reason }) => {
    const t = brokenTierFromReason(reason);
    if (t === 'unsafe') brokenUnsafe++;
    else if (t === 'device-only') brokenDeviceOnly++;
    else brokenTrulyBroken++;
  });
  const { score, grade, breakdown } = scoreHealth({
    duplicateBookmarks,
    emptyFolders: emptyFolders.length,
    orphans: orphanBookmarks.length,
    duplicateFolderGroups: duplicateFolderGroups.length,
    broken: broken.length,
    brokenUnsafe,
    brokenDeviceOnly,
    brokenTrulyBroken,
    untitled: untitled.length,
    tracking: tracking.length,
    stale: stale.length,
    deep: deep.length,
  });
  const findings: AuditFinding[] = [];
  // Helper to build sample ops for safe fixes.
  // Duplicates — keep newest, delete rest.
  if (duplicateGroups.length) {
    const items: AuditItem[] = [];
    const ops: ChatOp[] = [];
    duplicateGroups.slice(0, 30).forEach((g) => {
      const sorted = [...g].sort((a, b) => (b.dateAdded || 0) - (a.dateAdded || 0));
      const keep = sorted[0];
      sorted.slice(1).forEach((dup) => {
        items.push({
          id: dup.id,
          title: dup.title || keep.title || '(untitled)',
          url: dup.url,
          path: dup.folderPath,
          extra: 'dup of "' + (keep.title || keep.url || '') + '" — keep newest',
        });
        ops.push({ op: 'delete_bookmark', bookmarkId: dup.id });
      });
    });
    const totalExtra = duplicateBookmarks;
    if (items.length < totalExtra) {
      // still surface count accurately even if list truncated
    }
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
      items: items.slice(0, 50),
      sampleOps: ops.slice(0, 100),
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
  // Duplicate folder names
  if (duplicateFolderGroups.length) {
    const items: AuditItem[] = [];
    const ops: ChatOp[] = [];
    duplicateFolderGroups.forEach((group) => {
      const canon = group[0];
      group.slice(1).forEach((dup) => {
        items.push({
          id: dup.id,
          title: dup.title,
          path: dup.path,
          extra: 'merge into "' + canon.path + '"',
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
  // Stale
  if (stale.length) {
    const sortedStale = [...stale].sort((a, b) => (a.dateAdded || 0) - (b.dateAdded || 0));
    findings.push({
      id: 'stale',
      kind: 'stale',
      title: 'Stale bookmarks (1yr+)',
      description:
        stale.length +
        ' bookmark' +
        (stale.length === 1 ? '' : 's') +
        ' untouched for 12+ months' +
        (veryStale.length ? ' (' + veryStale.length + ' over 2yr)' : '') +
        '. Review and archive or delete.',
      severity: 'low',
      count: stale.length,
      items: sortedStale.slice(0, 60).map((b) => ({
        id: b.id,
        title: b.title,
        url: b.url,
        path: b.folderPath,
        extra: ageLabel(b.dateAdded, now),
      })),
      sampleOps: [], // destructive; user must confirm explicitly
    });
  }
  // Untitled
  if (untitled.length) {
    findings.push({
      id: 'untitled',
      kind: 'untitled',
      title: 'Untitled / generic',
      description: untitled.length + ' with empty or generic titles — search fails.',
      severity: 'medium',
      count: untitled.length,
      items: untitled.slice(0, 50).map((b) => ({
        id: b.id,
        title: b.title || '(no title)',
        url: b.url,
        path: b.folderPath,
      })),
      sampleOps: [],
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
  // Tracking
  if (tracking.length) {
    const ops: ChatOp[] = [];
    const items: AuditItem[] = [];
    tracking.slice(0, 60).forEach((b) => {
      const cleaned = cleanUrlWithNoTracking(b.url || '');
      items.push({
        id: b.id,
        title: b.title,
        url: b.url,
        path: b.folderPath,
        extra: cleaned,
      });
      ops.push({ op: 'rename_bookmark', bookmarkId: b.id, newUrl: cleaned });
    });
    findings.push({
      id: 'tracking',
      kind: 'tracking',
      title: 'Tracking params in URL',
      description: tracking.length + ' with utm_/fbclid/gclid — clean to shareable form.',
      severity: 'low',
      count: tracking.length,
      items,
      sampleOps: ops.slice(0, 100),
    });
  }
  // Long titles
  if (longTitles.length) {
    findings.push({
      id: 'long_titles',
      kind: 'long_titles',
      title: 'Very long titles',
      description: longTitles.length + ' >90 chars — truncate for scannability.',
      severity: 'low',
      count: longTitles.length,
      items: longTitles.slice(0, 40).map((b) => ({
        id: b.id,
        title: b.title.slice(0, 110) + (b.title.length > 110 ? '…' : ''),
        url: b.url,
        path: b.folderPath,
        extra: b.title.length + ' chars',
      })),
      sampleOps: [],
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
  const suggestions: AuditSuggestionStep[] = [];
  if (duplicateGroups.length)
    suggestions.push({
      id: 's-dup',
      title: 'Remove duplicates first',
      description:
        'Deleting ' +
        duplicateBookmarks +
        ' duplicates is safest and frees the most space without losing meaning.',
      severity: 'high',
    });
  if (emptyFolders.length)
    suggestions.push({
      id: 's-empty',
      title: 'Delete empty folders',
      description: emptyFolders.length + ' empty — remove to reduce clutter and sync churn.',
      severity: 'medium',
    });
  if (duplicateFolderGroups.length)
    suggestions.push({
      id: 's-dupfolder',
      title: 'Merge duplicate folders',
      description:
        'Consolidate same-name folders into one canonical per name, then delete the empty dup.',
      severity: 'high',
    });
  if (orphanBookmarks.length)
    suggestions.push({
      id: 's-orphan',
      title: 'File root bookmarks',
      description: 'Move ' + orphanBookmarks.length + ' orphan(s) into Inbox or right category.',
      severity: 'medium',
    });
  if (broken.length)
    suggestions.push({
      id: 's-broken',
      title: 'Prune broken links',
      description: broken.length + ' suspicious — delete or fix after spot-checking.',
      severity: 'high',
    });
  if (tracking.length)
    suggestions.push({
      id: 's-tracking',
      title: 'Clean tracking params',
      description: tracking.length + ' URLs — strip utm/fbclid for shorter, shareable bookmarks.',
      severity: 'low',
    });
  if (stale.length)
    suggestions.push({
      id: 's-stale',
      title: 'Archive stale',
      description: stale.length + ' older than 1yr — move to Archive or delete if not needed.',
      severity: 'low',
    });
  if (!suggestions.length)
    suggestions.push({
      id: 's-clean',
      title: 'Looks tidy',
      description: 'No major issues. Keep capturing with shortcuts to stay sorted.',
      severity: 'low',
    });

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
  const summary = summaryParts.join(' · ') + '. Health ' + score + '/100 (' + grade + ').';

  // Build domain frequency table with percentages (top 8 only).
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
    healthScore: score,
    grade,
    findings,
    domains,
    suggestions,
    summary,
    bucket,
    breakdown,
    hasTwoBuckets: splitTreeByBucket(tree).hasTwoBuckets,
  };
  return bookmarkAudit;
}

// Aggregate selected findings into a single previewable cleanup plan.
// Only includes findings the user explicitly selected; safe ops only.
export function buildCleanupOpsFromFindings(findings: AuditFinding[]): ChatOp[] {
  const out: ChatOp[] = [];
  findings.forEach((f) => {
    (f.sampleOps || []).forEach((op) => out.push(op));
  });
  return out;
}

// Build a rule-based fallback cleanup plan when Muse is offline.
// Prefers safe, reversible steps: dedupe > empty folders > merge dup folders > tracking > broken (with note).
export function buildRuleCleanupPlan(audit: BookmarkAudit): BookmarkChatPlan {
  const safe: AuditFinding[] = (audit.findings || []).filter(
    (f) => f.sampleOps && f.sampleOps.length > 0,
  );
  const ops: ChatOp[] = buildCleanupOpsFromFindings(safe);
  const sortedSafe = (audit.findings || []).filter((f) => f.severity === 'high').length;
  let answer = audit.summary + ' ';
  if (ops.length === 0) {
    answer += 'No safe auto-fixes — review findings manually above.';
  } else {
    const parts: string[] = [];
    safe.forEach((f) => parts.push(f.count + ' ' + f.kind));
    answer +=
      'Suggested cleanup: ' +
      parts.join(', ') +
      '. Review and apply — deletes are previewed and undoable via restore.';
  }
  if (sortedSafe && (audit.findings || []).some((f) => f.kind === 'broken')) {
    answer += ' Broken links need manual spot-check before delete.';
  }
  return {
    answer,
    actions: ops,
    note: 'Rule-based plan (offline).',
    source: 'fallback',
  };
}

// Build a snapshot for AI — folds totals and trimmed findings into a compact prompt input.
export function buildCleanupSnapshot(
  audit: BookmarkAudit,
  tree: ChromeBookmarkNode[],
): { folders: { id: string; title: string; path: string }[]; bookmarks: BookmarkSummary[] } {
  const { folders, bookmarks } = flattenTree(tree);
  const slimFolders = folders
    .slice(0, 120)
    .map((f) => ({ id: f.id, title: f.title, path: f.path }));
  const slimBookmarks = bookmarks.slice(0, 200).map((b) => ({
    id: b.id,
    title: b.title,
    url: b.url,
    parentId: b.parentId,
    index: b.index,
    dateAdded: b.dateAdded,
    dateGroupModified: b.dateGroupModified,
    dateLastUsed: b.dateLastUsed,
    folderType: b.folderType,
    syncing: b.syncing,
    unmodifiable: b.unmodifiable,
  }));
  return { folders: slimFolders, bookmarks: slimBookmarks };
}
