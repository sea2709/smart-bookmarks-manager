# Smart Bookmarks

Prompt-driven bookmark management with Muse Ember. Capture the active tab, chat with your bookmarks, organize by prompt, and audit health — all from the side panel, with rule-based fallback when offline.

## Load unpacked

1. Run `npm install` and `npm run build` (see Develop below).
2. Open `chrome://extensions`, enable Developer mode.
3. Choose Load unpacked and select the `output/chrome-mv3/` folder.
4. Open the side panel from the toolbar icon.

## Use

The side panel has four sections, plus a global shortcut:

### 1. 📂 Browse bookmarks

- Full bookmark hierarchy as nested folders, with tree count, filter by title/URL, and match counts.
- **Bucket filter:** `All` / `Account` (`In my Google account`, synced) / `Device` (`Only on this device`, local). Default is Account so totals match Chrome's merged view.
- Expand all / Collapse all, refresh tree, and **drag onto a folder to move** (with a searchable Move-to popover).
- Per-node actions: create folder (dialog), move, delete (confirm dialog), with an **undo toast** after delete.
- Quick actions: **📸 Capture active tab** and **⚙️ Settings** live here.

### 2. 💬 Bookmark chat

- Conversational assistant for your bookmarks. Ask questions (counts, duplicates, lists) or request changes in natural language.
- **Preview before applying:** create, move, rename, create bookmark, and delete operations are shown as a review card first, then applied in order.
- Full CRUD surface: `create_folder`, `rename_folder`, `move_folder`, `move_bookmark`, `rename_bookmark`, `create_bookmark`, `delete_bookmark`, `delete_folder`.
- Bucket-scoped (All/Account/Device) with a **duplicate badge** showing precomputed duplicate groups for the current bucket.
- Markdown rendering, typing indicator, suggestion chips, clear chat, and an offline badge when Muse Ember is unreachable (rule-based fallback handles simple commands and Q&A).
- Duplicate answers use `normalizeUrl` ground truth: lowercased scheme/host, trailing slash stripped, fragment removed, tracking params (`utm_*`, `fbclid`, `gclid`, `msclkid`, etc.) stripped, query sorted — newest copy is the keeper.

### 3. 📊 Analyze & Cleanup

Deterministic health scan of the live bookmark tree (no model needed), plus optional AI cleanup planning.

- **Health score:** 0–100 with grade (`Excellent` / `Good` / `Fair` / `Needs work`) and an expandable breakdown of deductions by category.
- **Totals:** bookmarks, folders, empty folders, duplicate groups, orphans (root-level), avg per folder, max depth, oldest/newest added.
- **Findings:**
  - Duplicate URLs (normalized, keep newest)
  - Empty folders (sorted by path)
  - Root-level bookmarks (outside any folder)
  - Duplicate folder names (merge into canonical: move children then delete)
  - Stale (1yr+ untouched, 2yr+ flagged)
  - Untitled / generic titles
  - Broken / risky URLs triaged into three tiers: `unsafe` (`javascript:`/`data:`), `device-only` (`chrome://`, `file://`, `localhost`, non-http), `broken` (unparsable/missing host) — weighted in health scoring
  - Tracking params (cleaned to `newUrl`)
  - Long titles (>90 chars)
  - Deep nesting (depth > 3)
  - Top domains (top 8 with %)
- **Suggested next steps** ordered list from findings.
- **Interactions:** filter findings by title/path/URL, expand/collapse, per-section bulk controls (select all / exclude all, safe delete vs clean), global sticky bar with projected health after cleanup (`projectHealthAfterCleanup`), and bucket compare.
- **Cleanup:** per-section local apply (dedupe, empty-folder delete, duplicate-folder merge, tracking clean, broken delete) and **AI cleanup** (`Ask AI to suggest cleanup`) that turns the audit into a previewable `BookmarkChatPlan`. Both go through the same preview → apply → undo flow. Audit history is stored in `chrome.storage.local` with a sparkline.
- Mobile sync folder (`Mobile bookmarks`) is hidden from audit so totals match the visible tree.

### 4. ✨ Organize

- **Verify placement:** after a capture auto-move, shows `Moved to {folder} — Keep / Undo / Move elsewhere` (with reason, confidence, and source).
- **Organize with prompt:** freeform natural-language prompt → Preview → Apply preview. Supports `create_folder`, `rename_folder`, `move_bookmark` (bulk, with `clientName`/`parentRef` for create-then-move). Preview diff is required before apply.
- **Categories (one level):** live list of classifier categories with Refresh categories.

### Capture (shortcut)

- Global shortcut `Ctrl+Shift+S` on Windows/Linux or `Command+Shift+S` on macOS (also the Capture active tab button).
- Captures the active tab only, keeps the tab open, **dedupes by URL** (if the URL exists, re-classifies/updates instead of creating a second entry), then auto-moves and opens Verify.
- **Rich context:** title + URL + on-demand content excerpt (up to 3000 chars via `chrome.scripting.executeScript` with `lib/excerpt.ts`). Restricted pages (`chrome://`, `chrome-extension://`, `about:`) classify from title/URL only.
- **Classification:** Muse Ember picks an existing folder or proposes a new category name; when no folder fits it creates one. If Muse is unreachable or unconfigured, deterministic rule-based fallback (token overlap + domain heuristics) picks the best folder or `Inbox`.

### Settings

- Open from the side panel or `chrome://extensions` > Details > Extension options.
- Enter the **Muse Ember API key**, Save settings, Test connection, and edit the **classifier prompt** (seeded default instructs creating a new category when none fit). Restore default prompt resets it.
- Key and prompt stay in `chrome.storage.local` only (never synced). API base URL and model are **build-time env vars** via `import.meta.env` (`WXT_API_BASE_URL` / `VITE_API_BASE_URL` and `WXT_MUSE_MODEL` / `VITE_MUSE_MODEL`, defaults `https://api.meta.ai/v1` / `muse-ember-1.0`), baked into the bundle — not editable in Options and not stored in `chrome.storage`.

## Permissions

From `wxt.config.ts` (MV3):

- `bookmarks`, `storage`, `sidePanel`, `commands`, `activeTab`, `scripting`
- `host_permissions: https://*/*` — for the Responses API endpoint; excerpt uses `activeTab`+`scripting` only at capture time (no permanent host access).
- No `tts`, `history`, or `contextMenus` — least privilege for bookmark + local storage + side panel.

## Data model & sync

- Categories are native Chrome bookmark folders (classifier sees one level; Browse shows the full nested tree). No virtual tree — bookmarks stay in Chrome's hierarchy and sync via Chrome account.
- `chrome.storage.local` keys: `apiKey`, `classifierPrompt`, `pendingVerification` (verify ticket), `fallbackFolder` (`Inbox`), `auditHistory`.
- Bucket split heuristically divides Chrome's merged top-level nodes into Account vs Device by title occurrence; `Mobile bookmarks` is hidden.

## Fallback behavior

When Muse Ember is unreachable or unconfigured:

- **Capture:** rule-based placement (`classifyByRules`) — token overlap plus heuristics for dev/news/video, else `Inbox`.
- **Chat:** rule-based handler (`planChatFallback`) — regex-parsed `create folder`, `create bookmark`, `rename`, `move`, `delete` plus Q&A (`how many`, `list`, `duplicates`, `overview`).
- **Organize:** no-op plan with note `Offline: organize requires Muse Ember` (avoids guessing bulk moves).
- **Cleanup:** rule-based plan from safe audit findings (`duplicates`, `empty_folders`, `duplicate_folders`, `tracking`, `broken`) with dedupe of overlapping ops.

## Develop (TypeScript + WXT)

This extension builds with [WXT](https://wxt.dev/) (Vite-powered), which generates the MV3 manifest from `wxt.config.ts` and bundles the entrypoints in `entrypoints/` with auto-reload. Shared modules live in `lib/*.ts` as ES modules and are imported by the entrypoints. `npm run build` (`wxt build`) emits the loadable extension to `output/chrome-mv3/` — `output/` and `.wxt/` are gitignored, never commit them. Run `npm run dev` (`wxt`) for the dev server with reloads — it does not open a browser; load `output/chrome-mv3-dev/` once via `chrome://extensions` > Load unpacked in your own Chrome, keep `npm run dev` running (the side panel and options page load scripts from `localhost:3000`), and debug with Chrome DevTools; run `npm run build` after any entrypoint or config edit. `npm run typecheck` type-checks without emitting. `npm run clean` removes `output/`.

API base URL and model are build-time env vars via `import.meta.env` (Chrome has no runtime `process.env`). Copy `.env.example` to `.env` and set `WXT_API_BASE_URL=https://your-host/v1` and `WXT_MUSE_MODEL=muse-ember-1.0` (or `VITE_API_BASE_URL` / `VITE_MUSE_MODEL` as fallback), then rebuild — the values are baked into the bundle. Changing them requires a rebuild; they are not stored in `chrome.storage` and not editable in Options.

### Linting & formatting

ESLint 9 (flat config, TypeScript strict) + Prettier — see `eslint.config.mjs` and `.prettierrc.json`:

- `npm run lint` — `eslint .` (type-checks unused vars, warns on `any`, enforces Chrome extension globals)
- `npm run lint:fix` — `eslint . --fix` (auto-fix)
- `npm run format` — `prettier --write **/*.{ts,js,mjs,cjs,json,html,css,md}`
- `npm run format:check` — `prettier --check` (CI)

Run `npm run typecheck && npm run lint && npm run format:check` before submitting.

### Demo seeding

- `tools/seed-console.js` — paste into the extension background console on an empty profile to create ~150 random bookmarks in 8 `Demo — ` folders (seeded, deterministic).
- `tools/seed-random-bookmarks.ts` — TypeScript version of the same seeder.

## Layout

- `wxt.config.ts` — WXT config with MV3 manifest, permissions, host_permissions, and `capture-tab` shortcut, dev server on `localhost:3000`, sourcemaps in dev.
- `entrypoints/background/index.ts` — MV3 service worker: capture, dedupe, auto-move, verify plumbing, `chrome.commands`, `chrome.action` → sidePanel, `chrome.bookmarks` sync events.
- `entrypoints/background/messages.ts` — panel → background router (`CAPTURE`, `GET_SETTINGS`, `SAVE_SETTINGS`, `ORGANIZE_PREVIEW`, `APPLY_ORGANIZE`, `CHAT_PREVIEW`, `APPLY_CHAT_PLAN`, `AI_CLEANUP_PREVIEW`, `RUN_AUDIT`, `GET_BOOKMARK_TREE`, `MOVE_BOOKMARK`, `CREATE_FOLDER`, `DELETE_BOOKMARK`, `DELETE_FOLDER`, `MOVE_PENDING`, etc.)
- `entrypoints/background/capture.ts` — capture flow: tab → classify → move/create → pending-verify ticket.
- `entrypoints/background/classify.ts` — active tab lookup, excerpt fetch, Muse vs. fallback pick.
- `entrypoints/background/bookmarks.ts` — `chrome.bookmarks` wrappers (list categories, tree, CRUD, duplicate info, folder options).
- `entrypoints/background/analyze.ts` — runs the deterministic audit and AI/fallback cleanup planning.
- `entrypoints/background/organize.ts` — applies previewed organize/chat plans in order (`clientName` for create-then-move, `parentRef` for nested).
- `entrypoints/background/storage.ts` — `chrome.storage.local` helpers and panel notifications (`TREE_CHANGED`, `PENDING_UPDATED`).
- `lib/types.d.ts` — shared types for storage, classification, audit, chat, and messaging (type-only).
- `lib/defaults.ts` — storage keys, build-time API base URL/model, fallback folder, default classifier prompt.
- `lib/muse_client.ts` — Muse Ember cloud client (OpenAI Responses API via `openai` SDK, `dangerouslyAllowBrowser`, `json_object` format): `classify`, `planOrganize`, `planChat`, `planCleanup`, `testConnection`.
- `lib/analysis.ts` — deterministic audit: `analyzeTree`, `normalizeUrl`, `cleanUrlWithNoTracking`, `buildDuplicateInfo`, health scoring, projected health, domain stats.
- `lib/fallback.ts` — rule-based fallbacks for classify, organize, chat, and cleanup when offline.
- `lib/excerpt.ts` — on-demand excerpt extractor run via `chrome.scripting` at capture time.
- `lib/panel.ts` — shared DOM + `chrome.runtime.sendMessage` helpers for side panel and options.
- `entrypoints/sidepanel/` — side-panel UI (`index.html`, `main.ts`, `style.css`): Browse hierarchy, Bookmark chat, Analyze & Cleanup, Organize + Verify, create-folder/delete dialogs, move picker, undo toast.
- `entrypoints/options/` — extension Options page (`index.html`, `main.ts`, `style.css`): API key + classifier prompt.
- `tools/` — demo seeders (`seed-console.js`, `seed-random-bookmarks.ts`).
- `PROJECT.md` — accepted scope and done-means (Draft).
