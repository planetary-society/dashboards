# Day of Action Registrant Dashboard

A private information hub for registered advocates (updates, agenda, their members of Congress), published inside a public repo. The page is `docs/day-of-action/`; the build that encrypts its data is this folder.

## Commands

```bash
just doa-install               # once: this folder's dependencies
just doa-test                  # roster and build tests (scripts/day-of-action/test/)
just test                      # root suite, includes tests/day-of-action-*.test.mjs
just doa-fixture <path>        # encrypted file from the synthetic fixture, for local development
just doa-dry-run <path>        # real megasheet, read-only; needs the three secrets in a git-ignored .env
just doa-members               # rebuild docs/day-of-action/members.csv (add --sworn once the House is seated)
```

Give `doa-fixture` and `doa-dry-run` a path outside the repo.

## Rules that must never be broken

- `shape.mjs` is the privacy boundary. Only these fields reach `data.json`: each registrant's first name, state and district, and the published `Event` rows. Never last names, addresses, phones, emails, registration status or training records, or any other tab or column. Treat any change to `shape.mjs` as a privacy change.
- Workflow logs are public. The build prints only fixed status words (`no change`, `content updated`, `recompiled`, `closed`), fixed failure labels with an error class and HTTP status, and warnings made of tab, row number, column name and a fixed phrase. Never print sheet contents, counts, `err.message` or API bodies.
- The build writes exactly one file, `docs/day-of-action/data.json`. Never hand-edit it, and never commit the output of `doa-fixture` or `doa-dry-run`.
- `docs/day-of-action/event.json` is public. A private phone number or an unlisted link goes in a `Event Info` row instead (Markdown `tel:` links work).
- Never give `day-of-action-update.yml` a `pull_request` or `pull_request_target` trigger: its secrets live in the `day-of-action` GitHub Environment, restricted to `main`.
- The page loads nothing from a CDN (marked and DOMPurify are vendored and pinned in `docs/day-of-action/vendor/`), is `noindex`, and stays out of the sitemap and off every other page.
- A commit diff must show that something changed, not who: every record is regenerated when the registrant listing changes, records are padded to one length, and the list is padded with dummy entries to a multiple of 25. Keep that when changing `build.mjs` or `vault.js`.

## Where things live

| File | Role |
|---|---|
| `shape.mjs` | Sheet → clean data. Its `TABS` constant is the sheet contract (tabs, columns, required cells) |
| `build.mjs` | Decides no change / content only / full recompile, reads Google, makes the one write |
| `fetch-members.mjs` | Builds the roster of Congress |
| `docs/day-of-action/js/vault.js` | Encryption, shared by the browser and the build (WebCrypto only) |
| `docs/day-of-action/js/views.js` | Pure display copy and view models, including the fallback text for every missing setting and empty state |
| `docs/day-of-action/js/app.js` | Owns the DOM: unlock, saved copy, refresh, rendering |
| `docs/day-of-action/event.json` | Event id, salt, iterations, contact, and the `settings` object |

## How unlock works

Typing a registered email derives the key (PBKDF2-SHA-512, salt and iterations from `event.json`) to that person's small record, which holds the key to the shared content.

Known limits, accepted by design:

- Anyone holding a registrant's email can open that person's view, and can test offline whether an email is registered.
- Every published snapshot stays in git history, so someone holding an email can work out when that person registered, changed or cancelled.
- The registrant count is hidden only to within 25.
- Saved credentials sit in browser storage shared with every page on this site.

So nothing goes in the `Event` tabs that would be harmful if a registrant forwarded it.

## Sheet behaviour

- Headers are matched trimmed and case-insensitively; columns not in `TABS` are never read. A `Event` row is published only when `Publish` is ticked. `Body` and `Details` are Markdown. Dates and times are real date/time cells in Eastern time.
- `Event Info` holds two kinds of row: `Section` = `Updates` is an update (`Pin` keeps it on top); any other row is an info card under its `Section` heading (`Title` required; `Body`, `Link label`/`Link URL` optional; `Order` sorts). Exception: the first `Section` = `Schedules` row is never a card but the meeting-schedule button, shown at the top of the page in every open phase: `Link URL` is the portal, `Link label` the button text, `Body` the note under it. Without a `Link URL` only the note shows and the page says schedules come by email.
- Section names the page places by name (`SECTIONS` in `views.js`, matched ignoring case and punctuation): `Training`, `Locations & check-in`, `Day-of contacts` and `After the event` go under "Need to know" (After the event first once the event is over), `The Ask` leads Resources on the Day of Action, and any other section is a resource, so renaming one of these moves it.
- Settings are not in the sheet: they are `settings` in `event.json`. An unknown key or a bad date there stops the build.
- **Stops the build** (site stays on the last good file): `Registrations` or its `Email`/`Canceled` column missing or duplicated; no registrants; the count down more than 20% from the last build; a registrant's email inside a published `Event` cell (addresses at the staff domain of `contactEmail` are exempt).
- **Warning only** (the rest still publishes): a missing `Event` tab, a bad or blank required cell (that row is left out), an unrecognised state or district (that field is blank), a registrant row with data but no email. A bad cell never removes a registrant; only an unusable email does.

## Operations

`day-of-action-update.yml` runs hourly at minute 23 and on demand, and commits `data.json` only when it changed. It keeps two GitHub issues: sheet warnings (opened, updated and closed automatically) and build failures (opened once; close it by hand after the fix so the next failure opens a fresh one).

- **Secrets:** `GOOGLE_SERVICE_ACCOUNT_B64` (base64 of the service-account key JSON; the megasheet is shared with that account as Viewer), `DOA_SHEET_ID`, `DOA_BUILD_SECRET` (base64 of 32 random bytes).
- **Urgent edit:** press Run workflow; otherwise changes appear within the hour.
- **Closing:** set `settings.dashboardCloses` in `event.json` and push. From that date the job publishes a closed file and the page clears what phones have saved.
- **Recovery:** reverting a `data.json` commit is undone the next hour, so fix the megasheet or run `gh workflow disable` first. Use the `allow_shrink` input after a deliberate large cut.
- **Rotating keys:** disable the workflow before rotating the Google key and re-enable it after updating the secret. Changing `DOA_BUILD_SECRET` forces a full recompile and skips the shrink guard for that one run.
- **Next event:** copy the megasheet and clear the `Event` rows; in `event.json` set a new `event` id and salt, title and congress, and **clear `dashboardCloses`** or the new event publishes closed; point `DOA_SHEET_ID` at the new sheet and share it with the service account; then run once with `allow_shrink`. Nobody can unlock between the salt change and the end of that run.
- **Event id:** `event` is an opaque id, not a year. Use `YYYY-MM` (`2027-02`) and a salt that includes it. A phone that saved an earlier event's data drops it when the id changes.

## Roster of Congress

`docs/day-of-action/members.csv` is public and rebuilt by hand with `just doa-members`.

- **House:** the Clerk's members-elect file (`--sworn` uses the sitting-House file). Until the Clerk posts it, `house-2026.csv`, copied from the staff "Space in the 2026 Elections" sheet; a row with no name shows as "vacant or not yet listed".
- **Senate:** the `unitedstates/congress-legislators` dataset plus `senate-2026.csv` for seats decided in the last election. Those seats show "Listing not yet confirmed." until staff set their `status` to `confirmed`.
- `senate-2026.csv`, `house-2026.csv` and the special-election list in `fetch-members.mjs` are election-specific: redo them for an event that follows a later election.

## Tests

- Root-suite tests use only the synthetic fixture and inline samples. They must not import anything that needs this folder's `node_modules`, or read `members.csv` or `event.json`, which change on their own schedule and would fail the daily deploy.
- `app.js` has no unit tests. Verify changes in a browser at phone width against a fixture build: unlock, return visit, offline, closed, and each timeline phase.
