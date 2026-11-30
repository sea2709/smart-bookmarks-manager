# Smart Bookmarks Manager — PROJECT

Status: **Draft**

## Goal

Build a Chrome extension named Smart Bookmarks Manager that helps users manage bookmarks with Muse Ember support: prompt-driven create/edit/move of categories, prompt-driven organize of existing bookmarks, and shortcut-key capture that auto-sorts a new bookmark and verifies placement with the user.

## Non-Goals

- TBD — to be grilled (e.g. nested folders, multi-device sync beyond Chrome sync, Web Store submission scope).

## Decisions (settled)

1. **Durable record:** Root `PROJECT.md` as Draft until explicit user acceptance promotes it to Final. Rationale: greenfield repo has no existing docs convention; keeps decisions discoverable at root.
2. **Muse Ember integration:** Muse Ember API key the user enters once (cloud inference). Falls back to rule-based match when offline. Rationale: works out-of-box, no local model setup.
3. **Interaction model:** Manifest V3 side panel with prompt box for manage/organize + global shortcut capture with verify toast ("Moved to X — Keep / Move elsewhere"). Rationale: persistent prompt workspace plus fast capture, matching the requested flows.
4. **Data model:** Categories = Chrome bookmark folders (one level) via `chrome.bookmarks` + `chrome.storage`. Syncs via Chrome account. Rationale: bookmarks stay native and reversible, no divergent virtual tree.
5. **Verify flow:** Auto-move to classifier's pick, then verify via side panel/toast ("Moved to X — Keep / Move elsewhere / Undo"). Rationale: fastest capture matching the requested move-then-verify idea; fix cost is one undo/move.
6. **Shortcut capture:** Active tab only, keep tab open, dedupe by URL — if the URL already exists, re-classify/update that entry instead of creating a second bookmark. Rationale: avoids surprise tab closes and duplicate clutter.
7. **Prompt surface:** Freeform natural-language prompts via Muse Ember (no strict syntax) with bulk preview diff before applying organize/move changes. Rationale: matches "use prompt to manage/organize" without teaching commands, preview keeps bulk edits reversible.
8. **Classifier:** Rich context (title + URL + content excerpt) sent to Muse Ember; auto-create a new category when no existing folder fits, with fallback placement if the model is unreachable. Rationale: prioritizes classification accuracy and always places the bookmark, accepting extra data/cost and occasional new folders.
9. **Permissions/settings:** Manifest V3 minimal set (bookmarks, storage, sidePanel, commands) plus on-demand activeTab/scripting only at capture for the excerpt; API key entered in side-panel settings, stored in `chrome.storage.local` only (no sync). Restricted pages fall back to title/URL-only. Rationale: least privilege with no key sync, meets rich-context need without permanent host access.
10. **Editable classifier prompt (expansion):** Extension ships a ready-to-use default prompt for picking a category for a new bookmark and exposes it in settings for user editing. The prompt instructs Muse Ember to create a new category when no existing category fits. User edits persist in `chrome.storage.local`. Rationale: makes the requested "appropriate category" behavior transparent and tunable without code changes.

## Constraints

- TBD — to be grilled (manifest version, permissions, packaging).

## Risks

- TBD — to be grilled (misclassification trust, Chrome API edge cases, API-key handling).

## Validation

- TBD — to be grilled (load-unpacked manual checks, unit tests, classifier checks).

## Scope (Accepted — user accepted scope text via "1" / "I accept this scope text")

- In scope: `manifest.json` (MV3), background service worker (`commands` capture + dedupe + auto-move), side-panel UI (prompt box, bulk preview, verify toast, Open Settings link), Options page (Muse key/base/model field + editable classifier prompt) per MV3 `options_page` declared in the manifest, Muse Ember client + rule-based fallback, editable default classifier prompt (seeded, user-modifiable, instructs new-category creation when no fit; persisted in `chrome.storage.local`), on-demand excerpt script, `chrome.storage.local` schema. Loadable via Chrome > Extensions > Load unpacked.
- Out of scope: nested/multi-level folders, popup-only mode, context-menu actions, multi-tab batch capture, local/self-hosted model, Chrome Web Store submission, automated e2e harness.
- Done means: (1) loads unpacked with no console errors; (2) shortcut captures active tab, dedupes by URL, auto-moves, verify (Keep / Move elsewhere / Undo) works; (3) freeform prompts create/edit/move + organize with preview+apply works; (4) key stored locally via the Options page, offline fallback places bookmark, native folder sync holds; (5) default classifier prompt is visible on the Options page, editable, persists, and classifies with new-category creation when no category fits.
- Staging: Accepting this record approves only the grilling/scope stage. Implementation requires separate explicit go-ahead; later stages need their own approval and never widen this boundary on execution words alone.

## Unresolved Questions (to grill one at a time)

- None — decision tree exhausted; document stays Draft until explicit promotion to Final.
- Advisory (not blockers): Non-goals, Constraints, Risks, Validation remain marked TBD in the Draft beyond the accepted Scope above; confirm or fill them when implementation is separately requested.
