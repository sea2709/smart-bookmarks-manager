// In-page verify toast: Shadow DOM overlay shown on the captured page so Keep/Undo stays in context.
// Replaces the side-panel Verify placement card; background injects this on every successful capture.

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
}

/* Remove the toast host if present; runs in the tab via chrome.scripting. */
/* chrome.scripting.executeScript runs this in the tab; must stay self-contained (no closures/imports). */
export function removeVerifyToast(): void {
  try {
    const host = document.getElementById('sbm-verify-host');
    if (host) host.remove();
  } catch {
    /* ignore */
  }
}

/* Render or refresh the verify toast; runs in the tab via chrome.scripting, self-contained. */
// Shows "Already bookmarked" with the existing folder path when wasDuplicate is true; otherwise shows "Saved".
// Duplicate toast intentionally omits Keep/Undo because no bookmark was created or moved.
export function renderVerifyToast(payload: VerifyToastPayload): void {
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
    const title = String(payload.title || 'Bookmark');
    const isDuplicate = payload.wasDuplicate === true;
    const folder = String(payload.targetParentName || 'Folder');
    const reason = String(payload.reason || '');
    const source = String(payload.source || '');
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
    const viewMoreHtml = hasBookmark
      ? '<button class="btn btn-secondary" data-testid="view-more">View more \u2192</button>'
      : '';
    // Duplicate toast has no Keep/Undo — informational only, listing the existing location (+ View more).
    const rowHtml = isDuplicate
      ? viewMoreHtml
        ? '<div class="row">' + viewMoreHtml + '</div>'
        : ''
      : '<div class="row"><button class="btn btn-primary" data-testid="keep">Keep</button>' +
        '<button class="btn btn-secondary" data-testid="undo">Undo</button>' +
        viewMoreHtml +
        '<span class="hint">Esc keeps</span></div>';
    shadow.innerHTML =
      '<style>' +
      ':host{all:initial;display:block;position:fixed;bottom:16px;right:16px;z-index:2147483647;}' +
      '.card{all:initial;box-sizing:border-box;display:flex;flex-direction:column;gap:8px;max-width:360px;min-width:280px;' +
      'background:#fff;border:1px solid #e3e6eb;border-radius:12px;box-shadow:0 8px 32px rgba(0,0,0,.18);' +
      'padding:12px;color:#1a1d21;font:13px/1.5 system-ui,sans-serif;}' +
      '.head{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;}' +
      '.title{font-weight:700;font-size:13px;display:flex;gap:6px;align-items:flex-start;}' +
      '.dismiss{all:revert;background:transparent;border:1px solid #dadce0;border-radius:6px;padding:2px 7px;' +
      'font:12px system-ui,sans-serif;color:#5f6368;cursor:pointer;flex:0 0 auto;}' +
      '.dismiss:hover{background:#f1f3f4;}' +
      '.folder{color:#3c4043;}' +
      '.meta{display:flex;gap:6px;align-items:center;flex-wrap:wrap;}' +
      '.path{color:#5f6368;font-size:11.5px;word-break:break-word;}' +
      '.bucket-device{background:#f1f3f4;color:#5f6368;}' +
      '.reason{color:#5f6368;font-size:12px;word-break:break-word;}' +
      '.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;}' +
      '.badge{font-size:10.5px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;' +
      'background:#e8f0fe;color:#1a73e8;border-radius:999px;padding:1px 7px;}' +
      '.btn{all:revert;font:600 12.5px system-ui,sans-serif;border-radius:8px;padding:6px 12px;cursor:pointer;}' +
      '.btn-primary{background:#1a73e8;color:#fff;border:1px solid #1a73e8;}' +
      '.btn-primary:hover{background:#1765cc;}' +
      '.btn-secondary{background:#fff;color:#1a1d21;border:1px solid #dadce0;}' +
      '.btn-secondary:hover{background:#f8f9fb;}' +
      '.btn:disabled{opacity:.6;cursor:default;}' +
      '.hint{color:#80868b;font-size:11px;}' +
      '.error{color:#b3261e;font-size:11.5px;min-height:14px;}' +
      '</style>' +
      '<div class="card" role="status" aria-live="polite" aria-label="Verify placement">' +
      '<div class="head">' +
      '<div class="title"><span aria-hidden="true" data-testid="header-icon"></span><span data-testid="saved"></span></div>' +
      '<button class="dismiss" data-testid="close" aria-label="Dismiss and keep">✕</button>' +
      '</div>' +
      '<div class="folder" data-testid="folder"></div>' +
      '<div class="meta"><span class="badge" data-testid="bucket-badge" hidden></span><span class="path" data-testid="path"></span></div>' +
      '<div class="reason"><span class="badge" data-testid="badge" hidden></span> <span data-testid="reason"></span></div>' +
      rowHtml +
      '<div class="error" data-testid="error" role="alert"></div>' +
      '</div>';
    // Fill header icon + text for Saved vs Already bookmarked.
    const headerIconEl = shadow.querySelector('[data-testid="header-icon"]') as HTMLElement | null;
    if (headerIconEl) headerIconEl.textContent = headerIcon;
    const savedEl = shadow.querySelector('[data-testid="saved"]') as HTMLElement | null;
    if (savedEl) savedEl.textContent = headerText;
    const folderEl = shadow.querySelector('[data-testid="folder"]') as HTMLElement | null;
    if (folderEl)
      folderEl.textContent = isDuplicate
        ? '\u201C' + title + '\u201D is already in ' + (payload.existingParentName || path)
        : '\u201C' + title + '\u201D \u2192 ' + folder;
    const bucketEl = shadow.querySelector('[data-testid="bucket-badge"]') as HTMLElement | null;
    if (bucketEl) {
      if (bucket) {
        bucketEl.textContent = bucket;
        bucketEl.hidden = false;
        if (bucket === 'device') bucketEl.classList.add('bucket-device');
      } else {
        bucketEl.hidden = true;
      }
    }
    const pathEl = shadow.querySelector('[data-testid="path"]') as HTMLElement | null;
    if (pathEl) pathEl.textContent = path ? '\u{1F4C2} ' + path : '';
    const reasonEl = shadow.querySelector('[data-testid="reason"]') as HTMLElement | null;
    if (reasonEl) reasonEl.textContent = reason;
    const badgeEl = shadow.querySelector('[data-testid="badge"]') as HTMLElement | null;
    if (badgeEl) {
      if (source) {
        badgeEl.textContent = source;
        badgeEl.hidden = false;
      } else {
        badgeEl.hidden = true;
      }
    }
    const keepBtn = shadow.querySelector('[data-testid="keep"]') as HTMLButtonElement | null;
    const undoBtn = shadow.querySelector('[data-testid="undo"]') as HTMLButtonElement | null;
    const viewMoreBtn = shadow.querySelector(
      '[data-testid="view-more"]',
    ) as HTMLButtonElement | null;
    const closeBtn = shadow.querySelector('[data-testid="close"]') as HTMLButtonElement | null;
    const errorEl = shadow.querySelector('[data-testid="error"]') as HTMLElement | null;
    if (errorEl) errorEl.textContent = '';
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
      return;
    }
    // Send Keep/Undo to background and tear down the toast; failures surface inline.
    const act = (type: string): void => {
      if (keepBtn) keepBtn.disabled = true;
      if (undoBtn) undoBtn.disabled = true;
      if (viewMoreBtn) viewMoreBtn.disabled = true;
      if (closeBtn) closeBtn.disabled = true;
      const done = (): void => {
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
    // Esc keeps; the toast stays until the user acts or navigates away.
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
  } catch {
    /* toast failure must never break capture */
  }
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
  };
  // chrome.scripting runs the toast function in the tab; fails quietly on restricted pages.
  return chrome.scripting
    .executeScript({ target: { tabId: tabId }, func: renderVerifyToast, args: [payload] })
    .then(() => undefined)
    .catch(() => undefined);
}

/* Render a capture-failure toast; runs in the tab via chrome.scripting, self-contained. */
/* chrome.scripting.executeScript runs this in the tab; must stay self-contained (no closures/imports). */
export function renderCaptureErrorToast(message: string): void {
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
    shadow.innerHTML =
      '<style>' +
      ':host{all:initial;display:block;position:fixed;bottom:16px;right:16px;z-index:2147483647;}' +
      '.card{all:initial;box-sizing:border-box;display:flex;flex-direction:column;gap:6px;max-width:360px;min-width:280px;' +
      'background:#fff;border:1px solid #b3261e;border-radius:12px;box-shadow:0 8px 32px rgba(0,0,0,.18);' +
      'padding:12px;color:#1a1d21;font:13px/1.5 system-ui,sans-serif;}' +
      '.title{font-weight:700;font-size:13px;}' +
      '.msg{color:#b3261e;font-size:12px;word-break:break-word;}' +
      '.dismiss{all:revert;align-self:flex-start;background:transparent;border:1px solid #dadce0;border-radius:6px;padding:2px 7px;' +
      'font:12px system-ui,sans-serif;color:#5f6368;cursor:pointer;}' +
      '</style>' +
      '<div class="card" role="alert">' +
      '<div class="title">⚠ Capture failed</div>' +
      '<div class="msg" data-testid="capture-error"></div>' +
      '<button class="dismiss" data-testid="close">Dismiss</button>' +
      '</div>';
    const msgEl = shadow.querySelector('[data-testid="capture-error"]') as HTMLElement | null;
    if (msgEl) msgEl.textContent = String(message || 'capture failed');
    const closeBtn = shadow.querySelector('[data-testid="close"]') as HTMLButtonElement | null;
    const dismiss = (): void => {
      try {
        const h = document.getElementById(HOST_ID);
        if (h) h.remove();
      } catch {
        /* ignore */
      }
    };
    if (closeBtn) closeBtn.addEventListener('click', dismiss);
  } catch {
    /* toast failure must never break capture */
  }
}

/* Inject the capture-failure toast into a tab; no-op on restricted pages. */
// Shows why the shortcut did nothing instead of swallowing the error.
export function showCaptureErrorToast(tabId: number, message: string): Promise<void> {
  if (typeof tabId !== 'number' || tabId < 0) return Promise.resolve();
  // chrome.scripting runs the error toast in the tab; fails quietly on restricted pages.
  return chrome.scripting
    .executeScript({ target: { tabId: tabId }, func: renderCaptureErrorToast, args: [message] })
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
