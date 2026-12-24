# Institutional locations

The dashboard owns both reference lists. They describe physical campuses and
facilities in the 50 states. They never determine which papers enter a mission's
worldwide totals. The location of a campus is a proxy for work reported in an
affiliation. It does not identify a particular building or a researcher's home.

See the [first import comparison](migration.md) for the origin of author holds
and the [December 17 review](review-2026-12-17.md) for coverage changes and
pending evidence. The facility sources include [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright).

## During each citations refresh

1. Run `just smi-check` then `just smi-data`. Review **Unmatched U.S. affiliations**
   in [the refresh report](../../../science-mission-impact/src/lib/data/generated/refresh-report.md).
   Compare ADS and registry-only IDs with the previous revision. Prioritize new IDs, changed identities,
   and large paper counts. Counts overlap across IDs. A repeat entry can remain
   unmatched until there is better evidence.
2. Check the specific organization against the institution's campus or facility
   information. A reporting parent, inherited city, ZIP code, headquarters or
   name similarity alone cannot locate a branch. A scientific collaboration or
   a system with several campuses can span districts.
   Two rules settle most multi-site cases. Place an affiliation where the
   research is done, such as the offices where its scientists work, even when
   its instruments are elsewhere (McDonald Observatory is Austin, not Fort Davis).
   If every plausible site falls in one district, assign that district.
3. Reuse a site when possible. For a missing facility, add a stable key, name,
   city, state, latitude, longitude and evidence URL to `facilities.csv`.
   Use an institutional point and keep private addresses out of all files.
   Never refresh the list wholesale from a spending cache.
4. Update `ads-crosswalk.csv` using the organization's directory key
   (`A12345` or `ror:<suffix>`). Copy its exact name, reporting parent
   (`institution_id`) and country. Schema 9 omits ADS cities. Keep the city
   as a hint for ADS rows. For registry-only keys use the country and city
   from the pinned ROR release. A city change reopens those keys. Choose
   `ipeds` with the campus UNITID or `facility` with the facility key.
   Use `unresolved` for reviewed ambiguities and `excluded` for ineligible
   locations, with an empty site and a reason. Identity changes reopen review.
   A missing or ambiguous match contributes no U.S. point.
5. For a paper-specific error, use `affiliation-corrections.csv` keyed by
   bibcode and organization key. Use `exclude` to reject that affiliation.
   Use `withhold` when the site is supported but naming the local authors
   would be unreliable. Record the evidence and leave other affiliations intact.
6. Rebuild district points with `just km-locate` only if the site inventory,
   coordinates, or boundaries changed. After crosswalk or correction edits, rerun `just smi-data`, review the report and
   run `just smi-test`, `just smi-build`, `(cd science-mission-impact && npm run check:site)`,
   `just bake` and `just test`. Include references, the placement archive and
   both dashboards' generated files together.

## Sources and reproducibility

- `ipeds/hd2023.csv` is the supplied NCES IPEDS 2023 directory. The original
  Windows-1252 file was normalized to UTF-8 and LF. Both hashes are in
  `manifest.json`. For another release keep the year in its filename, update
  the manifest and verify the referenced campuses. Ignore historic district codes.
- The initial 26 facility points came from a one-time selection of
  `facility_locations.csv` in nasa-spending-impact-generator. The manifest
  records the seed revision and checksum. The source column records the row or
  supporting URLs. All future maintenance happens here.
- The initial crosswalk includes name and city matches, campus departments,
  named sites and explicit omissions. These are working assignments, with
  differing levels of evidence. Check affected rows against primary sources
  when correcting them. The initial “Legacy district author withheld” entries
  conservatively preserve missing or disputed author links from the old map
  for matching papers and districts. Each hold needs separate evidence to lift.
- `just km-locate /path/to/tl_2026_us_cd120.geojson` uses the full Census
  TIGER/Line geography pinned in the manifest. The file is in the folder that
  `CURRENT_DISTRICTS_GEOJSON_DIR` names in the repository's `.env`. Each point must fall strictly
  inside one voting district. A boundary tie or no match yields a null district.
  For a new Congress or a redrawn state, update the manifest, full boundary
  hash and shared display GeoJSON together, run `just km-locate`, then
  `just km-data`. No repackaging is needed, because the placement archive
  names sites and not districts. The simplified web outlines are for display.
- Each citations prefix supplies `institutions/<sha256>.csv`, pinned by the
  mission and institutions companion. Match every schema 9 `affiliations`
  entry by `organization_id` and verify its reporting institution. This
  includes OpenAlex matches with no raw ADS tokens. Only an eligible, non-null
  byline position can supply a local name. A paper can still earn credit at a
  verified site without named authors. Only fixed lifetime papers enter
  district counts. Preview missions remain separate.
- The world map can use an organization's own approximate city from
  [ROR v2.15](https://zenodo.org/records/23500708), including U.S. organizations
  awaiting site review. International departments without their own location
  can use a reporting institution's city in the same country. Registry points
  never appear on the U.S. grid or assign districts. To change releases, run
  `uv run python scripts/knowledge-map/ror-locations.py /path/to/RELEASE-ror-data.zip`
  on the public archive named by the companion. The script extracts single-city
  locations and prints the count, archive SHA-256 and compressed table SHA-256.
  Check the archive hash against the export and update both pins in
  `manifest.json`. Packaging verifies both pins offline.
- The packager writes `data/knowledge-map/paper-places.jsonl.gz` with a v3
  header and one row per distinct paper, including unmapped papers. A row
  lists site keys, never districts. Local authors retain zero-based byline
  positions. The map validates membership, release date and the crosswalk and
  corrections hashes before replacing its output, then looks up each site's
  district. A crosswalk or correction edit needs `just smi-data`. New
  coordinates or boundaries need only `just km-locate` and `just km-data`.
  `just km-data` rebuilds that output offline using Node and this repo alone.
