# First import using the dashboard location references

The December 17, 2026 import used mission schema 8 and stats schema 14.
Both dataset prefixes supplied the same ADS directory, SHA-256
`acd56ef54e4aa5de8bca169f652b1a6c2aa00f3d55057a492e11c0ef762cffcc`.

## Same-source comparison

Running the previous and new packagers against those inputs produced identical
bytes for all 153 mission paper tables, including previews. The fixed analysis
contains 149,488 unique papers and 5,844,127 citations worldwide. The map
includes 68,240 distinct papers and 3,662,491 citations. The browser loads
district and mission records on demand.

## Change from the prior map

The earlier map used a different release and attribution method. These figures
compare snapshots. They cannot isolate the effect of the new rules.

| Measure, 50 states only                  | December 14 | December 17 |
| ---------------------------------------- | ----------: | ----------: |
| Papers in at least one voting district   |      80,031 |      68,240 |
| Distinct paper and district pairs        |     216,736 |     165,872 |
| Districts with at least one mapped paper |         411 |         275 |

Of the previous pairs, 51,231 are absent and 367 new pairs appear. A total of
11,854 papers lost their last district and 63 gained their first. The map's
generated data fell from 70,168,699 to 56,642,539 bytes uncompressed. Coverage
changes account for part of the reduction.

The initial crosswalk has 721 ADS IDs assigned to IPEDS campuses, 32 assigned
to facilities, 18 exclusions and 9 unresolved decisions. The report lists
493 additional U.S. IDs needing review. Separately, 20,847 papers have no
matched reporting institution. Review counts overlap and cannot be added.

The corrections table starts with one rejected attribution and one disputed
byline, plus 3,739 conservative holds carried forward by paper, district and
original ADS ID. The historic archive distinguished unknown from rejected
author links. Both categories suppress names when a new site match would
otherwise restore them. The holds do not independently establish that any
particular ADS name is incorrect. For 886 mapped papers, no local names
were published at any site.

The source runs reported uncommitted changes, differing revisions across
the latest dataset, and unresolved citation pairs. See the committed
[refresh report](../../../science-mission-impact/src/lib/data/generated/refresh-report.md)
for the revision and coverage details for the current import.
