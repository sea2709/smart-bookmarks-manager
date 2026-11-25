# Smart Bookmarks

Prompt-driven bookmark categories with Muse Ember. Shortcut captures the active tab, auto-sorts, then verifies.

## Load unpacked

1. Run `npm install` and `npm run build` (see Develop below).
2. Open `chrome://extensions`, enable Developer mode.
3. Choose Load unpacked and select the `dist/` folder.
4. Open the side panel from the toolbar icon.

## Use

- Capture: press `Ctrl+Shift+S` on Windows/Linux or `Command+Shift+S` on macOS, or use Capture active tab now. Captures the active tab only, keeps the tab open, dedupes by URL, auto-moves, then shows Verify placement with Keep / Undo / Move elsewhere.
- Organize: type a freeform prompt, choose Preview, review operations, then Apply preview. Freeform prompts create, edit (rename), and move categories and bookmarks; bulk changes always preview first.
- Settings: use Open Settings in the side panel (or chrome://extensions > Details > Extension options) to open the Options page, then enter the Muse Ember API key, API base URL, and model, then Save settings. Edit the seeded classifier prompt if needed; it instructs creating a new category when no existing category fits. Restore default prompt resets it. Test connection checks reachability.

Categories are one-level Chrome bookmark folders and sync via Chrome. The API key and classifier prompt stay in local storage only. When Muse Ember is unreachable or unconfigured, rule-based fallback placement is used; restricted pages (for example `chrome://`) classify from title and URL only.

## Develop (TypeScript)

TypeScript sources live at the repo root (`background.ts`, `sidepanel.ts`, `options.ts`, `lib/*.ts`) and compile to `dist/` (`dist/background.js`, `dist/sidepanel.js`, `dist/options.js`, `dist/lib/*.js`). `npm run build` runs `tsc` then copies `manifest.json`, `sidepanel.html`, `sidepanel.css`, `options.html`, and `options.css` into `dist/` so `dist/` is the loadable extension. `dist/` is build output — it is gitignored, never commit it. Run `npm run build` after any `.ts`, HTML, CSS, or manifest edit. `npm run typecheck` type-checks without emitting. `npm run watch` recompiles `.ts` edits to `dist/` on save (rerun the copy step if you changed HTML/CSS/manifest). `npm run clean` removes `dist/`.

### Linting & formatting

ESLint 9 (flat config, TypeScript strict) + Prettier — see `eslint.config.mjs` and `.prettierrc.json`:

- `npm run lint` — `eslint .` (type-checks unused vars, warns on `any`, enforces Chrome extension globals)
- `npm run lint:fix` — `eslint . --fix` (auto-fix)
- `npm run format` — `prettier --write **/*.{ts,js,mjs,cjs,json,html,css,md}`
- `npm run format:check` — `prettier --check` (CI)

Run `npm run typecheck && npm run lint && npm run format:check` before submitting.

## Layout

- `manifest.json` — MV3 manifest, permissions, and `capture-tab` shortcut (copied to `dist/`)
- `background.ts` → `dist/background.js` — capture, dedupe, auto-move, verify plumbing, organize apply
- `sidepanel.html`, `sidepanel.css`, `sidepanel.ts` → `dist/` — side-panel UI
- `options.html`, `options.css`, `options.ts` → `dist/` — extension Options page (Settings: key/model/prompt)
- `lib/types.d.ts` — shared types for storage, classification, and messaging (type-only)
- `lib/defaults.ts` → `dist/lib/defaults.js` — storage keys and default classifier prompt
- `lib/muse_client.ts` → `dist/lib/muse_client.js` — Muse Ember cloud client
- `lib/fallback.ts` → `dist/lib/fallback.js` — rule-based fallback
- `lib/excerpt.ts` → `dist/lib/excerpt.js` — on-demand content excerpt at capture time
- `PROJECT.md` — accepted scope and done-means
