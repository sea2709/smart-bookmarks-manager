// WXT config for Smart Bookmarks: manifest and build settings for the Chrome extension.
import { defineConfig } from 'wxt';

// See https://wxt.dev/api/reference/wxt/interfaces/inlineconfig.html
export default defineConfig({
  outDir: 'output',
  manifest: {
    name: 'Smart Bookmarks',
    version: '0.1.0',
    description:
      'Prompt-driven bookmark categories with Muse Ember. Shortcut captures the active tab, auto-sorts, then verifies.',
    permissions: ['bookmarks', 'storage', 'sidePanel', 'commands', 'activeTab', 'scripting'],
    host_permissions: ['https://*/*'],
    action: {
      default_title: 'Smart Bookmarks',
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
