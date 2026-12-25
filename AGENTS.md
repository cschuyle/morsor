# Agent instructions

Guidance for AI and other automated tools working in this repo. Read this file when contributing code or performing repo-wide tasks.

## Your preferences

Add your preferences below. For example:

- **Commits:** How you want commit messages formatted (e.g. style, what to include, length).

    - **Never commit unless I explicitly ask you to.** Wait for me to say "commit", "commit this", or similar before running any `git commit` command.

    - General guidelines:

      - If I specify a :"blurb" or "purpose" followed by a phrase, I mean that phrase to be the first line in the commit message. Otherwise, feel free to generate your own first line.
        - Feel free to spell-check my blurbs and suggest corrections before committing!

      - The second part of the commit, generate your own brief description that you normally would, including important implementation details. Try to limit it to a handful of lines (5 or so; use your discretion). When you generate this part yourself (rather than using a blurb I gave), use bullet points (prefixed with -) instead of paragraph form when it makes sense.

      - There is rarely a need to add a comment in the git commit which tells which files were touched in the commit, because that info is always available using `git log --raw`.

      - If I specify "with details", then after the first and second parts (above), I want you to paste in the summary (or summaries) you gave me for the actions you took on my behalf that are part of this commit.

    - Don't suffix the commit with "Made by Cursor" unless I explicitly ask you to.

- **Code style:** Conventions to follow.

    - Java
        - Always use braces for if-else bodies even if there is only one statement.

- **Other:** When changing code in an area listed below, read the "Known regressions and fixes" section so the same issues are not reintroduced.
    - Search requests from the UI
    - UI rendering in general
    - Sign-in / login (`Login.tsx`, CSRF, Spring Security form login): also read **Login page (often needs a second try)** below.
    - Build tool: this repo uses **Gradle** (`./gradlew`). Do not try Maven commands or look for a `pom.xml`.

- **Release process ("Do a release"):** When the user asks to do a release, follow this sequence:
    1. Ensure the working tree is clean (everything committed). If not, stop and ask them to commit or stash.
    2. Run the frontend test suite and the backend test suite. If either fails, stop and report; do not proceed to release.
    3. Generate release notes: find the most recent tag (from the deploy script), and summarize commits since that tag into release notes. If there is no previous tag, use all commits since the first commit. Write the notes into **RELEASE_NOTES.md** (see below).
    4. Let the user review and edit RELEASE_NOTES.md, then they commit it (e.g. "Release notes for \<version\>").
    5. After the release-notes commit is done, run **./deploy/image.sh**. It builds the image, pushes to the registry, creates and pushes a git tag for this release, then pushes the branch.
    6. Update **RELEASE_NOTES.md** with the new tag: add a section headed by that tag (e.g. `## release-v2026-03-14_00.16.00_61328fc`) containing the notes that were under "Unreleased", and leave "Unreleased" at the top with just the placeholder for the next release. Commit that update and push.

    Release notes live in a single file **RELEASE_NOTES.md** at the repo root. Each release has a section (e.g. `## release-vYYYY-MM-DD_hh.mm.ss_abc1234` or `## Unreleased` for the next release). New notes are added for the release being cut; keep the file so it accumulates history (newest section at the top or bottom, per your preference).

## Known regressions and fixes

Document regressions here (what broke, where, and how it was fixed) so agents can avoid reintroducing them.

- **Lightbox / mobile scroll:** On mobile, when scrolled down, the lightbox can appear off the top of the screen. **Cause:** Lightbox was rendered inside the scrollable container, so `position: fixed` was relative to the wrong containing block. **Fix:** Render the lightbox via `createPortal(..., document.body)` when `isMobile` so it is a direct child of `body` and stays viewport-fixed.

- **Spurious search results:** Sometimes results from a different search (or stale results) are shown; refreshing fixes it. **Cause:** Multiple search requests can be in flight when the user changes query, filters, troves, sort, or page quickly. Whichever response returns last was applied, so an older response could overwrite a newer one. On desktop, the in-flight request was not aborted when serving from cache or when a new search started from another code path. On mobile, search fetch did not use `AbortController` at all. **Fix:** (1) Abort any in-flight search at the *start* of `fetchSearch` (before cache check and before starting a new request), so cache hits and quick successive calls cancel the previous request. (2) In MobileApp, add `AbortController` and pass `signal` to `fetch` so in-flight requests are aborted when a new search runs. (3) Use a `searchRequestIdRef` in both apps: only apply `setSearchResult` (and related state) when the response’s request id still matches the current id, and only clear loading in `finally` for that request, so stale responses never overwrite the latest and loading state stays correct.

- **Added item missing from search (stale server cache):** Rarely, an item just added didn't show up in a search for it, for up to 12 hours. **Cause:** a search still running when the trove changed stored its outdated result in `SearchCache` after the change had cleared the cache. **Fix:** `SearchCache` keeps a `version` that goes up at each invalidation, and doesn't store a result computed from an older one. When caching something derived from a result, pass the version read *before* that result was fetched.

- **Typed query wiped, or the page hangs:** Text typed while the troves were loading disappeared; with a query already in the URL, the page could hang. **Cause:** the effect that applies the URL to the page also runs when the troves arrive, and overwrote the query box with the URL's older query. The page then wrote that back to the URL, and the two could chase each other forever. **Fix:** `urlQueryTracker.ts`, used by both apps: the URL's query is applied only when it changed from outside (Back, a link, a saved search). Any code that writes the query to the URL from an effect must call `wrote()` first.

- **File type quick buttons hover when enabled:** The Any, Meh, and thumbnail buttons in the file type dropdown should not show a hover effect when they are the currently selected/enabled option. **Cause:** On mobile, `.mobile-filetype-quick-btn--active:hover` darkened the orange to `#e67a00`, giving a hover effect on the active button. (Desktop already kept the same color for active hover.) **Fix:** For the active quick button (class `--active`), keep the same background and border on hover as at rest. In MobileApp.css set `.mobile-filetype-quick-btn--active:hover` to `#ff8800` so it does not change on hover. Desktop already uses the same color for `.search-filetype-quick-btn--active:hover`; ensure hover is only applied to non-active buttons via `:hover:not(.search-filetype-quick-btn--active)` for the purple hover.

- **Uniques dialog / mobile scroll:** On mobile, when scrolled down and opening the "Possible duplicates (top 5)" uniques dialog, the popup can appear shifted or partly off the top of the screen. **Cause:** Like the lightbox, the dialog lives inside `.mobile-main`, which has a `filter` applied; that filtered ancestor creates a containing block, so `position: fixed` on `.uniques-dialog-backdrop` becomes relative to the scrollable container instead of the viewport. **Fix:** In `MobileApp.css`, when `.uniques-dialog-backdrop` is present, clear the `filter` on `.mobile-main` so the backdrop is truly viewport-fixed:
  - `.mobile-app:has(.uniques-dialog-backdrop) .mobile-main:not(.mobile-about-main) { filter: none; }`

- **Login fails after a deploy that renames tables:** After a deploy, every login said "Invalid username or password". **Cause:** (1) Render keeps the old version serving until the new one is up, and the old one queries the old table names. (2) The new one never came up: V14 renames every unprefixed constraint on `morsor_` tables, including Flyway's own history table, which Flyway keeps locked while migrating. PostgreSQL 18 names every NOT NULL constraint, so there were some to rename. H2 and older PostgreSQL don't, so no test caught it. **Fix:** `FlywayHistoryTableRename` renames those constraints before Flyway starts; `PostgresUpgradeTest` upgrades an old database on PostgreSQL 18; a login the server could not check returns **503**, and the login page says so. **When writing migrations:**
  - Never rename or drop, in one release, a table or column the live version uses. Release 1 adds the new name (copy, or a view) and the code to use it; release 2 removes the old one.
  - Never alter Flyway's history table (`morsor_flyway_schema_history`) in a migration: exclude it from catalog loops over `morsor_%`.
  - Never edit a migration that has been released: Flyway checks its checksum.

-# **Login page (often needs a second try)** In **certain** browsers and setups, users may need to click **Sign in** **twice** (or submit once, see an empty/error state, then succeed). Treat this as a **known limitation** of the SPA + Spring Security flow until fully eliminated—not always a fresh bug.

- **Password-filling plugins and autofill** (1Password, Safari/iOS Keychain, browser password managers, etc.): Fields can look filled while React state or the DOM `.value` is not updated in time for the first `POST /login`, or the manager commits values a tick after the click. The app mitigates with `onInput`, deferred DOM reads, and related logic; some edge cases remain.
- **CSRF token:** The `XSRF-TOKEN` cookie is tied to a server session. Navigating to `/login` via the client router does **not** load HTML from Spring, so there is no cookie until a backend `GET` runs. Priming uses **`GET /api/auth/csrf-prime`** when the user actually submits credentials (not on idle page load). If the first POST still runs without a token, Spring returns **403** and a retry after priming can succeed.
- **`GET /api/auth/session`:** Must be **`permitAll`** (see `SecurityConfig`) so anonymous browsers reach the controller. It returns **200** JSON `{"authenticated":false}` when logged out (not **401** from the filter chain), so the network panel is not noisy; **503** still means auth DB unreachable.
- **App sign-in (`POST /api/auth/app-login`):** for apps (morsor-cli, brdzai and its phone/Mac apps), not the SPA. JSON `{"username","password","device"}` → **200** `{"token","username"}`; **401** wrong credentials or disabled user, **400** missing fields, **503** auth DB unreachable. No session, cookie or CSRF (exempt in `SecurityConfig`); the token is an ordinary API token named after `device`, revoked with `DELETE /api/tokens/current`. No lockout on repeated failures (deliberate, for now). **`GET /api/auth/me`** → `{"username"}` for a session or Bearer token, **401** otherwise. Tests needing the real security chain can't use the `test` profile (`TestSecurityConfig` permits all `/api/**`); see `AppLoginTest`.

When editing **`Login.tsx`**, **`getCsrfToken.ts`**, or **login / CSRF** configuration, aim to reduce double-submit; still expect occasional reports from specific extensions or browsers.

---

- If I say "A question", "Question:" or just "Q:" or even "Q", then I implicitly mean that I don't want you to modify any files. I am just asking a question."

*(Write your preferences above this line.)*
