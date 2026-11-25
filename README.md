# Smart Bookmarks

Prompt-driven bookmark categories with Muse Ember. Shortcut captures the active tab, auto-sorts, then verifies.

## Load unpacked

1. Run `npm install` and `npm run build` (see Develop below).
2. Open `chrome://extensions`, enable Developer mode.
3. Choose Load unpacked and select the `output/chrome-mv3/` folder.
4. Open the side panel from the toolbar icon.

## Use

- Capture: press `Ctrl+Shift+S` on Windows/Linux or `Command+Shift+S` on macOS, or use Capture active tab now. Captures the active tab only, keeps the tab open, dedupes by URL, auto-moves, then shows Verify placement with Keep / Undo / Move elsewhere.
- Organize: type a freeform prompt, choose Preview, review operations, then Apply preview. Freeform prompts create, edit (rename), and move categories and bookmarks; bulk changes always preview first.
- Settings: use Open Settings in the side panel (or chrome://extensions > Details > Extension options) to open the Options page, then enter the Muse Ember API key, API base URL, and model, then Save settings. Edit the seeded classifier prompt if needed; it instructs creating a new category when no existing category fits. Restore default prompt resets it. Test connection checks reachability.

Categories are one-level Chrome bookmark folders and sync via Chrome. The API key and classifier prompt stay in local storage only. When Muse Ember is unreachable or unconfigured, rule-based fallback placement is used; restricted pages (for example `chrome://`) classify from title and URL only.

## Develop (TypeScript + WXT)

This extension builds with [WXT](https://wxt.dev/) (Vite-powered), which generates the MV3 manifest from `wxt.config.ts` and bundles the entrypoints in `entrypoints/` with auto-reload. Shared modules live in `lib/*.ts` as ES modules and are imported by the entrypoints. `npm run build` (`wxt build`) emits the loadable extension to `output/chrome-mv3/` — `output/` and `.wxt/` are gitignored, never commit them. Run `npm run dev` (`wxt`) for the dev server with reloads; run `npm run build` after any entrypoint or config edit. `npm run typecheck` type-checks without emitting. `npm run clean` removes `output/`.

### Linting & formatting

ESLint 9 (flat config, TypeScript strict) + Prettier — see `eslint.config.mjs` and `.prettierrc.json`:

- `npm run lint` — `eslint .` (type-checks unused vars, warns on `any`, enforces Chrome extension globals)
- `npm run lint:fix` — `eslint . --fix` (auto-fix)
- `npm run format` — `prettier --write **/*.{ts,js,mjs,cjs,json,html,css,md}`
- `npm run format:check` — `prettier --check` (CI)

Run `npm run typecheck && npm run lint && npm run format:check` before submitting.

## Layout

- `wxt.config.ts` — WXT config with MV3 manifest, permissions, and `capture-tab` shortcut
- `entrypoints/background.ts` — capture, dedupe, auto-move, verify plumbing, organize apply
- `entrypoints/sidepanel/` — side-panel UI (`index.html`, `main.ts`, `style.css`)
- `entrypoints/options/` — extension Options page (`index.html`, `main.ts`, `style.css`)
- `lib/types.d.ts` — shared types for storage, classification, and messaging (type-only)
- `lib/defaults.ts` — storage keys and default classifier prompt
- `lib/muse_client.ts` — Muse Ember cloud client
- `lib/fallback.ts` — rule-based fallback
- `lib/excerpt.ts` — on-demand content excerpt at capture time
- `PROJECT.md` — accepted scope and done-means
