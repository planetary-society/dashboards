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
- The top-level `lastUpdated` in `metadata.json` is the latest date across the three award files. The fiscal-year chart uses a separate, date-prefixed copy of its source CSV and displays that file's update date.
- `descoped.csv` is optional at runtime; the page must work without it.

## Change the cancellations map to a new Congress

- Stage the numbered geometry first. Keep the old file available. Science and cancellations share geometry, and each dashboard selects its own Congress.
- The sync writes Congress-numbered copies of all three district CSVs for the app and static bake. Keep previous copies available for cached releases. The unnumbered download links track the active release.
- The dashboard reads `congress` from `docs/data/cancellations/metadata.json`. For 119 it uses `119th_pop_district`, then `119th_recipient_district` if the work site is blank. Both contain full codes such as TX-08. A blank pair leaves the row off the map. The sync checks both columns against the selected boundaries in all three district files.
- Upstream `output/congress.json` identifies the unnumbered aliases only. It need not match the dashboard when numbered columns are available. Legacy files without numbered columns still require a matching marker, except for the unmarked 119 feed before the transition or unchanged afterward.
- Once the 120th Congress starts (January 3, 2027 at noon Eastern), run **Daily Dashboard Update** on `main` with the `congress` input set to `120`. Scheduled runs keep the selection in metadata. To roll back, select `119` while the corresponding columns and boundaries are available.

### Staged 120th boundaries

The asset uses the NASA spending impact generator's simplified, land-clipped `report_generator/geojson/us-districts-120.json` (input SHA-256 `63b3ebb77071e1f9a83a4522fde43a5c516912c861f35553d4f3dea987edccea`). Its source is the 2026 Census TIGER/Line release. All eight Missouri districts' land and water areas match the [corrected Census shapefile](https://www2.census.gov/geo/tiger/TIGER2026/CD/tl_2026_29_cd120.zip).

To reproduce the dashboard asset from the simplified file, retain the 119th map's coverage (50 states, DC, and Puerto Rico) and restore the Census delegate IDs before running the cleaner:

```sh
jq -c '.features |= map(select((.properties.STATEFP|tonumber) < 60 or .properties.STATEFP=="72") | .properties |= (.CD120FP = (if (.STATE=="DC" or .STATE=="PR") then "98" else .CDFP end) | .GEOID = (.STATEFP + .CD120FP)))' \
  ../nasa-spending-impact-generator/report_generator/geojson/us-districts-120.json > /tmp/districts-120.geojson
.venv/bin/python scripts/clean_census_geojson.py /tmp/districts-120.geojson /tmp/districts-120-clean.geojson
jq -c . /tmp/districts-120-clean.geojson > docs/data/120-us_congressional_districts.geojson
```
