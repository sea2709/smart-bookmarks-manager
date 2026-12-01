// In-page verify toast: Shadow DOM overlay shown on the captured page so Keep/Undo stays in context.
// Replaces the side-panel Verify placement card; background injects this on every successful capture.

/* Shadow DOM styles as raw text; passed as an executeScript arg since injected functions are serialized. */
// Vite's ?raw inlines the file contents as a string at build time; see showVerifyToast for why.
import verifyToastCss from '../styles/verify_overlay.css?raw';

/* Serializable payload passed to the injected toast via executeScript args. */
export interface VerifyToastPayload {
  /* Bookmark id to highlight when "View more" opens the side panel. */
  bookmarkId?: string;
  title: string;
  targetParentName: string;
  reason: string;
  source: string;
  /* Sync bucket the bookmark landed in; rendered as a badge in the toast. */
  bucket?: 'account' | 'device';
  /* Full folder path (e.g. Bookmarks bar / Learning); rendered as the hierarchy. */
  targetParentPath?: string;
  /* True when URL was already bookmarked; toast shows "already bookmarked" with existing location. */
  wasDuplicate?: boolean;
  /* Folder name where duplicate already lived; shown in duplicate toast. */
  existingParentName?: string;
  /* Full folder path where duplicate already lived; shown in duplicate toast. */
  existingParentPath?: string;
  /* Epoch ms when the bookmark save succeeded; toast auto-dismisses 15s after this. */
  savedAt?: number;
}

/* Serializable payload for the in-progress toast shown while capture runs. */
export interface CapturingToastPayload {
  title?: string;
  url?: string;
}

/* Remove the toast host if present; runs in the tab via chrome.scripting. */
/* chrome.scripting.executeScript runs this in the tab; must stay self-contained (no closures/imports). */
export function removeVerifyToast(): void {
  try {
    // Clear pending auto-dismiss timers so a removed toast never fires later.
    try {
      const w = window as unknown as {
        __sbmVerifyTimer?: number | null;
        __sbmErrorTimer?: number | null;
        __sbmCapturingTimer?: number | null;
      };
      if (w.__sbmVerifyTimer != null) window.clearTimeout(w.__sbmVerifyTimer);
      if (w.__sbmErrorTimer != null) window.clearTimeout(w.__sbmErrorTimer);
      if (w.__sbmCapturingTimer != null) window.clearTimeout(w.__sbmCapturingTimer);
      w.__sbmVerifyTimer = null;
      w.__sbmErrorTimer = null;
      w.__sbmCapturingTimer = null;
    } catch {
      /* ignore */
    }
    const host = document.getElementById('sbm-verify-host');
    if (host) host.remove();
  } catch {
    /* ignore */
  }
}

/* Render or refresh the verify toast; runs in the tab via chrome.scripting, self-contained. */
// Shows "Already bookmarked" with the existing folder path when wasDuplicate is true; otherwise shows "Saved".
// Duplicate toast intentionally omits Keep/Undo because no bookmark was created or moved.
export function renderVerifyToast(payload: VerifyToastPayload, css: string): void {
  try {
    const HOST_ID = 'sbm-verify-host';
    // Auto-dismiss 15s after the successful save, not 15s after this toast opens.
    const savedAtRaw = payload && typeof payload.savedAt === 'number' ? payload.savedAt : NaN;
    const autoDismissDelayMs =
      typeof savedAtRaw === 'number' && isFinite(savedAtRaw)
        ? Math.max(0, 15000 - (Date.now() - savedAtRaw))
        : 15000;
    // Clear any prior timer so a refreshed toast recomputes from the same save time.
    let autoTimer: number | null = null;
    const clearAutoTimer = (): void => {
      try {
        if (autoTimer != null) window.clearTimeout(autoTimer);
        autoTimer = null;
      } catch {
        /* ignore */
      }
      try {
        const w = window as unknown as { __sbmVerifyTimer?: number | null };
        if (w.__sbmVerifyTimer != null) window.clearTimeout(w.__sbmVerifyTimer);
        w.__sbmVerifyTimer = null;
      } catch {
        /* ignore */
      }
    };
    // Arm the save-anchored auto-dismiss; the action fires as Keep like Esc/✕.
    const armAutoTimer = (onFire: () => void): void => {
      clearAutoTimer();
      try {
        autoTimer = window.setTimeout(onFire, autoDismissDelayMs);
        const w = window as unknown as { __sbmVerifyTimer?: number | null };
        w.__sbmVerifyTimer = autoTimer;
      } catch {
        /* ignore */
      }
    };
    clearAutoTimer();
    let host = document.getElementById(HOST_ID);
    if (!host) {
      host = document.createElement('div');
      host.id = HOST_ID;
      (document.body || document.documentElement).appendChild(host);
    }
    let shadow = host.shadowRoot;
    if (!shadow) shadow = host.attachShadow({ mode: 'open' });
    const title = String(payload.title || 'Bookmark');
    const isDuplicate = payload.wasDuplicate === true;
    const folder = String(payload.targetParentName || 'Folder');
    const reason = String(payload.reason || '');
    const rawSource = String(payload.source || '');
    // Map internal 'muse' value to user-facing label requested for the toast.
    const source = rawSource.toLowerCase() === 'muse' ? 'Muse (AI) response' : rawSource;
    const bucket =
      payload.bucket === 'device' ? 'device' : payload.bucket === 'account' ? 'account' : '';
    // For duplicates, prefer the existing location (where the page already was) over the new target.
    const path = isDuplicate
      ? String(payload.existingParentPath || payload.targetParentPath || folder)
      : String(payload.targetParentPath || folder);
    const headerText = isDuplicate ? 'Already bookmarked' : 'Saved';
    const headerIcon = isDuplicate ? '\u2139\uFE0F' : '\u{1F4CC}';
    const bookmarkId = String(payload.bookmarkId || '');
    const hasBookmark = bookmarkId.length > 0;
    // Shadow styles arrive as an executeScript arg (styles/verify_overlay.css) and ship as a <style> node.
    const CSS = String(css || '');
    // Build nodes directly (no innerHTML) so titles/paths never go through HTML parsing.
    const el = (tag: string, cls: string, text: string): HTMLElement => {
      const node = document.createElement(tag) as HTMLElement;
      if (cls) node.className = cls;
      if (text) node.textContent = text;
      return node;
    };
    // Button helper; typed so disabled/focus handling stays checked without casts later.
    const btn = (cls: string, text: string): HTMLButtonElement => {
      const node = document.createElement('button') as HTMLButtonElement;
      node.className = cls;
      node.textContent = text;
      return node;
    };
    const style = document.createElement('style');
    style.textContent = CSS;
    const card = el('div', 'card', '');
    card.setAttribute('role', 'status');
    card.setAttribute('aria-live', 'polite');
    card.setAttribute('aria-label', 'Verify placement');
    const head = el('div', 'head', '');
    const titleWrap = el('div', 'title', '');
    const headerIconEl = el('span', '', headerIcon);
    headerIconEl.setAttribute('aria-hidden', 'true');
    const savedEl = el('span', '', headerText);
    titleWrap.append(headerIconEl, savedEl);
    const closeBtn = btn('dismiss', '\u2715');
    closeBtn.setAttribute('aria-label', 'Dismiss and keep');
    head.append(titleWrap, closeBtn);
    const folderEl = el(
      'div',
      'folder',
      isDuplicate
        ? '\u201C' + title + '\u201D is already in ' + (payload.existingParentName || path)
        : '\u201C' + title + '\u201D \u2192 ' + folder,
    );
    const meta = el('div', 'meta', '');
    const bucketEl = el('span', 'badge', '');
    bucketEl.hidden = !bucket;
    if (bucket) {
      bucketEl.textContent = bucket;
      if (bucket === 'device') bucketEl.classList.add('bucket-device');
    }
    const pathEl = el('span', 'path', path ? '\u{1F4C2} ' + path : '');
    meta.append(bucketEl, pathEl);
    const reasonWrap = el('div', 'reason', '');
    const badgeEl = el('span', 'badge', '');
    badgeEl.hidden = !source;
    if (source) {
      badgeEl.textContent = source;
      // Preserve requested casing "Muse (AI) response" against .badge uppercase.
      badgeEl.style.textTransform = 'none';
    }
    const reasonEl = el('span', '', reason);
    reasonWrap.append(badgeEl, document.createTextNode(' '), reasonEl);
    card.append(head, folderEl, meta, reasonWrap);
    // Duplicate toast has no Keep/Undo — informational only (+ View more when bound).
    let keepBtn: HTMLButtonElement | null = null;
    let undoBtn: HTMLButtonElement | null = null;
    let viewMoreBtn: HTMLButtonElement | null = null;
    if (isDuplicate) {
      if (hasBookmark) {
        viewMoreBtn = btn('btn btn-secondary', 'View more \u2192');
        const dupRow = el('div', 'row', '');
        dupRow.append(viewMoreBtn);
        card.append(dupRow);
      }
    } else {
      keepBtn = btn('btn btn-primary', 'Keep');
      undoBtn = btn('btn btn-secondary', 'Undo');
      if (hasBookmark) viewMoreBtn = btn('btn btn-secondary', 'View more \u2192');
      const hint = el('span', 'hint', 'Esc keeps');
      const row = el('div', 'row', '');
      row.append(keepBtn, undoBtn);
      if (viewMoreBtn) row.append(viewMoreBtn);
      row.append(hint);
      card.append(row);
    }
    const errorEl = el('div', 'error', '');
    errorEl.setAttribute('role', 'alert');
    card.append(errorEl);
    // Replace prior toast contents; shadow holds only this toast.
    shadow.replaceChildren(style, card);
    // Elements above already carry payload text via textContent; nothing left to fill in.
    // "View more" opens the side panel on this bookmark without Keep/Undo; toast stays for verification.
    const openPanel = (): void => {
      if (!hasBookmark) return;
      try {
        // chrome.runtime.sendMessage asks the MV3 service worker to open the panel and highlight.
        const maybePromise = chrome.runtime.sendMessage({
          type: 'OPEN_PANEL_HIGHLIGHT',
          bookmarkId: bookmarkId,
        }) as Promise<{ ok?: boolean; error?: string }> | undefined;
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(
            (resp) => {
              if (errorEl) errorEl.textContent = '';
              if (resp && resp.ok === false && errorEl) {
                errorEl.textContent = resp.error || 'could not open panel';
              }
            },
            () => {
              if (errorEl) errorEl.textContent = 'could not open panel';
            },
          );
        } else {
          chrome.runtime.sendMessage(
            { type: 'OPEN_PANEL_HIGHLIGHT', bookmarkId: bookmarkId },
            (resp: { ok?: boolean; error?: string } | undefined) => {
              const err = chrome.runtime.lastError;
              if (errorEl) {
                errorEl.textContent =
                  err?.message ||
                  (resp && resp.ok === false ? resp.error || 'could not open panel' : '');
              }
            },
          );
        }
      } catch (e) {
        if (errorEl) errorEl.textContent = (e as Error).message || 'could not open panel';
      }
    };
    // Dismiss-only for duplicates: clears the stored pending ticket via chrome.runtime and tears down the toast.
    // No Keep/Undo UI is shown because nothing was moved; this silently acknowledges the duplicate.
    const dismissDuplicate = (): void => {
      // No-op the pending auto-dismiss so it never fires after a manual dismiss.
      clearAutoTimer();
      try {
        // chrome.runtime.sendMessage talks to the MV3 service worker to clear the pending ticket.
        const p = chrome.runtime.sendMessage({ type: 'KEEP_PENDING' }) as
          Promise<unknown> | undefined;
        if (p && typeof p.then === 'function') p.catch(() => undefined);
      } catch {
        /* ignore */
      }
      try {
        const h = document.getElementById(HOST_ID);
        if (h) h.remove();
      } catch {
        /* ignore */
      }
      try {
        document.removeEventListener('keydown', onEscDup);
      } catch {
        /* ignore */
      }
    };
    const onEscDup = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') dismissDuplicate();
    };
    if (isDuplicate) {
      // No Keep/Undo to wire; close (×) and Esc just tear down the informational toast.
      if (viewMoreBtn) viewMoreBtn.addEventListener('click', openPanel);
      if (closeBtn) closeBtn.addEventListener('click', dismissDuplicate);
      document.addEventListener('keydown', onEscDup);
      try {
        const win3 = window as unknown as {
          __sbmVerifyOnEsc?: typeof onEscDup | null;
        };
        if (win3.__sbmVerifyOnEsc) document.removeEventListener('keydown', win3.__sbmVerifyOnEsc);
        win3.__sbmVerifyOnEsc = onEscDup;
      } catch {
        /* ignore */
      }
      // Focus dismiss for keyboard users without stealing scroll.
      try {
        if (closeBtn) closeBtn.focus({ preventScroll: true });
      } catch {
        /* ignore */
      }
      // Duplicate toast auto-dismisses after 15s (clears the pending ticket like ✕/Esc).
      armAutoTimer(() => dismissDuplicate());
      return;
    }
    // Send Keep/Undo to background and tear down the toast; failures surface inline.
    const act = (type: string): void => {
      if (keepBtn) keepBtn.disabled = true;
      if (undoBtn) undoBtn.disabled = true;
      if (viewMoreBtn) viewMoreBtn.disabled = true;
      if (closeBtn) closeBtn.disabled = true;
      const done = (): void => {
        // No-op the pending auto-dismiss so it never fires after a manual Keep/Undo.
        clearAutoTimer();
        try {
          const h = document.getElementById(HOST_ID);
          if (h) h.remove();
        } catch {
          /* ignore */
        }
        try {
          document.removeEventListener('keydown', onEsc);
        } catch {
          /* ignore */
        }
      };
      const onEsc = (e: KeyboardEvent): void => {
        if (e.key === 'Escape') act('KEEP_PENDING');
      };
      const fail = (msg: string): void => {
        if (errorEl) errorEl.textContent = msg;
        if (keepBtn) keepBtn.disabled = false;
        if (undoBtn) undoBtn.disabled = false;
        if (viewMoreBtn) viewMoreBtn.disabled = false;
        if (closeBtn) closeBtn.disabled = false;
      };
      try {
        // chrome.runtime.sendMessage talks to the MV3 service worker for Keep/Undo.
        const maybePromise = chrome.runtime.sendMessage({ type: type }) as
          Promise<{ ok?: boolean; error?: string }> | undefined;
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(
            (resp) => {
              if (resp && resp.ok === false) fail(resp.error || 'action failed');
              else done();
            },
            () => fail('action failed'),
          );
        } else {
          // Callback fallback for environments where sendMessage lacks a promise.
          chrome.runtime.sendMessage({ type: type }, (resp: { ok?: boolean; error?: string }) => {
            const err = chrome.runtime.lastError;
            if (err) return fail(err.message || 'action failed');
            if (resp && resp.ok === false) return fail(resp.error || 'action failed');
            done();
          });
        }
      } catch (e) {
        fail((e as Error).message || 'action failed');
      }
    };
    if (keepBtn) keepBtn.addEventListener('click', () => act('KEEP_PENDING'));
    if (undoBtn) undoBtn.addEventListener('click', () => act('UNDO_PENDING'));
    if (viewMoreBtn) viewMoreBtn.addEventListener('click', openPanel);
    if (closeBtn) closeBtn.addEventListener('click', () => act('KEEP_PENDING'));
    // Esc keeps; the toast auto-dismisses as Keep 15s after the save if the user never acts.
    const onEscGlobal = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        act('KEEP_PENDING');
      }
    };
    document.addEventListener('keydown', onEscGlobal);
    try {
      const win3 = window as unknown as {
        __sbmVerifyOnEsc?: typeof onEscGlobal | null;
      };
      if (win3.__sbmVerifyOnEsc) document.removeEventListener('keydown', win3.__sbmVerifyOnEsc);
      win3.__sbmVerifyOnEsc = onEscGlobal;
    } catch {
      /* ignore */
    }
    // Focus Keep for keyboard users without stealing scroll.
    try {
      if (keepBtn) keepBtn.focus({ preventScroll: true });
    } catch {
      /* ignore */
    }
    // Auto-dismiss as Keep 15s after the save; skip if a Keep/Undo click is already in flight.
    armAutoTimer(() => {
      if (keepBtn && keepBtn.disabled) return;
      act('KEEP_PENDING');
    });
  } catch {
    /* toast failure must never break capture */
  }
}

/* Render the in-progress toast while capture runs; runs in the tab via chrome.scripting, self-contained. */
// Shows a spinner and the page title so the shortcut gives immediate feedback before classify finishes.
// Shares the toast host so the verify/error toast replaces it in place.
export function renderCapturingToast(payload: CapturingToastPayload, css: string): void {
  try {
    const HOST_ID = 'sbm-verify-host';
    let host = document.getElementById(HOST_ID);
    if (!host) {
      host = document.createElement('div');
      host.id = HOST_ID;
      (document.body || document.documentElement).appendChild(host);
    }
    let shadow = host.shadowRoot;
    if (!shadow) shadow = host.attachShadow({ mode: 'open' });
    // Shadow styles arrive as an executeScript arg (styles/verify_overlay.css) and ship as a <style> node.
    const CSS = String(css || '');
    // Node helper; keeps payload text via textContent so it is never parsed as HTML.
    const el = (tag: string, cls: string, text: string): HTMLElement => {
      const node = document.createElement(tag) as HTMLElement;
      if (cls) node.className = cls;
      if (text) node.textContent = text;
      return node;
    };
    const style = document.createElement('style');
    style.textContent = CSS;
    const card = el('div', 'card card-capturing', '');
    card.setAttribute('role', 'status');
    card.setAttribute('aria-live', 'polite');
    card.setAttribute('aria-label', 'Capturing bookmark');
    const head = el('div', 'head', '');
    const titleWrap = el('div', 'title', '');
    const spinner = el('span', 'spinner', '');
    spinner.setAttribute('aria-hidden', 'true');
    const label = el('span', '', 'Capturing bookmark\u2026');
    titleWrap.append(spinner, label);
    head.append(titleWrap);
    card.append(head);
    const title = String((payload && payload.title) || '').trim();
    const url = String((payload && payload.url) || '').trim();
    if (title) card.append(el('div', 'folder', '\u201C' + title + '\u201D'));
    if (url) card.append(el('div', 'capturing-url', url));
    // Replace prior toast contents; shadow holds only this toast.
    shadow.replaceChildren(style, card);
    // Failsafe: never leave a stale spinner if the verify/error toast never arrives (e.g. worker died).
    // Only removes the host while it still shows the capturing variant.
    try {
      const w = window as unknown as { __sbmCapturingTimer?: number | null };
      if (w.__sbmCapturingTimer != null) window.clearTimeout(w.__sbmCapturingTimer);
      w.__sbmCapturingTimer = window.setTimeout(() => {
        try {
          const h = document.getElementById(HOST_ID);
          if (h && h.shadowRoot && h.shadowRoot.querySelector('.card-capturing')) h.remove();
        } catch {
          /* ignore */
        }
      }, 30000);
    } catch {
      /* ignore */
    }
  } catch {
    /* toast failure must never break capture */
  }
}

/* Inject the capturing toast into the tab; no-op on restricted pages. */
// Fire-and-forget from the capture flow; the verify/error toast replaces it when done.
export function showCapturingToast(tabId: number, payload: CapturingToastPayload): Promise<void> {
  if (typeof tabId !== 'number' || tabId < 0) return Promise.resolve();
  // chrome.scripting runs the capturing toast in the tab; fails quietly on restricted pages.
  // The function is serialized, so the CSS string must travel as an arg, not a closure.
  return chrome.scripting
    .executeScript({
      target: { tabId: tabId },
      func: renderCapturingToast,
      args: [payload, verifyToastCss],
    })
    .then(() => undefined)
    .catch(() => undefined);
}

/* Inject the verify toast into the captured tab; no-op on restricted pages. */
// Passes duplicate location through when the URL was already bookmarked so the toast can show it.
export function showVerifyToast(tabId: number, pending: PendingVerification): Promise<void> {
  if (typeof tabId !== 'number' || tabId < 0) return Promise.resolve();
  const payload: VerifyToastPayload = {
    bookmarkId: pending.bookmarkId,
    title: pending.title,
    targetParentName: pending.targetParentName,
    reason: pending.reason,
    source: pending.source,
    bucket: pending.bucket,
    targetParentPath: pending.targetParentPath,
    wasDuplicate: pending.wasDuplicate,
    existingParentName: pending.existingParentName,
    existingParentPath: pending.existingParentPath,
    // Only a new save anchors the 15s countdown; duplicates have no save so they stay toast-open based.
    savedAt: pending.wasDuplicate ? undefined : pending.timestamp,
  };
  // chrome.scripting runs the toast function in the tab; fails quietly on restricted pages.
  // The function is serialized, so the CSS string must travel as an arg, not a closure.
  return chrome.scripting
    .executeScript({
      target: { tabId: tabId },
      func: renderVerifyToast,
      args: [payload, verifyToastCss],
    })
    .then(() => undefined)
    .catch(() => undefined);
}

/* Render a capture-failure toast; runs in the tab via chrome.scripting, self-contained. */
/* chrome.scripting.executeScript runs this in the tab; must stay self-contained (no closures/imports). */
export function renderCaptureErrorToast(message: string, css: string): void {
  try {
    const HOST_ID = 'sbm-verify-host';
    let host = document.getElementById(HOST_ID);
    if (!host) {
      host = document.createElement('div');
      host.id = HOST_ID;
      (document.body || document.documentElement).appendChild(host);
    }
    let shadow = host.shadowRoot;
    if (!shadow) shadow = host.attachShadow({ mode: 'open' });
    // Shadow styles arrive as an executeScript arg (styles/verify_overlay.css) and ship as a <style> node.
    const CSS = String(css || '');
    // Node helper; same no-innerHTML rule so failure text never goes through HTML parsing.
    const el = (tag: string, cls: string, text: string): HTMLElement => {
      const node = document.createElement(tag) as HTMLElement;
      if (cls) node.className = cls;
      if (text) node.textContent = text;
      return node;
    };
    const style = document.createElement('style');
    style.textContent = CSS;
    const card = el('div', 'card card-error', '');
    card.setAttribute('role', 'alert');
    const titleEl = el('div', 'title', '\u26A0 Capture failed');
    const msgEl = el('div', 'msg', String(message || 'capture failed'));
    const closeBtn = document.createElement('button') as HTMLButtonElement;
    closeBtn.className = 'dismiss';
    closeBtn.textContent = 'Dismiss';
    card.append(titleEl, msgEl, closeBtn);
    // Replace prior toast contents; shadow holds only this toast.
    shadow.replaceChildren(style, card);
    // Reset the 15s auto-dismiss window when the error toast refreshes.
    const clearErrorTimer = (): void => {
      try {
        const w = window as unknown as { __sbmErrorTimer?: number | null };
        if (w.__sbmErrorTimer != null) window.clearTimeout(w.__sbmErrorTimer);
        w.__sbmErrorTimer = null;
      } catch {
        /* ignore */
      }
    };
    clearErrorTimer();
    const dismiss = (): void => {
      clearErrorTimer();
      try {
        const h = document.getElementById(HOST_ID);
        if (h) h.remove();
      } catch {
        /* ignore */
      }
    };
    if (closeBtn) closeBtn.addEventListener('click', dismiss);
    // Error toast auto-dismisses after 15s.
    try {
      const w = window as unknown as { __sbmErrorTimer?: number | null };
      w.__sbmErrorTimer = window.setTimeout(() => dismiss(), 15000);
    } catch {
      /* ignore */
    }
  } catch {
    /* toast failure must never break capture */
  }
}

/* Inject the capture-failure toast into a tab; no-op on restricted pages. */
// Shows why the shortcut did nothing instead of swallowing the error.
export function showCaptureErrorToast(tabId: number, message: string): Promise<void> {
  if (typeof tabId !== 'number' || tabId < 0) return Promise.resolve();
  // chrome.scripting runs the error toast in the tab; fails quietly on restricted pages.
  // The function is serialized, so the CSS string must travel as an arg, not a closure.
  return chrome.scripting
    .executeScript({
      target: { tabId: tabId },
      func: renderCaptureErrorToast,
      args: [message, verifyToastCss],
    })
    .then(() => undefined)
    .catch(() => undefined);
}

/* Remove the verify toast from a tab; used after undo/keep from the panel, if ever needed. */
export function hideVerifyToast(tabId: number): Promise<void> {
  if (typeof tabId !== 'number' || tabId < 0) return Promise.resolve();
  // chrome.scripting removes the host; fails quietly when the page is gone.
  return chrome.scripting
    .executeScript({ target: { tabId: tabId }, func: removeVerifyToast })
    .then(() => undefined)
    .catch(() => undefined);
}
