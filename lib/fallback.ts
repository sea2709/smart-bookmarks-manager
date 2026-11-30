// Rule-based fallback when Muse Ember is unreachable or misconfigured.
// Never throws for normal bookmark data; returns a placement suggestion
// the background can act on (folderId or null => Inbox).
import { buildDuplicateInfo } from './analysis';
import { isProtectedSnapshotFolder, isReservedFolderName } from './protected';

// Split text into comparable word tokens; drops stop words so matching is on signal terms.
function tokens(text: string): string[] {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .split(/\s+/)
    .filter((t: string) => {
      return t.length > 2 && ['the', 'and', 'for', 'with', 'from', 'into', 'that'].indexOf(t) < 0;
    });
}

// Score one folder by token overlap (title + path for nested) plus heuristics; higher is better fit.
function scoreCategory(input: ClassifyInput, category: Category): number {
  const hay = tokens([input.title, input.url, input.excerpt].join(' '));
  const nameTokens = tokens(category.title);
  const pathTokens = tokens(category.path || '');
  let score = 0;
  nameTokens.forEach((t: string) => {
    hay.forEach((h: string) => {
      if (h.indexOf(t) === 0 || t.indexOf(h) === 0) score += 2;
    });
  });
  // Path tokens give a small boost so nested folders win when parent chain matches.
  pathTokens.forEach((t: string) => {
    hay.forEach((h: string) => {
      if (h.indexOf(t) === 0 || t.indexOf(h) === 0) score += 1;
    });
  });
  // Light heuristics for common bookmark shapes.
  const blob = [input.title, input.url].join(' ').toLowerCase();
  const catBlob = [category.title, category.path].join(' ').toLowerCase();
  if (
    /github|stack overflow|stackoverflow|npm|docs|dev|debug/.test(blob) &&
    /dev|code|work|learning/.test(catBlob)
  )
    score += 2;
  if (/news|bbc|reuters|nytimes/.test(blob) && /news|read/.test(catBlob)) score += 2;
  if (/youtube|twitch|netflix/.test(blob) && /video|watch/.test(catBlob)) score += 2;
  return score;
}

// Pick the best-scoring existing category, or signal fallback folder when nothing scores.
export function classifyByRules(input: ClassifyInput): ClassifyResult {
  const categories = (input && input.categories) || [];
  let best: Category | null = null;
  let bestScore = 0;
  categories.forEach((c: Category) => {
    const s = scoreCategory(input || { title: '', url: '', excerpt: '', categories: [] }, c);
    if (s > bestScore) {
      bestScore = s;
      best = c;
    }
  });
  if (best && bestScore >= 2) {
    const b: Category = best;
    const label = b.path && b.path !== b.title ? b.path : b.title;
    return {
      folderId: b.id,
      newCategoryName: null,
      reason: 'Rule match to ' + label + ' (score ' + bestScore + ').',
      confidence: 0.55,
      source: 'fallback',
    };
  }
  return {
    folderId: null,
    newCategoryName: null,
    reason: 'No rule match; using fallback folder.',
    confidence: 0.3,
    source: 'fallback',
  };
}

// Lowercase a string for fuzzy name matching; strips surrounding quotes.
function cleanQuery(s: string): string {
  return String(s || '')
    .trim()
    .replace(/^["']+|["']+$/g, '')
    .trim();
}

// Find a folder by case-insensitive title or path fragment.
function findFolder(
  folders: { id: string; title: string; path: string }[],
  query: string,
): { id: string; title: string; path: string } | null {
  const q = cleanQuery(query).toLowerCase();
  if (!q) return null;
  const exact = folders.filter((f) => f.title.toLowerCase() === q || f.path.toLowerCase() === q);
  if (exact.length === 1) return exact[0];
  const contains = folders.filter(
    (f) => f.title.toLowerCase().includes(q) || f.path.toLowerCase().includes(q),
  );
  if (contains.length === 1) return contains[0];
  return contains.length ? contains[0] : null;
}

// Find a bookmark by title or url fragment.
function findBookmark(bookmarks: BookmarkSummary[], query: string): BookmarkSummary | null {
  const q = cleanQuery(query).toLowerCase();
  if (!q) return null;
  const exact = bookmarks.filter(
    (b) => (b.title || '').toLowerCase() === q || (b.url || '').toLowerCase() === q,
  );
  if (exact.length === 1) return exact[0];
  const contains = bookmarks.filter(
    (b) => (b.title || '').toLowerCase().includes(q) || (b.url || '').toLowerCase().includes(q),
  );
  if (contains.length === 1) return contains[0];
  return contains.length ? contains[0] : null;
}

// List bookmark titles that contain the query; used for Q&A answers.
function searchBookmarks(bookmarks: BookmarkSummary[], query: string): BookmarkSummary[] {
  const q = cleanQuery(query).toLowerCase();
  if (!q) return [];
  return bookmarks.filter(
    (b) => (b.title || '').toLowerCase().includes(q) || (b.url || '').toLowerCase().includes(q),
  );
}

// Count bookmarks under a folder id.
function countInFolder(bookmarks: BookmarkSummary[], folderId: string): number {
  return bookmarks.filter((b) => b.parentId === folderId).length;
}

// Format authoritative duplicate groups so offline chat matches cloud answer shape.
function formatDuplicateAnswer(info: DuplicateInfo): string {
  if (!info || info.totalGroups === 0) return 'No duplicate bookmark URLs found.';
  const show = info.groups.slice(0, 10);
  const fmtDate = (ts?: number): string => (ts ? new Date(ts).toISOString().slice(0, 10) : '?');
  const lines = show
    .map((g, i) => {
      const copies = g.copies
        .map((c, ci) => {
          // Bucket tag keeps same-URL per-bucket groups distinguishable.
          const bTag = c.bucket ? ' [' + c.bucket + ']' : '';
          return `  * ${ci === 0 ? '(KEEP) ' : ''}"${c.title}" — ${c.url}${bTag} — folder: ${c.folderPath || '(root)'} — added ${fmtDate(c.dateAdded)} (id=${c.id})`;
        })
        .join('\n');
      const gTag = g.copies[0]?.bucket ? ' [' + g.copies[0].bucket + ']' : '';
      return `${i + 1}. ${g.normalizedUrl}${gTag} (${g.copies.length} copies):\n${copies}`;
    })
    .join('\n');
  let out =
    `Found ${info.totalGroups} duplicate URL group(s), ${info.totalExtra} extra copy(ies) to remove (keep newest per group).\n` +
    lines;
  if (info.totalGroups > 10) out += `\n…(showing 10 of ${info.totalGroups} groups)`;
  out +=
    '\nDuplicate detection uses normalizeUrl (trailing slash, fragment, and tracking params stripped). Per-bucket only: same URL once in each bucket is not a duplicate.';
  return out;
}

// Answer a question from the live tree without any model call.
function answerQuestion(
  folders: { id: string; title: string; path: string; bucket?: 'account' | 'device' }[],
  bookmarks: BookmarkSummary[],
  rawMsg: string,
  duplicateInfo?: DuplicateInfo,
  bucket?: AuditBucket,
): string {
  const msg = cleanQuery(rawMsg).toLowerCase();
  const totalFolders = folders.length;
  const totalBookmarks = bookmarks.length;
  const bucketSuffix = bucket === 'account' ? ' [Account]' : bucket === 'device' ? ' [Device]' : '';
  // Duplicate question uses precomputed groups (normalizeUrl on full tree).
  if (/dupe|duplicat|same url|multiple copies|repeated url/.test(msg)) {
    const info =
      duplicateInfo ||
      buildDuplicateInfo(
        (bookmarks || []) as (BookmarkSummary & { folderPath?: string })[],
        folders,
      );
    const dupAns = formatDuplicateAnswer(info);
    return bucketSuffix ? bucketSuffix + ' ' + dupAns : dupAns;
  }
  if (/how many|count|total/.test(msg) && /folder/.test(msg)) {
    return `You have ${totalFolders} folder${totalFolders === 1 ? '' : 's'} and ${totalBookmarks} bookmark${totalBookmarks === 1 ? '' : 's'}${bucketSuffix}.`;
  }
  if (/how many|count|total/.test(msg) && /bookmark/.test(msg)) {
    const m = msg.match(/in (?:folder )?(.+)/);
    const target = m ? cleanQuery(m[1]) : '';
    if (target) {
      const f = findFolder(folders, target);
      if (f) return `Folder "${f.title}" has ${countInFolder(bookmarks, f.id)} bookmark(s).`;
      const hits = searchBookmarks(bookmarks, target);
      if (hits.length)
        return (
          `Found ${hits.length} bookmark(s) matching "${target}": ` +
          hits.map((b) => b.title).join(', ') +
          '.'
        );
    }
    return `You have ${totalBookmarks} bookmark(s) across ${totalFolders} folder(s)${bucketSuffix}.`;
  }
  if (/list|show|what.*folder/.test(msg)) {
    if (/bookmark/.test(msg)) {
      const m = msg.match(/(?:containing|named|matching|called)\s+(.+)/);
      const q = m ? cleanQuery(m[1].replace(/\?$/, '')) : '';
      const hits = q ? searchBookmarks(bookmarks, q) : bookmarks.slice(0, 30);
      if (!hits.length) return 'No bookmarks found.';
      return (
        `${hits.length} bookmark(s)${q ? ' matching "' + q + '"' : ''}:\n` +
        hits.map((b) => `• "${b.title}" — ${b.url}`).join('\n')
      );
    }
    return `Folders:\n` + folders.map((f) => `• "${f.title}" (${f.path})`).join('\n');
  }
  if (/my bookmarks|overview|summary/.test(msg)) {
    return (
      `You have ${totalFolders} folder(s) and ${totalBookmarks} bookmark(s).\nFolders: ` +
      folders.map((f) => f.title).join(', ') +
      `.\nRecent bookmarks: ` +
      bookmarks
        .slice(0, 10)
        .map((b) => b.title)
        .join(', ') +
      '.'
    );
  }
  const qMatch = msg.match(/(?:find|search|show me|list).*["']?(.+?)["']?(?:\?|$)/);
  const q = qMatch ? cleanQuery(qMatch[1]) : msg.split(/\s+/).slice(-2).join(' ');
  const hits = q.length > 2 ? searchBookmarks(bookmarks, q) : [];
  if (hits.length)
    return `Found ${hits.length}:\n` + hits.map((b) => `• "${b.title}" (${b.url})`).join('\n');
  return `I found ${totalBookmarks} bookmark(s) across ${totalFolders} folder(s). Try asking like "list bookmarks containing AI" or "how many bookmarks in Learning?". For changes, try "create folder Work", "move X to Y", or "rename A to B".`;
}

// Rule-based chat handler: parses simple commands and questions when the model is offline.
// Supports create/rename/move/delete for folders and bookmarks via fuzzy name matching.
export function planChatFallback(input: PlanChatInput): BookmarkChatPlan {
  const folders = input.folders || [];
  const bookmarks = input.bookmarks || [];
  const msg = (input.userMessage || '').trim();
  const low = msg.toLowerCase();
  const actions: ChatOp[] = [];

  const isQuestion =
    /\?$/.test(msg) ||
    /^(what|how many|how much|list|show|which|find|search|do i|does|when|where)\b/i.test(msg) ||
    /dupe|duplicat|same url|multiple copies|repeated url/.test(low) ||
    (/\bquestion\b/i.test(low) && low.length < 80);

  // ---- CREATE FOLDER: create folder "X" [in Y] ----
  let m = msg.match(
    /^create (?:a )?(?:new )?folder (?:named |called )?["']?([^"']+?)["']?(?:\s+in\s+(.+))?$/i,
  );
  if (m) {
    const name = cleanQuery(m[1]);
    if (isReservedFolderName(name)) {
      return {
        answer: `Cannot create folder "${name}". "Bookmarks bar" and "Other bookmarks" are reserved — pick another name.`,
        actions: [],
        source: 'fallback',
      };
    }
    const parentQ = m[2] ? cleanQuery(m[2]) : '';
    const parent = parentQ ? findFolder(folders, parentQ) : null;
    if (parent) {
      actions.push({ op: 'create_folder', name, parentId: parent.id });
      return {
        answer: `Ready to create folder "${name}" inside "${parent.title}". Review and apply to create it.`,
        actions,
        source: 'fallback',
      };
    }
    if (parentQ)
      return { answer: `Could not find folder "${parentQ}".`, actions: [], source: 'fallback' };
    actions.push({ op: 'create_folder', name });
    return {
      answer: `Ready to create folder "${name}". Review and apply to create it.`,
      actions,
      source: 'fallback',
    };
  }

  // ---- CREATE BOOKMARK: create bookmark "T" with url https://... [in Folder] ----
  m = msg.match(
    /^create (?:a )?(?:new )?bookmark (?:titled |named )?["']?([^"']+?)["']? (?:with url|at|to url) (https?:\/\/\S+)(?:\s+in\s+(.+))?$/i,
  );
  if (m) {
    const title = cleanQuery(m[1]);
    const url = m[2];
    const parentQ = m[3] ? cleanQuery(m[3]) : '';
    const parent = parentQ ? findFolder(folders, parentQ) : null;
    if (parentQ && !parent)
      return { answer: `Could not find folder "${parentQ}".`, actions: [], source: 'fallback' };
    actions.push({ op: 'create_bookmark', title, url, toFolderId: parent ? parent.id : undefined });
    return {
      answer: `Ready to create bookmark "${title}" at ${url}${parent ? ' in "' + parent.title + '"' : ''}. Review and apply.`,
      actions,
      source: 'fallback',
    };
  }
  m = msg.match(
    /^create (?:a )?(?:new )?bookmark (https?:\/\/\S+)(?:\s+titled\s+["']?([^"']+)["']?)?(?:\s+in\s+(.+))?$/i,
  );
  if (m) {
    const url = m[1];
    const title = m[2] ? cleanQuery(m[2]) : url;
    const parentQ = m[3] ? cleanQuery(m[3]) : '';
    const parent = parentQ ? findFolder(folders, parentQ) : null;
    if (parentQ && !parent)
      return { answer: `Could not find folder "${parentQ}".`, actions: [], source: 'fallback' };
    actions.push({ op: 'create_bookmark', title, url, toFolderId: parent ? parent.id : undefined });
    return {
      answer: `Ready to create bookmark "${title}". Review and apply.`,
      actions,
      source: 'fallback',
    };
  }

  // ---- RENAME: rename folder/bookmark X to Y OR rename X to Y ----
  m = msg.match(/^rename (?:folder|bookmark )?["']?(.+?)["']? to ["']?(.+?)["']?$/i);
  if (m) {
    const fromQ = cleanQuery(m[1]);
    const toName = cleanQuery(m[2]);
    const kindHint = /folder/i.test(msg.slice(0, 12))
      ? 'folder'
      : /bookmark/i.test(msg.slice(0, 14))
        ? 'bookmark'
        : '';
    if (kindHint === 'folder') {
      const f = findFolder(folders, fromQ);
      if (!f)
        return { answer: `Could not find folder "${fromQ}".`, actions: [], source: 'fallback' };
      if (isProtectedSnapshotFolder(f))
        return {
          answer: `"${f.title}" is a protected system folder and cannot be renamed.`,
          actions: [],
          source: 'fallback',
        };
      if (isReservedFolderName(toName))
        return {
          answer: `Cannot rename a folder to "${toName}". "Bookmarks bar" and "Other bookmarks" are reserved.`,
          actions: [],
          source: 'fallback',
        };
      actions.push({ op: 'rename_folder', folderId: f.id, newName: toName });
      return {
        answer: `Ready to rename folder "${f.title}" to "${toName}". Review and apply.`,
        actions,
        source: 'fallback',
      };
    }
    if (kindHint === 'bookmark') {
      const b = findBookmark(bookmarks, fromQ);
      if (!b)
        return { answer: `Could not find bookmark "${fromQ}".`, actions: [], source: 'fallback' };
      actions.push({ op: 'rename_bookmark', bookmarkId: b.id, newTitle: toName });
      return {
        answer: `Ready to rename bookmark "${b.title}" to "${toName}". Review and apply.`,
        actions,
        source: 'fallback',
      };
    }
    const f = findFolder(folders, fromQ);
    const b = findBookmark(bookmarks, fromQ);
    if (f && !b) {
      if (isProtectedSnapshotFolder(f))
        return {
          answer: `"${f.title}" is a protected system folder and cannot be renamed.`,
          actions: [],
          source: 'fallback',
        };
      if (isReservedFolderName(toName))
        return {
          answer: `Cannot rename a folder to "${toName}". "Bookmarks bar" and "Other bookmarks" are reserved.`,
          actions: [],
          source: 'fallback',
        };
      actions.push({ op: 'rename_folder', folderId: f.id, newName: toName });
      return {
        answer: `Ready to rename folder "${f.title}" to "${toName}". Review and apply.`,
        actions,
        source: 'fallback',
      };
    }
    if (b && !f) {
      actions.push({ op: 'rename_bookmark', bookmarkId: b.id, newTitle: toName });
      return {
        answer: `Ready to rename bookmark "${b.title}" to "${toName}". Review and apply.`,
        actions,
        source: 'fallback',
      };
    }
    if (f && b)
      return {
        answer: `"${fromQ}" matches both a folder and a bookmark. Say "rename folder ${fromQ} to ..." or "rename bookmark ${fromQ} to ..."`,
        actions: [],
        source: 'fallback',
      };
    return { answer: `Could not find "${fromQ}".`, actions: [], source: 'fallback' };
  }

  // ---- REORDER: move [kind] X to position N / index N / top ----
  m = msg.match(
    /^move (?:(folder|bookmark)\s+)?["']?(.+?)["']? to (?:the )?(?:(position|index|slot)\s+(\d+)|(top|first))$/i,
  );
  if (m) {
    const kindHint = (m[1] || '').toLowerCase();
    const targetQ = cleanQuery(m[2]);
    // Groups: 1=kind, 2=name, 3=position|index|slot, 4=digits, 5=top|first.
    const index = m[5] ? 0 : parseInt(m[4], 10);
    if (kindHint === 'bookmark') {
      const b = findBookmark(bookmarks, targetQ);
      if (!b)
        return { answer: `Could not find bookmark "${targetQ}".`, actions: [], source: 'fallback' };
      actions.push({ op: 'move_bookmark', bookmarkId: b.id, index });
      return {
        answer: `Ready to reorder bookmark "${b.title}" to position ${index}. Review and apply.`,
        actions,
        source: 'fallback',
      };
    }
    if (kindHint === 'folder') {
      const f = findFolder(folders, targetQ);
      if (!f)
        return { answer: `Could not find folder "${targetQ}".`, actions: [], source: 'fallback' };
      if (isProtectedSnapshotFolder(f))
        return {
          answer: `"${f.title}" is a protected system folder and cannot be moved.`,
          actions: [],
          source: 'fallback',
        };
      actions.push({ op: 'move_folder', folderId: f.id, index });
      return {
        answer: `Ready to reorder folder "${f.title}" to position ${index}. Review and apply.`,
        actions,
        source: 'fallback',
      };
    }
    const b = findBookmark(bookmarks, targetQ);
    const f = findFolder(folders, targetQ);
    if (b && !f) {
      actions.push({ op: 'move_bookmark', bookmarkId: b.id, index });
      return {
        answer: `Ready to reorder bookmark "${b.title}" to position ${index}. Review and apply.`,
        actions,
        source: 'fallback',
      };
    }
    if (f && !b) {
      if (isProtectedSnapshotFolder(f))
        return {
          answer: `"${f.title}" is a protected system folder and cannot be moved.`,
          actions: [],
          source: 'fallback',
        };
      actions.push({ op: 'move_folder', folderId: f.id, index });
      return {
        answer: `Ready to reorder folder "${f.title}" to position ${index}. Review and apply.`,
        actions,
        source: 'fallback',
      };
    }
    if (f && b)
      return {
        answer: `"${targetQ}" matches both a folder and a bookmark. Say "move folder ${targetQ} to position ..." or "move bookmark ${targetQ} to position ..."`,
        actions: [],
        source: 'fallback',
      };
    return { answer: `Could not find "${targetQ}".`, actions: [], source: 'fallback' };
  }

  // ---- MOVE BOOKMARK: move [bookmark] X to [folder] Y [at position N] ----
  m = msg.match(
    /^move (?:bookmark )?["']?(.+?)["']? to (?:folder )?["']?(.+?)["']?(?: at (?:position|index|slot) (\d+))?$/i,
  );
  if (m && !/folder\s+.+\s+to/i.test(msg)) {
    const fromQ = cleanQuery(m[1]);
    const toQ = cleanQuery(m[2]);
    const toFolder = findFolder(folders, toQ);
    if (!toFolder)
      return {
        answer: `Could not find destination folder "${toQ}".`,
        actions: [],
        source: 'fallback',
      };
    // Optional trailing "at position N" places the item at that sibling slot.
    const index = m[3] ? parseInt(m[3], 10) : undefined;
    const b = findBookmark(bookmarks, fromQ);
    if (b) {
      actions.push({ op: 'move_bookmark', bookmarkId: b.id, toFolderId: toFolder.id, index });
      return {
        answer: `Ready to move bookmark "${b.title}" to folder "${toFolder.title}". Review and apply.`,
        actions,
        source: 'fallback',
      };
    }
    const f = findFolder(folders, fromQ);
    if (f) {
      if (isProtectedSnapshotFolder(f))
        return {
          answer: `"${f.title}" is a protected system folder and cannot be moved.`,
          actions: [],
          source: 'fallback',
        };
      actions.push({ op: 'move_folder', folderId: f.id, toFolderId: toFolder.id, index });
      return {
        answer: `Ready to move folder "${f.title}" into "${toFolder.title}". Review and apply.`,
        actions,
        source: 'fallback',
      };
    }
    return {
      answer: `Could not find bookmark or folder "${fromQ}".`,
      actions: [],
      source: 'fallback',
    };
  }

  // ---- MOVE FOLDER: move folder X to folder Y [at position N] ----
  m = msg.match(
    /^move folder ["']?(.+?)["']? to (?:folder )?["']?(.+?)["']?(?: at (?:position|index|slot) (\d+))?$/i,
  );
  if (m) {
    const from = findFolder(folders, cleanQuery(m[1]));
    const to = findFolder(folders, cleanQuery(m[2]));
    if (!from)
      return { answer: `Could not find folder "${m[1]}".`, actions: [], source: 'fallback' };
    if (!to)
      return {
        answer: `Could not find destination folder "${m[2]}".`,
        actions: [],
        source: 'fallback',
      };
    if (isProtectedSnapshotFolder(from)) {
      return {
        answer: `"${from.title}" is a protected system folder and cannot be moved.`,
        actions: [],
        source: 'fallback',
      };
    }
    // Optional trailing "at position N" places the item at that sibling slot.
    const index = m[3] ? parseInt(m[3], 10) : undefined;
    actions.push({ op: 'move_folder', folderId: from.id, toFolderId: to.id, index });
    return {
      answer: `Ready to move folder "${from.title}" into "${to.title}". Review and apply.`,
      actions,
      source: 'fallback',
    };
  }

  // ---- DELETE: delete/remove bookmark|folder X ----
  m = msg.match(/^(delete|remove) (?:bookmark|folder )?["']?(.+?)["']?$/i);
  if (m) {
    const kindHint = /folder/i.test(msg.slice(0, 16))
      ? 'folder'
      : /bookmark/i.test(msg.slice(0, 18))
        ? 'bookmark'
        : '';
    const targetQ = cleanQuery(m[2]);
    if (kindHint === 'folder') {
      const f = findFolder(folders, targetQ);
      if (!f)
        return { answer: `Could not find folder "${targetQ}".`, actions: [], source: 'fallback' };
      if (isProtectedSnapshotFolder(f))
        return {
          answer: `"${f.title}" is a protected system folder and cannot be deleted.`,
          actions: [],
          source: 'fallback',
        };
      actions.push({ op: 'delete_folder', folderId: f.id });
      return {
        answer: `Ready to delete folder "${f.title}" and its contents. This is destructive — review and apply only if sure.`,
        actions,
        source: 'fallback',
      };
    }
    if (kindHint === 'bookmark') {
      const b = findBookmark(bookmarks, targetQ);
      if (!b)
        return { answer: `Could not find bookmark "${targetQ}".`, actions: [], source: 'fallback' };
      actions.push({ op: 'delete_bookmark', bookmarkId: b.id });
      return {
        answer: `Ready to delete bookmark "${b.title}". Review and apply.`,
        actions,
        source: 'fallback',
      };
    }
    const f = findFolder(folders, targetQ);
    const b = findBookmark(bookmarks, targetQ);
    if (f && !b) {
      if (isProtectedSnapshotFolder(f))
        return {
          answer: `"${f.title}" is a protected system folder and cannot be deleted.`,
          actions: [],
          source: 'fallback',
        };
      actions.push({ op: 'delete_folder', folderId: f.id });
      return {
        answer: `Ready to delete folder "${f.title}" and its contents. Review and apply.`,
        actions,
        source: 'fallback',
      };
    }
    if (b && !f) {
      actions.push({ op: 'delete_bookmark', bookmarkId: b.id });
      return {
        answer: `Ready to delete bookmark "${b.title}". Review and apply.`,
        actions,
        source: 'fallback',
      };
    }
    return {
      answer: `"${targetQ}" is ambiguous. Say "delete folder X" or "delete bookmark X".`,
      actions: [],
      source: 'fallback',
    };
  }

  // ---- QUESTIONS / UNKNOWN ----
  if (isQuestion || !actions.length) {
    const answer = answerQuestion(folders, bookmarks, msg, input.duplicateInfo, input.bucket);
    if (isQuestion || /^(what|how|list|show|find|search)/i.test(msg) || msg.endsWith('?')) {
      return { answer, actions: [], source: 'fallback' };
    }
    return {
      answer: `Offline mode. I can still handle simple commands: "create folder X", "create bookmark T at https://...", "rename X to Y", "move X to Y", "move X to position 2", "delete bookmark X". Or ask questions like "how many bookmarks in X?" or "list folders". Connect Muse Ember for full natural language — your message was: "${msg}"`,
      actions: [],
      source: 'fallback',
    };
  }
  return { answer: 'No actions.', actions: [], source: 'fallback' };
}
