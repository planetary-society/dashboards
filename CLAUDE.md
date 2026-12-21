# NASA Data Dashboards

The Planetary Society's NASA spending and contract dashboards: a static site at `dashboards.planetary.org`, served by GitHub Pages from `docs/`.

## Project guides: read before working in that area

| Area                                                                                                     | Guide                                                                |
| -------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Cancellations dashboard (`docs/cancellations/`), SEO bake, sitemap, daily data sync                      | [scripts/bake/CLAUDE.md](scripts/bake/CLAUDE.md)                     |
| Day of Action (`docs/day-of-action/`, its build and workflow): private data in a public repo             | [scripts/day-of-action/CLAUDE.md](scripts/day-of-action/CLAUDE.md)   |
| NASA Knowledge Generation Map (`docs/knowledge-map/`, `docs/data/knowledge-map/`, `data/knowledge-map/`) | [scripts/knowledge-map/CLAUDE.md](scripts/knowledge-map/CLAUDE.md)   |
| Institutional locations and unmatched citations                                                          | [Reference maintenance](data/reference/institutions/README.md)       |
| Science Mission Impact (`science-mission-impact/`, `docs/science-mission-impact/`)                       | [science-mission-impact/CLAUDE.md](science-mission-impact/CLAUDE.md) |

The guides live outside `docs/` because everything in `docs/` is published.

## Commands

```bash
just --list   # every recipe (bake, doa-*, smi-*)
just test     # root suite (node --test tests/*.test.mjs); gates the daily deploy
```

- Python: `uv sync --locked`, then `uv run`. Python only fetches and preprocesses data; it never serves the site.
- Use the `context7` MCP for current documentation on any external library.
- Use `gh` for GitHub.

## Deploy

- **Every push to `main` publishes `docs/`** through GitHub's own Pages branch build. Never add a deploy step to a workflow: the two collide ("in progress deployment").
- Three scheduled workflows push to `main`, so pull before pushing, and any workflow that pushes must retry after a rebase.
- The daily workflow runs `just test` before it commits, so the root tests must not read data that changes on its own schedule (`members.csv`, `event.json`, the sentiment manifest, the science CSVs).

## Architecture

- Vanilla JS ES modules with no build step. Libraries (D3, Grid.js, Bootstrap Icons) load from a CDN; the root `package.json` only declares `"type": "module"`, so keep the root dependency-free.
- Two folders have their own `package.json`: `science-mission-impact/` and `scripts/day-of-action/`. Nothing under the root `tests/` may import a module that needs their `node_modules`.
- Each dashboard is `docs/<name>/js/app.js`: a class with `async init()`, created on `DOMContentLoaded`.
- Before writing a helper, component or style, check `docs/shared/js/` (`utils.js`, `constants.js`, `components/`) and `docs/shared/css/` (`variables.css`, `components.css`).
- Parse CSV with `parseCSV()` from `utils.js` (it handles quoted commas), and add runtime data paths to `DATA_URLS` in `constants.js`.
- Districts are keyed by 4-digit GEOID (`"0637"` is CA-37): use `getGeoidFromDistrict()` and `STATE_FIPS_MAP`.
- `data/` is the dated source archive. A file is live only once it is copied to `docs/data/`.
- Generated, never hand-edit: `docs/sitemap.xml`, `docs/cancellations/districts/`, `docs/science-mission-impact/`, `docs/day-of-action/data.json`, `docs/data/knowledge-map/`, and the synced CSVs and `metadata.json` under `docs/data/cancellations/` and `docs/data/science/`. The guides say how to regenerate each.
- Preprocess new Census boundaries with `scripts/clean_census_geojson.py` and publish them as `docs/data/<congress>-us_congressional_districts.geojson`. Both maps join on the four-character `GEOID`. Each dashboard's metadata selects its Congress. The cancellations release procedure is in `scripts/bake/CLAUDE.md`.
