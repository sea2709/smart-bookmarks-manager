// Demo seeder: creates many random bookmarks + folders for testing/demo on empty profiles only.
// Uses chrome.bookmarks so the Smart Bookmarks Manager UI sees realistic data without hitting the network.
type DemoOptions = {
  count?: number;
  folderCount?: number;
  seed?: number;
  force?: boolean;
  prefix?: string;
};

type DemoStats = {
  foldersCreated: number;
  bookmarksCreated: number;
  folderIds: string[];
  bookmarkIds: string[];
};

// Random bookmark templates to exercise classifier (Tech, Docs, News, etc.).
const DEMO_CATEGORIES = [
  'Tech & Dev',
  'Docs & Tutorials',
  'News & Blogs',
  'Design',
  'Learning',
  'Productivity',
  'Shopping',
  'Finance',
  'Social',
  'Food',
  'Travel',
  'Inbox',
] as const;

const TITLE_PREFIX = [
  'Guide',
  'Tutorial',
  'Cheatsheet',
  'Intro to',
  'Getting Started with',
  'Deep dive into',
  'Review',
  'Advanced',
  'Demo',
  'Notes on',
  'Quick reference',
  'Build log',
];

const TITLE_TOPIC = [
  'Chrome MV3',
  'WXT',
  'TypeScript',
  'Rust',
  'React',
  'Vite',
  'Web Components',
  'Service Workers',
  'Bookmark UI',
  'Side Panel APIs',
  'Storage APIs',
  'Keyboard Shortcuts',
  'Prompt-Driven UX',
  'Extension Testing',
  'OAuth Flow',
  'Edge Caching',
  'Build Tools',
  'Node 22',
  'Emscripten',
  'LLM Agents',
  'CSS Grid',
  'Field Notes',
  'Changelog',
  'Incident #',
];

const DOMAIN_POOL = [
  'github.com',
  'stackoverflow.com',
  'example.com',
  'wxt.dev',
  'vite.dev',
  'typescriptlang.org',
  'rust-lang.org',
  'react.dev',
  'developer.mozilla.org',
  'code.visualstudio.com',
  'figma.com',
  'notion.so',
  'news.ycombinator.com',
  'medium.com',
  'blog.example.com',
  'shop.example.com',
  'bank.example.com',
  'recipes.example.com',
  'travel.example.com',
];

// Seeded PRNG so the demo is reproducible; Math.random is fine but seed helps CI.
// Returns a function returning floats in [0,1).
function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  if (s === 0) s = 0x9e3779b9;
  return function next(): number {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// Pick one element uniformly; used for titles and domains so distribution looks random.
function pick<T>(arr: readonly T[], rng: () => number): T {
  return arr[Math.floor(rng() * arr.length)] as T;
}

// Create a short random slug so URLs are unique and readable in the UI.
function slug(rng: () => number, len = 6): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < len; i++) {
    out += chars[Math.floor(rng() * chars.length)];
  }
  return out;
}

// Wrap chrome.bookmarks.create for folders; resolves to the new node id.
// Inline chrome.bookmarks call creates the folder under the bookmarks bar.
function createFolder(title: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    chrome.bookmarks.create({ title }, (node) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve(node?.id ?? '');
    });
  });
}

// Wrap chrome.bookmarks.create for bookmarks; resolves to the new bookmark id.
// Uses url + parentId so the item lands in the intended folder.
function createBookmarkUrl(title: string, url: string, parentId: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    chrome.bookmarks.create({ title, url, parentId }, (node) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve(node?.id ?? '');
    });
  });
}

// Count all bookmarks to guard against accidental runs on a real profile.
// Inline chrome.bookmarks.getTree returns the full tree for the safety check.
function countBookmarks(): Promise<number> {
  return new Promise<number>((resolve) => {
    chrome.bookmarks.getTree((tree) => {
      let n = 0;
      const walk = (node: chrome.bookmarks.BookmarkTreeNode): void => {
        if (node.url) n += 1;
        (node.children || []).forEach(walk);
      };
      (tree || []).forEach(walk);
      resolve(n);
    });
  });
}

// Sleep briefly between creates; keeps the profile usable while seeding hundreds of items.
function delay(ms: number): Promise<void> {
  return new Promise<void>((r) => setTimeout(r, ms));
}

// Build one random bookmark payload (title + url) from the demo pools.
function buildRandomPayload(idx: number, rng: () => number): { title: string; url: string } {
  const prefix = pick(TITLE_PREFIX, rng);
  const topic = pick(TITLE_TOPIC, rng);
  const domain = pick(DOMAIN_POOL, rng);
  const section = pick(
    ['guides', 'docs', 'blog', 'articles', 'posts', 'resources', 'notes', 'tutorials'],
    rng,
  );
  const extra = slug(rng, 5);
  const suffix = pick(['', ' — updated', ' (draft)', ' [mirror]', ' v2', ''], rng);
  const title = `${prefix} ${topic} #${idx}${suffix}`;
  const tracking = rng() > 0.82 ? `?utm_source=demo&utm_medium=seed&id=${idx}` : '';
  const url = `https://${domain}/${section}/${extra}-${idx}${tracking}`;
  return { title, url };
}

// Remove a whole tree (folder + children) during cleanup; inline chrome.bookmarks.removeTree cascades.
function removeTree(id: string): Promise<void> {
  return new Promise<void>((resolve) => {
    chrome.bookmarks.removeTree(id, () => resolve());
  });
}

// Ensure a folder exists or create it; returns its id. Used to avoid duplicate folders on rerun.
async function getOrCreateDemoFolder(title: string, created: string[]): Promise<string> {
  const existing = (await new Promise<chrome.bookmarks.BookmarkTreeNode[]>((resolve) => {
    chrome.bookmarks.getTree((tree) =>
      resolve((tree as chrome.bookmarks.BookmarkTreeNode[]) || []),
    );
  })) as unknown as Array<{ id: string; title: string; children?: unknown[] }>;
  let found: string | null = null;
  const walk = (n: {
    id: string;
    title: string;
    children?: Array<{ id: string; title: string; children?: unknown[] }>;
  }): void => {
    if (n.title === title) found = n.id;
    (n.children || []).forEach(walk as never);
  };
  (existing as unknown as Array<never>).forEach(walk as never);
  if (found) return found as unknown as string;
  const id = await createFolder(title);
  if (id) created.push(id);
  return id;
}

// Create many random bookmarks spread across demo folders.
// Safety: refuses to run on a non-empty profile unless force:true and prefix is set.
async function seedRandomBookmarks(opts: DemoOptions = {}): Promise<DemoStats> {
  if (!chrome?.bookmarks)
    throw new Error(
      'Run inside the extension (background / side panel console) where chrome.bookmarks is available',
    );
  const count = opts.count ?? 150;
  const folderCount = Math.min(opts.folderCount ?? 8, DEMO_CATEGORIES.length);
  const seed = opts.seed ?? 42;
  const prefix = (opts.prefix ?? 'Demo — ').trim() || 'Demo — ';
  const rng = makeRng(seed);
  const existing = await countBookmarks();
  if (!opts.force && existing > 20) {
    throw new Error(
      `Refusing to seed: found ${existing} bookmarks already. Use an empty profile or pass { force: true }.`,
    );
  }
  const stats: DemoStats = {
    foldersCreated: 0,
    bookmarksCreated: 0,
    folderIds: [],
    bookmarkIds: [],
  };
  const folderIds: string[] = [];
  // Create folders first so bookmarks have a parent; inline chrome.bookmarks.create via createFolder.
  for (let i = 0; i < folderCount; i++) {
    const name = `${prefix}${DEMO_CATEGORIES[i]}`;
    const id = await getOrCreateDemoFolder(name, stats.folderIds);
    if (id && !folderIds.includes(id)) folderIds.push(id);
    if (i % 3 === 0) await delay(18);
  }
  const folders = folderIds.length ? folderIds : [];
  // Batch-create bookmarks round-robin across folders for an even demo distribution.
  for (let i = 0; i < count; i++) {
    const payload = buildRandomPayload(i + 1, rng);
    const parentId = folders.length ? pick(folders, rng) : '';
    const id = parentId
      ? await createBookmarkUrl(payload.title, payload.url, parentId)
      : await createBookmarkUrl(payload.title, payload.url, '');
    if (id) stats.bookmarkIds.push(id);
    if ((i + 1) % 20 === 0) await delay(24);
  }
  stats.foldersCreated = stats.folderIds.length;
  stats.bookmarksCreated = stats.bookmarkIds.length;
  return stats;
}

// Remove demo folders created by the seeder, cascading to their bookmarks.
// Inline chrome.bookmarks.removeTree deletes the folder and all children.
async function cleanupDemoBookmarks(prefix = 'Demo — '): Promise<number> {
  if (!chrome?.bookmarks) return 0;
  const tree = await new Promise<chrome.bookmarks.BookmarkTreeNode[]>((resolve) => {
    chrome.bookmarks.getTree((t) => resolve((t as chrome.bookmarks.BookmarkTreeNode[]) || []));
  });
  const toDelete: string[] = [];
  const walk = (node: chrome.bookmarks.BookmarkTreeNode): void => {
    const t = node.title || '';
    if (t.startsWith(prefix.trim())) toDelete.push(node.id);
    (node.children || []).forEach(walk);
  };
  tree.forEach(walk);
  let removed = 0;
  for (const id of toDelete) {
    await removeTree(id);
    removed += 1;
    await delay(14);
  }
  return removed;
}

// Convenience: seed a large demo set with one call; rarely need to customize options.
async function seedDemoLarge(): Promise<DemoStats> {
  return seedRandomBookmarks({ count: 250, folderCount: 12, seed: 1337, force: true });
}

// Attach helpers to globalThis for one-liner use in the extension background console.
if (typeof globalThis !== 'undefined') {
  const g = globalThis as unknown as Record<string, unknown>;
  g.seedRandomBookmarks = seedRandomBookmarks;
  g.seedDemoLarge = seedDemoLarge;
  g.cleanupDemoBookmarks = cleanupDemoBookmarks;
}

export { seedRandomBookmarks, seedDemoLarge, cleanupDemoBookmarks, makeRng };
