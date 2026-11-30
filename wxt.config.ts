// WXT config for Smart Bookmarks Manager: manifest and build settings for the Chrome extension.
// API base URL and model are build-time env vars
// (WXT_API_BASE_URL / VITE_API_BASE_URL and WXT_MUSE_MODEL / VITE_MUSE_MODEL);
// WXT/Vite bakes them into the bundle via import.meta.env at build time.
// Debugging: `npm run dev` (wxt) starts the Vite dev server with HMR, writes the dev
// build to `output/chrome-mv3-dev` (load it unpacked in Chrome), and enables Alt+R reload.
// Debug in Chrome DevTools (chrome://extensions > Inspect views / right-click > Inspect).
import { defineConfig } from 'wxt';

// See https://wxt.dev/api/reference/wxt/interfaces/inlineconfig.html
export default defineConfig({
  outDir: 'output',
  // Show WXT debug logs during dev (overridden by --debug CLI flag).
  debug: true,
  // Dev server with hot reload for editing sidepanel/background/options.
  // Reload the extension without restarting Chrome via Alt+R.
  dev: {
    server: {
      host: 'localhost',
      port: 3000,
      origin: 'http://localhost:3000',
      strictPort: false,
    },
    reloadCommand: 'Alt+R',
  },
  // Don't auto-launch a separate browser in dev; load `output/chrome-mv3-dev`
  // as an unpacked extension in your own Chrome instead.
  webExt: {
    disabled: true,
  },
  // Emit sourcemaps in dev for sidepanel/background stack traces.
  vite: () => ({
    build: {
      sourcemap: true,
    },
  }),
  manifest: {
    name: 'Smart Bookmarks Manager',
    version: '0.1.0',
    description:
      'Prompt-driven bookmark categories with Muse Ember. Shortcut captures the active tab, auto-sorts, then verifies.',
    permissions: [
      'bookmarks',
      'storage',
      'sidePanel',
      'commands',
      'activeTab',
      'scripting',
      'tabs',
    ],
    host_permissions: ['https://*/*'],
    // Icons copied from variant-c into public/ so they ship with the extension.
    // chrome.bookmarks / chrome.storage are not used here; these are static MV3 manifest icons.
    icons: {
      16: 'icon16.png',
      32: 'icon32.png',
      48: 'icon48.png',
      128: 'icon128.png',
    },
    action: {
      default_title: 'Smart Bookmarks Manager',
      // Use the same PNG set for the toolbar action icon.
      default_icon: {
        16: 'icon16.png',
        32: 'icon32.png',
        48: 'icon48.png',
        128: 'icon128.png',
      },
    },
    commands: {
      'capture-tab': {
        description: 'Capture active tab and sort bookmark',
        suggested_key: {
          default: 'Ctrl+Shift+S',
          mac: 'Command+Shift+S',
        },
      },
    },
  },
});
