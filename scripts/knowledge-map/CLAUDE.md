# NASA Knowledge Generation Map

Covers `docs/knowledge-map/` (the dashboard), `docs/data/knowledge-map/` (its data), `data/knowledge-map/` (author locations) and this folder. The map shows papers, citations and related measures of NASA science mission research by 120th Congress district, for every mission together or one at a time. Each district's panel lists its top three institutions and its five most-cited papers, weighted by field. The panel also links to a bibliography of every paper with an author in the district: every mission's, or the chosen mission's.

## Review it locally

```bash
npm run serve        # or: just serve
```

Then open <http://localhost:8000/knowledge-map/>. Nothing needs installing. Opening `index.html` as a file does not work, because browsers block its modules and data.

## Files

| File                      | Holds                                                                                                                                         |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `js/app.js`               | Loading, tabs, routes, and the _view_ (every mission or one) that the map, boxes, sidebar and table all read                                  |
| `js/knowledge-data.js`    | The measures and every count. Pure: the page, the build and the tests share it                                                                |
| `js/metric-map.js`        | The shared `ChoroplethMap`, with a measure and color steps that can change                                                                    |
| `js/district-explorer.js` | "By Congressional District": the shared `StateSelector` over a table of districts (the Cancellations Tracker's style), and the district panel |
| `js/mission-explorer.js`  | "By Mission": the mission menu and panel                                                                                                      |
| `js/papers-page.js`       | A district's bibliography (every mission's papers, or one's), a page of its own that the panel opens in a new tab; 200 papers at a time       |
| `js/paper-markup.js`      | A paper's local authors, as the panel and the bibliography both show them                                                                     |
| `js/knowledge-table.js`   | The shared `DataTable`, with plain phone labels for headings written as markup (N<sub>50</sub>)                                               |
| `css/knowledge-map.css`   | Only what the shared styles lack                                                                                                              |

Routes: `#maps`, `#data`, `#about`, `#MD-04`, `#mission/kepler`, `#mission/kepler/MD-04`, and the bibliography, `#districts/MD-04` (every mission) or `#mission/kepler/districts/MD-04`, which replaces the page tabs as a district page does in the Cancellations Tracker.

The shared components are extended, not edited.

## Data

**Science Mission Impact is the source of every paper, title, citation, mission and division cutoff.** The only thing added here is where the authors worked.

| What changes                                                            | What happens                                                                                |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Science Mission Impact is synced (`just smi-refresh`, `just smi-build`) | `sync-to-docs.mjs` runs `build-data.mjs`, so this map changes in the same commit            |
| Its data reach `main` another way, such as a merge                      | `.github/workflows/knowledge-map-update.yml` rebuilds and commits                           |
| A mission is chosen on the page                                         | The page loads that mission's papers from `docs/science-mission-impact/data/papers/` itself |
| A district's bibliography opens, with no mission chosen                 | The page loads `districts/<GEOID>.json` and `citations.json`, both written by the build     |
| New papers appear whose authors were never located                      | They remain in worldwide totals. The refresh report lists unmatched affiliations            |

- `just km-data` rebuilds by hand. The output depends only on the input, so a second run changes nothing. Never edit `docs/data/knowledge-map/`.
- `districts/` (about 50 MB, one paper a line) holds no citations: they are in `citations.json` (2 MB), so an ordinary refresh rewrites that one file. A district file changes only when its papers, their titles or missions, or where their authors worked change.
- The build stops if Science Mission Impact's files have different as-of dates, a division has no cutoff, or an author is placed outside the boundary file.
- `metadata.json` names the Congress, which picks the boundaries and both district files, as on the other maps. It comes from the institutional references, not the author locations, so new boundaries need `just km-locate` and `just km-data` but no repackaging.

### Locating authors

Follow the [institutional location workflow](../../data/reference/institutions/README.md) during citations imports. The Science Mission Impact packager produces the placement archive. The map builds offline from the checked-in references, archive and published papers.

### Rules to keep

- Field weight is citations ÷ the division's lifetime c50. A paper from several divisions uses the highest c50, both in the ranking and in N50. With a mission chosen, its measures use its own division's cutoffs.
- Match authors by their positions on the byline. A verified site with uncertain names uses `null`. A rejected affiliation gives no district credit. The map covers the 435 voting districts and Washington, D.C. (GEOID `1198`, shown as "DC"), through `isMappedArea()`. D.C. never counts toward "N of 435" (`isVotingDistrict()`). Puerto Rico and the other territories are left out.
- Some authors print a home address. The source never passes a street address on; keep it that way.
- Keep the page's About tab in step with all of this.

## Before launch

The page is complete but nothing links to it. To launch:

1. Add a card to `docs/index.html` (preview image: `docs/img/tps-knowledge-map-preview.png`) and a link in the other pages' footers.
2. Add `{ path: '/knowledge-map/', priority: '0.9', dated: false }` beside `/nasa-science/` in `scripts/bake/templates.mjs`, then run `just bake`.
