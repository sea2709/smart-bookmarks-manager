/* Side-panel controller: prompt organize with preview, verify; Settings lives on Options. */
// var needed for classic script scope shared across panel files
/* eslint-disable no-var */
var K = SmartBookmarksDefaults.STORAGE_KEYS;
/* eslint-enable no-var */

// Shorthand for getElementById; keeps UI wiring terse.
function $(id: string): HTMLElement {
  return document.getElementById(id) as HTMLElement;
}
// Send a message to the background worker and unwrap its reply as a Promise.
function send(msg: PanelRequest): Promise<PanelResponse> {
  return new Promise<PanelResponse>((resolve, reject) => {
    try {
      chrome.runtime.sendMessage(msg, (resp: PanelResponse) => {
        if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
        resolve(resp || { ok: false, error: 'No response.' });
      });
    } catch (e) {
      reject(e);
    }
  });
}

// Last previewed organize plan awaiting Apply; cleared after apply or empty preview.
let lastPlan: OrganizePlan | null = null;
// Last pending-verify ticket shown; kept for UI consistency.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
let cachedPending: PendingVerification | null = null;

// Open the Options page; keeps settings out of the narrow side panel.
function openOptionsPage(): void {
  // chrome.runtime.openOptionsPage opens options.html declared in the manifest.
  chrome.runtime.openOptionsPage().catch(() => {});
}

// Render category list and the Move-elsewhere dropdown from the latest categories.
function renderCategories(cats: Category[]): void {
  const ul = $('categories') as HTMLUListElement;
  ul.innerHTML = '';
  (cats || []).forEach((c: Category) => {
    const li = document.createElement('li');
    li.textContent = c.title;
    ul.appendChild(li);
  });
  const sel = $('moveSelect') as HTMLSelectElement;
  sel.innerHTML = '';
  (cats || []).forEach((c: Category) => {
    const o = document.createElement('option');
    o.value = c.id;
    o.textContent = c.title;
    sel.appendChild(o);
  });
}

// Re-fetch categories from the background after capture/organize/verify changes.
function refreshCategories(): void {
  send({ type: 'GET_CATEGORIES' }).then((r: PanelResponse) => {
    if (r && r.ok) renderCategories(r.categories || []);
  });
}

// Show or hide the Verify card for the latest auto-moved bookmark.
function renderPending(p: PendingVerification | null): void {
  cachedPending = p || null;
  const card = $('verifyCard');
  if (!p) {
    card.hidden = true;
    return;
  }
  card.hidden = false;
  $('verifyText').textContent = 'Moved "' + p.title + '" to ' + p.targetParentName + '.';
  $('verifyReason').textContent = (p.source ? '[' + p.source + '] ' : '') + (p.reason || '');
}

// Check for a pending verification from storage; called on open and after updates.
function refreshPending(): void {
  send({ type: 'GET_PENDING' }).then((r: PanelResponse) => {
    renderPending(r && r.ok ? r.pending || null : null);
  });
}

// Show the organize preview diff and enable Apply only when there are operations.
function showPreview(plan: OrganizePlan | null): void {
  lastPlan = plan && plan.operations ? plan : null;
  const pre = $('organizePreview');
  if (!lastPlan) {
    pre.hidden = true;
    ($('applyBtn') as HTMLButtonElement).disabled = true;
    return;
  }
  pre.hidden = false;
  pre.textContent =
    JSON.stringify(plan, null, 2) + (plan && plan.note ? '\n\nNote: ' + plan.note : '');
  ($('applyBtn') as HTMLButtonElement).disabled =
    plan && plan.operations ? plan.operations.length === 0 : true;
}

// Wire all buttons to background calls; also refresh on tab-switch style updates.
function bind(): void {
  ($('openSettingsBtn') as HTMLButtonElement).addEventListener('click', openOptionsPage);
  ($('refreshCats') as HTMLButtonElement).addEventListener('click', () => {
    refreshCategories();
  });
  ($('previewBtn') as HTMLButtonElement).addEventListener('click', () => {
    $('organizeError').textContent = '';
    const prompt = ($('organizePrompt') as HTMLTextAreaElement).value.trim();
    if (!prompt) {
      $('organizeError').textContent = 'Type a prompt first.';
      return;
    }
    send({ type: 'ORGANIZE_PREVIEW', userPrompt: prompt }).then((r: PanelResponse) => {
      if (!r.ok) {
        $('organizeError').textContent = r.error || 'preview failed';
        return;
      }
      showPreview(r.plan || null);
    });
  });
  ($('applyBtn') as HTMLButtonElement).addEventListener('click', () => {
    if (!lastPlan) return;
    $('organizeError').textContent = '';
    send({ type: 'APPLY_ORGANIZE', plan: lastPlan }).then((r: PanelResponse) => {
      if (!r.ok) {
        $('organizeError').textContent = r.error || 'apply failed';
        return;
      }
      $('organizeError').textContent =
        'Applied ' + (r.result ? r.result.applied : 0) + ' operation(s).';
      showPreview(null);
      refreshCategories();
      refreshPending();
    });
  });
  ($('keepBtn') as HTMLButtonElement).addEventListener('click', () => {
    $('verifyError').textContent = '';
    send({ type: 'KEEP_PENDING' }).then((r: PanelResponse) => {
      if (r.ok) renderPending(null);
      else $('verifyError').textContent = r.error || '';
    });
  });
  ($('undoBtn') as HTMLButtonElement).addEventListener('click', () => {
    $('verifyError').textContent = '';
    send({ type: 'UNDO_PENDING' }).then((r: PanelResponse) => {
      if (r.ok) renderPending(null);
      else $('verifyError').textContent = r.error || '';
    });
  });
  ($('moveBtn') as HTMLButtonElement).addEventListener('click', () => {
    $('verifyError').textContent = '';
    const to = ($('moveSelect') as HTMLSelectElement).value;
    if (!to) {
      $('verifyError').textContent = 'Pick a folder.';
      return;
    }
    send({ type: 'MOVE_PENDING', toFolderId: to }).then((r: PanelResponse) => {
      if (r.ok) {
        renderPending(null);
        refreshCategories();
      } else $('verifyError').textContent = r.error || '';
    });
  });
  ($('captureBtn') as HTMLButtonElement).addEventListener('click', () => {
    $('captureError').textContent = '';
    send({ type: 'CAPTURE' }).then((r: PanelResponse) => {
      if (r.ok) {
        renderPending(r.pending || null);
        refreshCategories();
      } else $('captureError').textContent = r.error || 'capture failed';
    });
  });
  // chrome.runtime.onMessage hears background notifyPanel pings (e.g. shortcut capture).
  chrome.runtime.onMessage.addListener((msg: BackgroundNotification) => {
    if (msg && msg.type === 'PENDING_UPDATED') {
      refreshPending();
      refreshCategories();
    }
  });
  // chrome.storage.onChanged catches out-of-band pending clears (e.g. another panel).
  chrome.storage.onChanged.addListener(
    (changes: { [key: string]: chrome.storage.StorageChange }, area: string) => {
      if (area === 'local' && changes[K.pending]) refreshPending();
    },
  );
}

// Initial load: fill categories/verify, then enable the buttons.
refreshCategories();
refreshPending();
bind();
