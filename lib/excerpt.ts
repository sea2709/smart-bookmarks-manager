// On-demand excerpt extraction. The background passes `extractExcerpt`
// as `func` to chrome.scripting.executeScript so it runs in the tab only
// at capture time. Falls back to title/URL-only on restricted pages.
// Exposes extractExcerpt on the global so the background can inject it into tabs.
(function scopedExcerpt(): void {
  // Extract a short, readable text excerpt from the live page for classification.
  // Runs inside the tab via chrome.scripting, so it must be self-contained (no closures).
  function extractExcerpt(maxChars?: number): string {
    const limit = typeof maxChars === 'number' && maxChars > 0 ? maxChars : 3000;
    try {
      const root = document.body || document.documentElement;
      if (!root) return '';
      const clone = root.cloneNode(true) as HTMLElement; // Work on a clone so the live page is never mutated.
      // Strip boilerplate so the excerpt reflects article content, not chrome around it.
      clone
        .querySelectorAll('script,style,noscript,nav,footer,header,aside')
        .forEach((el: Element) => {
          el.remove();
        });
      const text = (clone.innerText || clone.textContent || '').replace(/\s+/g, ' ').trim();
      return text.slice(0, limit);
    } catch {
      return '';
    }
  }

  (globalThis as any).SmartBookmarksExcerpt = { extractExcerpt: extractExcerpt };
})();
