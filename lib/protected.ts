// Protected system folders: "Bookmarks bar" and "Other bookmarks" cannot be
// moved, renamed, or deleted, and their names are reserved for new folders.
// Pure helpers only (no chrome.* calls) so background, side panel, and fallbacks share one rule.
export const RESERVED_FOLDER_NAMES: readonly string[] = ['Bookmarks bar', 'Other bookmarks'];

/* Normalize a folder name for reserved-name comparison (trim, collapse spaces, lowercase). */
function normalizeFolderName(name: unknown): string {
  return String(name || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

const RESERVED_NORMALIZED = new Set(RESERVED_FOLDER_NAMES.map(normalizeFolderName));

/* True when a folder name uses a reserved system name in any casing/spacing. */
export function isReservedFolderName(name: unknown): boolean {
  return RESERVED_NORMALIZED.has(normalizeFolderName(name));
}

/* User-facing error shown when a reserved name is used for a new/renamed folder. */
export function reservedFolderNameError(name: string): string {
  return (
    'Cannot use the name "' +
    String(name || '').trim() +
    '". ' +
    '"Bookmarks bar" and "Other bookmarks" are reserved.'
  );
}

/* Throw when a new/renamed folder name is reserved; otherwise do nothing. */
export function assertFolderNameAllowed(name: string): void {
  if (isReservedFolderName(name)) throw new Error(reservedFolderNameError(name));
}

/* True when a live tree node is a protected system folder (id 1/2 or reserved top-level). */
export function isProtectedFolderNode(
  node:
    | {
        id?: string;
        title?: string;
        parentId?: string;
      }
    | null
    | undefined,
): boolean {
  if (!node || !node.id) return false;
  if (node.id === '0') return false;
  if (node.id === '1' || node.id === '2') return true;
  const isTopLevel = node.parentId === '0';
  if (!isTopLevel) return false;
  return isReservedFolderName(node.title);
}

/* True when a chat-snapshot folder entry refers to a protected system folder. */
export function isProtectedSnapshotFolder(
  folder:
    | {
        id?: string;
        title?: string;
        path?: string;
      }
    | null
    | undefined,
): boolean {
  if (!folder || !folder.id) return false;
  if (folder.id === '1' || folder.id === '2') return true;
  const path = String(folder.path || '');
  const isTopLevel = !path.includes('/');
  if (!isTopLevel) return false;
  return isReservedFolderName(folder.title);
}

/* Walk a full tree and collect every protected system-folder id. */
export function protectedFolderIdSet(
  tree: { children?: unknown[] }[] | null | undefined,
): Set<string> {
  const out = new Set<string>();
  const walk = (n: unknown): void => {
    if (!n || typeof n !== 'object') return;
    const node = n as { id?: string; title?: string; parentId?: string; children?: unknown[] };
    if (isProtectedFolderNode(node)) out.add(String(node.id));
    (node.children || []).forEach(walk);
  };
  (tree || []).forEach(walk);
  return out;
}

/* True when the tree node with this id is protected (looks it up by id). */
export function isProtectedFolderIdInTree(
  tree: { children?: unknown[] }[] | null | undefined,
  id: string | null | undefined,
): boolean {
  if (!id) return false;
  let found = false;
  const walk = (n: unknown): void => {
    if (found || !n || typeof n !== 'object') return;
    const node = n as { id?: string; title?: string; parentId?: string; children?: unknown[] };
    if (String(node.id) === String(id) && isProtectedFolderNode(node)) found = true;
    (node.children || []).forEach(walk);
  };
  (tree || []).forEach(walk);
  return found;
}
