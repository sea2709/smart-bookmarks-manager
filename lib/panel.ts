// Shared panel helpers for extension UI pages (side panel, options).
// Single source for DOM lookup and background messaging so entries stay in sync.

// Shorthand for getElementById; keeps UI wiring terse.
export function $(id: string): HTMLElement {
  return document.getElementById(id) as HTMLElement;
}

// Send a message to the background worker and unwrap its reply as a Promise.
export function send(msg: PanelRequest): Promise<PanelResponse> {
  return new Promise<PanelResponse>((resolve, reject) => {
    try {
      // chrome.runtime.sendMessage talks to the MV3 service worker for storage/settings.
      chrome.runtime.sendMessage(msg, (resp: PanelResponse) => {
        if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
        resolve(resp || { ok: false, error: 'No response.' });
      });
    } catch (e) {
      reject(e);
    }
  });
}
