# Smart Bookmarks Manager

Prompt-driven bookmark management with Muse Ember. Capture the active tab, chat with your bookmarks to organize them, verify placement in the page, and audit from the side panel, with rule-based fallback when offline.

## Load unpacked

1. Run `npm install` and `npm run build` (see Develop below).
2. Open `chrome://extensions`, enable Developer mode.
3. Choose Load unpacked and select the `output/chrome-mv3/` folder.
4. Open the side panel from the toolbar icon.

## Use

The side panel has an intro paragraph, a missing-key warning banner, one unlabeled area that combines the bookmark hierarchy and the Bookmark chat overlay (sharing one bucket), one collapsible **Analyze & Cleanup** area, a global capture shortcut, and in-page toasts. Only **Analyze & Cleanup** and the chat overlay's **Bookmark chat** title are visible headers — the hierarchy/chat area itself has no section header:

### 1. Hierarchy browser and bookmark chat (unlabeled — no section header)

- Full bookmark hierarchy as nested folders, with tree count, filter by title/URL, and match counts. Tree and chat overlay share a single bucket selector (`Device` by default, then `Account` / `All`).
- **Bucket filter:** `All` / `Account` (`In my Google account`, synced) / `Device` (`Only on this device`, local). Default is Device so Browse opens scoped to the local bucket. The `ⓘ` button next to the selector explains the two-bucket split.
- Expand all / Collapse all, refresh tree, and **drag onto a folder to move** (with a searchable Move-to popover).
- Per-node actions: create folder (dialog), rename (dialog), move, delete (confirm dialog), with an **undo toast** after delete.
- Quick actions: **🔖 Bookmark active tab** and **⚙️ Settings** live here (Settings opens the Options page).
- The **💬 Chat** toggle button opens the chat as an overlay on top of the tree (close with `✕`); chat shares the Browse bucket so answers and proposed moves never span buckets.
- Missing-key banner at the top of the panel appears until a Muse API key is saved in Options.

#### Bookmark chat

- Conversational assistant for your bookmarks. Ask questions (counts, duplicates, lists) or request changes in natural language. `Enter` sends, `Shift+Enter` inserts a newline.
- **Preview before applying:** create, move, rename, create bookmark, and delete operations are shown as a review card first (with a bucket label), then applied in order via **Apply changes** / **Discard**.
- Full CRUD surface: `create_folder`, `rename_folder`, `move_folder`, `move_bookmark`, `rename_bookmark`, `create_bookmark`, `delete_bookmark`, `delete_folder`.
- Bucket-scoped (All/Account/Device) with a **duplicate badge** showing precomputed duplicate groups for the current bucket.
- Markdown rendering, typing indicator, suggestion chips, clear chat, and an offline badge when Muse Ember is unreachable (rule-based fallback handles simple commands and Q&A).
- Protected system folders (`Bookmarks bar` / `Other bookmarks`) can never be moved, renamed, or deleted, and their names are reserved for new folders — offending previewed actions are silently dropped (with a note in the reply).
- Duplicate answers use `normalizeUrl` ground truth: lowercased scheme/host, trailing slash stripped, fragment removed, tracking params (`utm_*`, `fbclid`, `gclid`, `msclkid`, etc.) stripped, query sorted — newest copy is the keeper. Folder duplicates are separate: same parent + same bucket, case-insensitive (protected system folders excluded); same name under different parents is not a duplicate.

### 2. 📊 Analyze & Cleanup

Deterministic scan of the live bookmark tree (no model needed). Defaults to the Device bucket.

- **Totals:** bookmarks, folders, empty folders, duplicate groups, orphans (root-level), avg per folder, max depth, oldest/newest added.
- **Findings:**
  - Duplicate URLs (normalized, keep newest)
  - Empty folders (sorted by path)
  - Root-level bookmarks (outside any folder)
  - Duplicate folder names (same parent + same bucket, case-insensitive, protected system folders excluded; same name under different parents is not a duplicate) (merge into canonical: move children then delete)
  - Stale (1yr+ untouched, 2yr+ flagged)
  - Untitled / generic titles
  - Broken / risky URLs triaged into three tiers: `unsafe` (`javascript:`/`data:`), `device-only` (`chrome://`, `file://`, `localhost`, non-http), `broken` (unparsable/missing host)
  - Tracking params (cleaned to `newUrl`)
  - Deep nesting (depth > 3)
  - Top domains (top 8 with %)
- **Suggested next steps** ordered list from findings.
- **Interactions:** filter findings by title/path/URL, expand/collapse, per-section bulk controls (select all / exclude all, safe delete vs clean).
- **Cleanup:** per-section direct apply (dedupe, empty-folder delete, duplicate-folder merge (same parent + same bucket), tracking clean, broken delete) with per-op error handling and undo.
- Mobile sync folder (`Mobile bookmarks`) is hidden from audit so totals match the visible tree.

### Capture (shortcut)

- Global shortcut `Ctrl+Shift+S` on Windows/Linux or `Command+Shift+S` on macOS (also the Bookmark active tab button). Works even when the side panel is closed.
- Captures the active tab only, keeps the tab open, **dedupes by URL**: if the URL is already bookmarked, no second entry is created and nothing is re-classified or moved — the toast shows where it already lives.
- **Rich context:** title + URL + on-demand content excerpt (up to 3000 chars via `chrome.scripting.executeScript` with `lib/excerpt.ts`). Restricted pages (`chrome://`, `chrome-extension://`, `about:`) classify from title/URL only.
- **Classification:** Muse Ember picks an existing folder or proposes a new category name; when no folder fits it creates one. The classifier sees the exhaustive folder list for the target bucket (including nested folders, disambiguated by path). If Muse is unreachable or unconfigured, deterministic rule-based fallback (token overlap + domain heuristics) picks the best folder or `Inbox`.

### Verify placement (in-page toast)

Four in-page toast variants on the captured page (Shadow DOM; verification stays in context instead of a side-panel card):

- **Capturing** (`Capturing bookmark…` + spinner + title/URL): shown immediately for `Ctrl/Cmd+Shift+S` while classify runs; replaced in place by the verify/error toast. Failsafe self-dismiss after 30s if the verify toast never arrives.
- **Saved** (`Saved “Title” → {folder}` with reason/source and **Keep / Undo / View more →**; `Esc` or dismiss = Keep; **View more →** opens the side panel with the new bookmark highlighted). The toast auto-dismisses as Keep after 15s if you never act. Source shows as `Muse (AI) response` when Muse classified, otherwise the fallback reason.
- **Already bookmarked** (when the URL was already in your bookmarks): no Keep/Undo (nothing was created or moved); shows the existing folder path, with **View more →** when bound. Dismissing (×, `Esc`, or 15s timeout) clears the pending ticket.
- **Error** (capture failure, e.g. unreadable tab URL): surfaces the failure message on the page instead of failing silently.

Organizing lives in **Bookmark chat** — ask it to create, move, or rename folders and bookmarks; review the preview before applying. Restricted pages (`chrome://`, Web Store) cannot host the toast; the bookmark still stays put.

### Settings

- Open from the side panel or `chrome://extensions` > Details > Extension options.
- Enter the **Muse API key** (required, validated on Save / Test — empty is blocked with a field error), Save settings, Test connection, and edit the **classifier hint** (editable hint; invariant rules live in the background; the input block is appended automatically). Restore default prompt resets it.
- Key and prompt stay in `chrome.storage.local` only (never synced). API base URL and model are **build-time env vars** via `import.meta.env` (`WXT_API_BASE_URL` / `VITE_API_BASE_URL` and `WXT_MUSE_MODEL` / `VITE_MUSE_MODEL`, defaults `https://api.meta.ai/v1` / `muse-ember-1.0`), baked into the bundle — not editable in Options and not stored in `chrome.storage`.

## Permissions

From `wxt.config.ts` (MV3):

- `bookmarks`, `storage`, `sidePanel`, `commands`, `activeTab`, `scripting`, `tabs`
- `host_permissions: https://*/*` — for the Responses API endpoint; excerpt and verify toast use `activeTab`+`scripting` only at capture time (no permanent host access). `tabs` lets the background resolve the active tab id for the error toast when capture fails.
- No `tts`, `history`, or `contextMenus` — least privilege for bookmark + local storage + side panel.

## Data model & sync

- Categories are native Chrome bookmark folders (classifier sees the exhaustive bucket list including nested folders; Browse shows the full nested tree). No virtual tree — bookmarks stay in Chrome's hierarchy and sync via Chrome account.
- `chrome.storage.local` keys: `apiKey`, `classifierPrompt`, `pendingVerification` (verify ticket), `fallbackFolder` (`Inbox`), `highlightBookmarkId` (one-shot id set by **View more →** so a freshly opened panel reveals the bookmark).
- Bucket split heuristically divides Chrome's merged top-level nodes into Account vs Device by title occurrence; `Mobile bookmarks` is hidden.
- Protected system folders (`Bookmarks bar`, `Other bookmarks`) are guarded in every write path — capture, chat preview/apply, and manual Browse edits all reject moving/renaming/deleting them or reusing their names.

## Fallback behavior

When Muse Ember is unreachable or unconfigured:

- **Capture:** rule-based placement (`classifyByRules`) — token overlap plus heuristics for dev/news/video, else `Inbox`.
- **Chat:** rule-based handler (`planChatFallback`) — regex-parsed `create folder`, `create bookmark`, `rename`, `move`, `delete` plus Q&A (`how many`, `list`, `duplicates`, `overview`). Its previewed plan goes through the same protected-folder filter as the Muse path.

## Develop (TypeScript + WXT)

This extension builds with [WXT](https://wxt.dev/) (Vite-powered), which generates the MV3 manifest from `wxt.config.ts` and bundles the entrypoints in `entrypoints/` with auto-reload. Shared modules live in `lib/*.ts` as ES modules and are imported by the entrypoints. `npm run build` (`wxt build`) emits the loadable extension to `output/chrome-mv3/` — `output/` and `.wxt/` are gitignored, never commit them. Run `npm run dev` (`wxt`) for the dev server with reloads — it does not open a browser; load `output/chrome-mv3-dev/` once via `chrome://extensions` > Load unpacked in your own Chrome, keep `npm run dev` running (the side panel and options page load scripts from `localhost:3000`), debug with Chrome DevTools, reload the extension with `Alt+R`, and run `npm run build` after any entrypoint or config edit. `npm run typecheck` type-checks without emitting. `npm run clean` removes `output/`. `npm run zip` packages the extension.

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
- `entrypoints/background/index.ts` — MV3 service worker: capture, `chrome.commands`, `chrome.action` → sidePanel, `chrome.bookmarks` sync events.
- `entrypoints/background/messages.ts` — panel → background router (`CAPTURE`, `GET_SETTINGS`, `SAVE_SETTINGS`, `CHAT_PREVIEW`, `APPLY_CHAT_PLAN`, `RUN_AUDIT`, `GET_BOOKMARK_TREE`, `GET_FOLDER_OPTIONS`, `MOVE_BOOKMARK`, `CREATE_FOLDER`, `RENAME_BOOKMARK`, `RENAME_FOLDER`, `DELETE_BOOKMARK`, `DELETE_FOLDER`, `GET_CATEGORIES`, `GET_PENDING`, `KEEP_PENDING`, `UNDO_PENDING`, `MOVE_PENDING`, `TEST_CONNECTION`, `OPEN_PANEL_HIGHLIGHT`). Also sanitizes chat plans against protected system folders.
- `entrypoints/background/capture.ts` — capture flow: tab → capturing toast → classify → move/create (or already-bookmarked ticket) → verify toast.
- `entrypoints/background/classify.ts` — active tab lookup, excerpt fetch, Muse vs. fallback pick.
- `entrypoints/background/bookmarks.ts` — `chrome.bookmarks` wrappers (list categories, bucket context, tree, CRUD, duplicate info, folder options).
- `entrypoints/background/analyze.ts` — runs the deterministic audit.
- `entrypoints/background/organize.ts` — applies previewed chat plans in order (`clientName` for create-then-move, `parentRef` for nested).
- `entrypoints/background/storage.ts` — `chrome.storage.local` helpers and panel notifications (`TREE_CHANGED`, `PENDING_UPDATED`, `HIGHLIGHT_BOOKMARK`).
- `lib/types.d.ts` — shared types for storage, classification, audit, chat, and messaging (type-only).
- `lib/defaults.ts` — storage keys, build-time API base URL/model, fallback folder, default classifier prompt.
- `lib/muse_client.ts` — Muse Ember cloud client (OpenAI Responses API via `openai` SDK, `dangerouslyAllowBrowser`, `json_object` format): `classify`, `planChat`, `testConnection`. Shared instance via `getMuseClient` (rebuilt only when the API key changes).
- `lib/analysis.ts` — deterministic audit: `analyzeTree`, `normalizeUrl`, `cleanUrlWithNoTracking`, `buildDuplicateInfo`, `splitTreeByBucket`, `filterTreeByBucket`, `resolveTargetBucket`, domain stats.
- `lib/protected.ts` — protected system-folder guards (`Bookmarks bar` / `Other bookmarks`): reserved names, per-node checks, and per-plan filtering shared by Muse and fallback paths.
- `lib/fallback.ts` — rule-based fallbacks for classify and chat when offline.
- `lib/excerpt.ts` — on-demand excerpt extractor run via `chrome.scripting` at capture time.
- `lib/panel.ts` — shared DOM + `chrome.runtime.sendMessage` helpers for side panel and options.
- `lib/verify_overlay.ts` — in-page toasts (Shadow DOM) injected after capture via `chrome.scripting`: capturing, Saved (Keep/Undo/View more), Already bookmarked, and capture-error variants. Styles live in `styles/verify_overlay.css` (inlined via Vite `?raw`).
- `entrypoints/sidepanel/` — side-panel UI (`index.html`, `main.ts`, `style.css`): Browse hierarchy, Bookmark chat overlay, Analyze & Cleanup, create-folder/delete/rename dialogs, move picker, undo toast.
- `entrypoints/options/` — extension Options page (`index.html`, `main.ts`, `style.css`): Muse API key (required, validated) + classifier hint.
- `public/` — extension icons (PNG set + SVGs).
- `tools/` — demo seeders (`seed-console.js`, `seed-random-bookmarks.ts`).
