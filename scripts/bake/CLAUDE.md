# Cancellations Dashboard and SEO Bake

Covers `docs/cancellations/` (the dashboard), `scripts/bake-seo.mjs` with its helpers in this folder, and `daily-dashboard-update.yml` (the daily data sync).

## Dashboard

- `docs/cancellations/js/app.js` owns the DOM. Copy and derivations live in pure sibling modules (`panel-views.js`, `terminations.js`, `doge-claims.js`, `fy-awards.js`), which the tests and the bake import.
- Change copy in those modules, never in baked output or in `templates.mjs`, then run `just bake`.

## Bake

- `just bake` writes three things: the `<!-- bake:* -->` blocks in `docs/cancellations/index.html`, `docs/cancellations/districts/` (deleted and rebuilt every run) and `docs/sitemap.xml`. Never hand-edit any of them.
- Output must be byte-identical on a no-change day: take every date from `metadata.json`, never from "today".
- The bake throws on any problem (a missing marker, malformed metadata) so the daily job fails instead of deploying a degraded page. Keep it that way.
- The sitemap also lists the Science Mission Impact pages: division slugs from `science-mission-impact/smi.config.json`, mission ids from `science-mission-impact/src/lib/data/generated/index.json`. A page missing from the committed build is left out with a warning.

## Daily data sync

- `daily-dashboard-update.yml` pulls the CSVs named in its `DATA_FILES` env from `output/` in `planetary-society/nasa-cancellations-tracking` into `docs/data/cancellations/`, rewrites `metadata.json`, runs `just test` and the bake, then commits. A failed test or bake means no commit, so the site stays on the previous build.
- To sync another upstream CSV, add its name to `DATA_FILES`.
- The top-level `lastUpdated` in `metadata.json` is the date the page states. It is the max over `terminations` and `doge_claims` only, so the page never claims newer award data than it has.
- `descoped.csv` is optional at runtime; the page must work without it.
