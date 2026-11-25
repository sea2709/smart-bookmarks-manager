// Rule-based fallback when Muse Ember is unreachable or misconfigured.
// Never throws for normal bookmark data; returns a placement suggestion
// the background can act on (folderId or null => Inbox).
// Exposes rule helpers on the global for the background service worker.
(function scopedFallback(): void {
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

  // Score one category by token overlap plus small domain heuristics; higher means better fit.
  function scoreCategory(input: ClassifyInput, category: Category): number {
    const hay = tokens([input.title, input.url, input.excerpt].join(' '));
    const nameTokens = tokens(category.title);
    let score = 0;
    nameTokens.forEach((t: string) => {
      hay.forEach((h: string) => {
        if (h.indexOf(t) === 0 || t.indexOf(h) === 0) score += 2;
      });
    });
    // Light heuristics for common bookmark shapes.
    const blob = [input.title, input.url].join(' ').toLowerCase();
    if (
      /github|stack overflow|stackoverflow|npm|docs|dev|debug/.test(blob) &&
      /dev|code|work|learning/.test(category.title.toLowerCase())
    )
      score += 2;
    if (/news|bbc|reuters|nytimes/.test(blob) && /news|read/.test(category.title.toLowerCase()))
      score += 2;
    if (/youtube|twitch|netflix/.test(blob) && /video|watch/.test(category.title.toLowerCase()))
      score += 2;
    return score;
  }

  // Pick the best-scoring existing category, or signal fallback folder when nothing scores.
  function classifyByRules(input: ClassifyInput): ClassifyResult {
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
      return {
        folderId: b.id,
        newCategoryName: null,
        reason: 'Rule match to ' + b.title + ' (score ' + bestScore + ').',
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

  // Organize fallback is intentionally conservative: offline organize does
  // not guess bulk moves. It signals the UI to show a clear message.
  // Build a no-op organize plan so the UI can explain offline state instead of failing.
  function planOrganizeFallback(_userPrompt: string): OrganizePlan {
    return {
      operations: [],
      note: 'Offline: organize requires Muse Ember. Enter a key and try again.',
      source: 'fallback',
    };
  }

  (globalThis as any).SmartBookmarksFallback = {
    classifyByRules: classifyByRules,
    planOrganizeFallback: planOrganizeFallback,
  };
})();
