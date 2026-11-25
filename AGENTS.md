# AGENTS.md

## Code Comments

- Add a short comment above every function explaining what it does and why.
- Add inline comments for non-obvious logic and Chrome API calls (`chrome.bookmarks`, `chrome.storage`, `chrome.sidePanel`).
- Keep comments concise — explain what / why, not how or step-by-step chain-of-thought.
- Add a 1-2 line header comment to each new file summarizing its purpose.
- When editing an existing file, backfill a missing comment for the section you touch.

## Lint, Typecheck & Format (required)

- Every code change must pass `npm run lint`, `npm run typecheck`, and `npm run format:check` before finishing. Run `npm run lint:fix` and `npm run format` to fix, then re-run checks.
