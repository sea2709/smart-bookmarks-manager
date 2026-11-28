/* MV3 service worker: capture, dedupe, auto-move, verify plumbing. */
import { captureActiveTab } from './background/capture';
import { onMessage } from './background/messages';
import { ensureDefaults, notifyPanel } from './background/storage';

// Register listeners inside defineBackground so WXT can import this file at build time.
// Forward panel messages to the router above.
export default defineBackground(() => {
  chrome.runtime.onMessage.addListener(onMessage);
  // Seed defaults on install so first open has prompt/model/fallback ready.
  chrome.runtime.onInstalled.addListener(() => {
    ensureDefaults().catch(() => {});
  });
  // chrome.commands implements the user-configured shortcut (default Ctrl/Cmd+Shift+S).
  chrome.commands.onCommand.addListener((command: string) => {
    if (command === 'capture-tab') captureActiveTab().catch(() => {});
  });
  // chrome.sidePanel.open shows the panel from the toolbar button; needs sidePanel permission.
  chrome.action.onClicked.addListener((tab: chrome.tabs.Tab) => {
    if (tab && tab.windowId) chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  });
  // Keep hierarchy browser in sync: any bookmark-tree mutation triggers a panel refresh.
  // chrome.bookmarks events fire for create/move/remove/edit/reorder/import.
  const onTreeChange = (): void => {
    notifyPanel('TREE_CHANGED');
    notifyPanel('PENDING_UPDATED');
  };
  try {
    chrome.bookmarks.onCreated.addListener(onTreeChange);
    chrome.bookmarks.onRemoved.addListener(onTreeChange);
    chrome.bookmarks.onChanged.addListener(onTreeChange);
    chrome.bookmarks.onMoved.addListener(onTreeChange);
    chrome.bookmarks.onChildrenReordered.addListener(onTreeChange);
  } catch {
    /* older Chrome may lack some events */
  }
});
