// Paste into the extension background console on an EMPTY profile to create random demo bookmarks.
// Uses chrome.bookmarks directly (chrome.bookmarks) - no build needed. Folders are prefixed "Demo — ".
async function seedDemo(opts = {}) {
  const count = opts.count ?? 150;
  const folderCount = opts.folderCount ?? 8;
  const force = !!opts.force;
  const prefix = (opts.prefix ?? 'Demo — ').trim() || 'Demo — ';
  const seed = opts.seed ?? 42;
  // Seeded RNG for reproducible demo; inline chrome.bookmarks.create is throttled after.
  let s = seed >>> 0 || 0x9e3779b9;
  const rng = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  // Pick one element uniformly for titles and domains.
  const pick = (arr) => arr[Math.floor(rng() * arr.length)];
  // Short slug to keep URLs unique.
  const slug = (len = 5) => {
    const c = 'abcdefghijklmnopqrstuvwxyz0123456789';
    let o = '';
    for (let i = 0; i < len; i++) o += c[Math.floor(rng() * c.length)];
    return o;
  };
  // Wrap chrome.bookmarks.create for a folder (inline chrome.bookmarks call).
  const makeFolder = (title) =>
    new Promise((res, rej) =>
      chrome.bookmarks.create({ title }, (n) =>
        chrome.runtime.lastError ? rej(new Error(chrome.runtime.lastError.message)) : res(n.id),
      ),
    );
  // Wrap chrome.bookmarks.create for a bookmark (inline chrome.bookmarks call).
  const makeBm = (title, url, parentId) =>
    new Promise((res, rej) =>
      chrome.bookmarks.create({ title, url, parentId }, (n) =>
        chrome.runtime.lastError ? rej(new Error(chrome.runtime.lastError.message)) : res(n.id),
      ),
    );
  // Count existing bookmarks via chrome.bookmarks.getTree for the safety gate.
  const countExisting = () =>
    new Promise((res) =>
      chrome.bookmarks.getTree((tree) => {
        let n = 0;
        const walk = (x) => {
          if (x.url) n += 1;
          (x.children || []).forEach(walk);
        };
        tree.forEach(walk);
        res(n);
      }),
    );
  const existing = await countExisting();
  if (!force && existing > 20)
    throw new Error(`Found ${existing} bookmarks - use empty profile or pass {force:true}`);
  const cats = [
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
  ];
  const prefixes = [
    'Guide',
    'Tutorial',
    'Cheatsheet',
    'Intro to',
    'Deep dive into',
    'Review',
    'Demo',
    'Notes on',
  ];
  const topics = [
    'Chrome MV3',
    'WXT',
    'TypeScript',
    'Rust',
    'React',
    'Vite',
    'Service Workers',
    'Bookmark UI',
    'Side Panel',
    'LLM Agents',
  ];
  const domains = [
    'github.com',
    'example.com',
    'wxt.dev',
    'vite.dev',
    'typescriptlang.org',
    'developer.mozilla.org',
    'blog.example.com',
  ];
  const folderIds = [];
  // Create folders sequentially (inline chrome.bookmarks.create via makeFolder).
  for (let i = 0; i < Math.min(folderCount, cats.length); i++) {
    folderIds.push(await makeFolder(`${prefix}${cats[i]}`));
    await new Promise((r) => setTimeout(r, 12));
  }
  const stats = { folders: 0, bookmarks: 0 };
  for (let i = 0; i < count; i++) {
    const title = `${pick(prefixes)} ${pick(topics)} #${i + 1}`;
    const url = `https://${pick(domains)}/${pick(['guides', 'docs', 'blog', 'posts'])}/${slug()}-${i + 1}`;
    const parentId = folderIds[Math.floor(rng() * folderIds.length)];
    await makeBm(title, url, parentId);
    if ((i + 1) % 25 === 0) await new Promise((r) => setTimeout(r, 18));
  }
  stats.folders = folderIds.length;
  stats.bookmarks = count;
  return stats;
}
// Remove every "Demo — " folder and its subtree via chrome.bookmarks.removeTree.
async function cleanupDemo() {
  const tree = await new Promise((res) => chrome.bookmarks.getTree(res));
  const del = [];
  const walk = (n) => {
    if ((n.title || '').startsWith('Demo')) del.push(n.id);
    (n.children || []).forEach(walk);
  };
  tree.forEach(walk);
  for (const id of del) {
    await new Promise((r) => chrome.bookmarks.removeTree(id, r));
    await new Promise((r) => setTimeout(r, 10));
  }
  return del.length;
}
globalThis.seedDemo = seedDemo;
globalThis.cleanupDemo = cleanupDemo;
