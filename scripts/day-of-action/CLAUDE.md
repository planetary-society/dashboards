# Day of Action Registrant Dashboard

A private page of links for registered advocates (key dates, the meeting-schedule button, resources, their members of Congress, updates), published inside a public repo. It is a router: content lives in the linked documents, and meeting schedules, day-of details and meeting reports live on Advocacy Associates' site. Link to them; do not repeat them here. The page is `docs/day-of-action/`; the build that encrypts its data is this folder.

## Commands

```bash
just doa-install               # once: this folder's dependencies
just doa-test                  # roster and build tests (scripts/day-of-action/test/)
just test                      # root suite, includes tests/day-of-action-*.test.mjs
just doa-fixture <path>        # encrypted file from the synthetic fixture, for local development
just doa-dry-run <path>        # live tickets and megasheet, read-only; needs the four secrets in a git-ignored .env
just doa-members               # rebuild docs/day-of-action/members.csv (add --sworn once the House is seated)
```

Give `doa-fixture` and `doa-dry-run` a path outside the repo.

## Rules that must never be broken

- `shape.mjs` is the privacy boundary. Only these fields reach `data.json`: each registrant's first name, state and district, and the published `Event` rows. Never last names, addresses, phones, emails, registration status or training records, or any other tab or column. Treat any change to `shape.mjs` as a privacy change.
- Workflow logs are public. The build prints only fixed status words (`no change`, `content updated`, `recompiled`, `closed`), fixed failure labels with an error class and HTTP status, and warnings made of tab, row number, column name and a fixed phrase. Never print sheet contents, counts, `err.message` or API bodies.
- The build writes exactly one file, `docs/day-of-action/data.json`. Never hand-edit it, and never commit the output of `doa-fixture` or `doa-dry-run`.
- `docs/day-of-action/event.json` is public. A private phone number or an unlisted link goes in a `Event Info` row instead (Markdown `tel:` links work).
- Never give `day-of-action-update.yml` a `pull_request` or `pull_request_target` trigger: its secrets live in the `day-of-action` GitHub Environment, restricted to `main`.
- The page needs a connection: do not add offline support. A phone keeps only the sign-in keys and the ids of updates already seen, never the dashboard data.
- The page loads nothing from a CDN (marked and DOMPurify are vendored and pinned in `docs/day-of-action/vendor/`), is `noindex`, and stays out of the sitemap and off every other page.
- A commit diff must show that something changed, not who: every record is regenerated when the registrant listing changes, records are padded to one length, and the list is padded with dummy entries to a multiple of 25. Keep that when changing `build.mjs` or `vault.js`.

## Where things live

| File                             | Role                                                                                                                                   |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `shape.mjs`                      | Tickets and sheet → clean data. Its `TABS` constant is the sheet contract (tabs, columns, required cells)                              |
| `tickets.mjs`                    | Fetches all pages of issued tickets for the configured event, checks each page and retains email, first name and eligibility in memory |
| `build.mjs`                      | Reads both providers, decides no change / content only / full recompile and makes the one write                                        |
| `fetch-members.mjs`              | Builds the roster of Congress                                                                                                          |
| `docs/day-of-action/js/vault.js` | Encryption, shared by the browser and the build (WebCrypto only)                                                                       |
| `docs/day-of-action/js/views.js` | Pure display copy and view models, including the fallback text for every missing setting and empty state                               |
| `docs/day-of-action/js/app.js`   | Owns the DOM: unlock, saved sign-in, refresh, rendering                                                                                |
| `docs/day-of-action/event.json`  | Event id, salt, iterations, contact, and the `settings` object                                                                         |

## How unlock works

Typing a registered email derives the key (PBKDF2-SHA-512, salt and iterations from `event.json`) to that person's small record, which holds the key to the shared content.

Known limits, accepted by design:

- Anyone holding a registrant's email can open that person's view, and can test offline whether an email is registered.
- Every published snapshot stays in git history, so someone holding an email can work out when that person registered, changed or cancelled.
- The registrant count is hidden only to within 25.
- Saved sign-in keys sit in browser storage shared with every page on this site.

So nothing goes in the `Event` tabs that would be harmful if a registrant forwarded it.

## Access and cancellations

- A valid Ticket Tailor registration or a `Registrations` row with a usable Email and an unchecked `Canceled` box grants access. A guest can use their own email even when the ticket lists the purchaser. A checked, missing or malformed `Canceled` box cannot grant access through that row and does not revoke an independent valid ticket.
- A voided Ticket Tailor registration or a checked `Cancelled` row in `Cancellations` blocks **both** sources for that email in this event, including later registrations. Clearing a checkbox cannot override a void. Add-ons, refunds alone and notes have no effect.
- Match only by email (NFC, trimmed, lowercase). When both sources match, use the ticket holders once. Sheet-only logins use First Name from the sheet. Missing names or geographic details never prevent entry. Use only reliable State and District information. Never pair people by name or row position.
- Sign-in checks the latest published data. Open, visible sessions recheck every five minutes and on return to the tab. Revocation clears the saved sign-in on the next successful refresh.

## Sheet behaviour

- Headers are matched trimmed and case-insensitively; columns not in `TABS` are never read. An `Event` row is published only when `Publish` is ticked. `Body` is Markdown. Dates and times are real date/time cells in Eastern time.
- `Event Info` holds two kinds of row: `Section` = `Updates` is an update (`Pin` keeps it on top); any other row is a resource under its `Section` heading (`Title` required; `Body`, `Link label`/`Link URL` optional; `Order` sorts). For a resource that is not ready, leave `Link URL` blank and say when in `Body` ("Coming in January."). Exception: the first `Section` = `Schedules` row is never a resource but the meeting-schedule button, shown under the top band in every open phase: `Link URL` is the portal, `Link label` the button text, `Body` the note under it. Without a `Link URL` only the note shows and the page says schedules come by email.
- Sections appear in every phase, in the order of their lowest `Order`. A row that only matters later stays unpublished until then.
- `Event Agenda` rows feed the key dates (at most four), the Next card and, on the Day of Action, the now and next rows; rows with no start time are deadlines under "Before you go". `Details` is not shown.
- Settings are not in the sheet: they are `settings` in `event.json`. An unknown key or a bad date there stops the build.
- Stop publication on missing or duplicated `Cancellations` (Email, Cancelled) or `Registrations` (Email, Canceled) tabs or columns, malformed checkboxes, checked rows without a usable address, provider errors, incomplete pagination, empty roster, more than 20% loss of distinct emails, or a registrant email in published content. The email guard covers both providers, including voided and canceled addresses, except the exact staff domain of `contactEmail`.
- Missing or malformed geographic enrichment columns and bad Event cells produce warnings. Warnings identify only public schema names, row numbers and fixed phrases.

## Operations

`day-of-action-update.yml` checks every five minutes starting at :03 and on demand. GitHub may delay or skip scheduled runs. Only changed data is committed. After a push, the workflow compares the published encrypted file with the commit. Check the failure issue if verification fails. Close that issue after fixing the cause. The sheet warnings issue updates and closes automatically.

- Configure `TICKET_TAILOR_API_KEY` (read issued tickets with customer data), `GOOGLE_SERVICE_ACCOUNT_B64` (base64 service account JSON with Viewer access), `DOA_SHEET_ID` and `DOA_BUILD_SECRET` (base64 of 32 random bytes) in the main-only environment. Never pass these to the browser.
- Ticket Tailor requests time out after 10 seconds. Retry network errors, HTTP 429 and 5xx at most twice within a 90-second total budget. A failed build leaves the last published grants in effect, including pending revocations. Fix the source or credentials, then use Run workflow and confirm publication.
- **Closing:** set `settings.dashboardCloses` in `event.json` and push. From that date the job publishes a closed file and the page clears what phones have saved.
- **Recovery:** reverting a `data.json` commit is undone on the next refresh, so fix the source or run `gh workflow disable` first. Use the `allow_shrink` input after a deliberate large cut.
- **Rotating keys:** disable the workflow before rotating the Google key and re-enable it after updating the secret. Changing `DOA_BUILD_SECRET` forces a full recompile and skips the shrink guard for that one run.
- **Next event:** copy the megasheet and clear old cancellations, registrations and `Event` rows; in `event.json` set the new Ticket Tailor occurrence ID in `ticketTailorEventId`, a new `event` id and salt, title and congress, and **clear `dashboardCloses`** or the new event publishes closed; point `DOA_SHEET_ID` at the new sheet and share it with the service account; then run once with `allow_shrink`. Nobody can unlock between the salt change and the end of that run.
- **Event id:** `event` is an opaque id, not a year. Use `YYYY-MM` (`2027-02`) and a salt that includes it. A phone that saved an earlier event's data drops it when the id changes.

## Roster of Congress

`docs/day-of-action/members.csv` is public and rebuilt by hand with `just doa-members`.

- **House:** the Clerk's members-elect file (`--sworn` uses the sitting-House file). Until the Clerk posts it, `house-2026.csv`, copied from the staff "Space in the 2026 Elections" sheet; a row with no name shows as "vacant or not yet listed".
- **Senate:** the `unitedstates/congress-legislators` dataset plus `senate-2026.csv` for seats decided in the last election. Those seats show "Listing not yet confirmed." until staff set their `status` to `confirmed`.
- `senate-2026.csv`, `house-2026.csv` and the special-election list in `fetch-members.mjs` are election-specific: redo them for an event that follows a later election.

## Tests

- Root-suite tests use only the synthetic fixture and inline samples. They must not import anything that needs this folder's `node_modules`, or read `members.csv` or `event.json`, which change on their own schedule and would fail the daily deploy.
- `app.js` has no unit tests. Verify changes in a browser at phone width against a fixture build: unlock, return visit, failed load with Retry, closed, and each timeline phase.
