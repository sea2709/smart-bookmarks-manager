// ESLint flat config for Smart Bookmarks Manager (Chrome MV3, TypeScript).
// Covers side-panel DOM, background service worker, and bundled lib modules.
// Formatting handled by Prettier via eslint-config-prettier.
import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';
import prettier from 'eslint-config-prettier';

export default tseslint.config(
  {
    ignores: ['output/**', '.wxt/**', 'node_modules/**', '*.tsbuildinfo', 'eslint.config.mjs'],
  },

  // Base JS rules for config files / any JS entry points.
  {
    files: ['**/*.js', '**/*.mjs', '**/*.cjs'],
    ...eslint.configs.recommended,
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        ...globals.node,
        chrome: 'readonly',
      },
    },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },

  // TypeScript sources: entrypoints (DOM + service worker) + lib.
  {
    files: ['**/*.ts', '**/*.tsx'],
    extends: [eslint.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        ...globals.browser,
        ...globals.webworker,
        ...globals.es2020,
        chrome: 'readonly',
        defineBackground: 'readonly',
      },
      parserOptions: {
        ecmaVersion: 2022,
        sourceType: 'module',
        // No type-checked rules: keep lint fast without requiring a TS project.
      },
    },
    rules: {
      // No base rule; TS handles it via @typescript-eslint/no-unused-vars.
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-require-imports': 'off',
      '@typescript-eslint/no-empty-object-type': 'warn',
      // Chrome extension: alert-less DOM but allow console for dev
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      'prefer-const': 'warn',
      // Allow shadowing chrome globals without noise
      'no-redeclare': 'off',
      '@typescript-eslint/no-redeclare': 'off',
      // WXT auto-imports (e.g. defineBackground) are declared in generated types
      'no-undef': 'off',
    },
  },

  // Background service worker: WebWorker scope, chrome APIs, WXT auto-imports
  {
    files: ['entrypoints/background.ts'],
    languageOptions: {
      globals: {
        ...globals.webworker,
        chrome: 'readonly',
        defineBackground: 'readonly',
      },
    },
  },

  // Side-panel: DOM + chrome
  {
    files: ['entrypoints/sidepanel/main.ts'],
    languageOptions: {
      globals: {
        ...globals.browser,
        chrome: 'readonly',
      },
    },
  },

  // Options page: DOM + chrome
  {
    files: ['entrypoints/options/main.ts'],
    languageOptions: {
      globals: {
        ...globals.browser,
        chrome: 'readonly',
      },
    },
  },

  // lib/*: shared ESM modules (defaults/excerpt/fallback/muse_client)
  // Imported by entrypoints and bundled by Vite/WXT.
  {
    files: ['lib/**/*.ts'],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.webworker,
        chrome: 'readonly',
      },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },

  // Prettier has sole authority on formatting — disable conflicting rules.
  prettier,
);
