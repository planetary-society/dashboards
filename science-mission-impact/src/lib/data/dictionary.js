import { CSV_HEADER, clpsCsv, missionsCsv } from '../mission/papers.js';
import { fullWindowText } from '../copy/window.js';

export const DATASET_NAME = 'Science Mission Impact: NASA Mission Costs, Publications and Citations';
export const CREATORS = ['A. H. D. Koeppel', 'C. Dreier'];
export const LICENSE = 'https://creativecommons.org/licenses/by/4.0/';
export const RIGHTS = 'The Planetary Society’s original dataset contributions are licensed under CC BY 4.0. Imported bibliographic metadata remains subject to its source terms; this license does not relicense third-party material.';

export function dataDictionary(site) {
	const header = (csv) => csv.split('\r\n')[0].split(',');
	const missionColumns = header(missionsCsv([]));
	const fields = {
		division: 'NASA science division slug. Use with mission to identify a mission–paper association.',
		mission: 'Upstream mission short title, used as the join key across CSV files. The manifest also supplies the site’s mission ID and page URLs.',
		name: 'Mission display name.',
		launch_year: 'Catalog launch year; blank when unknown.',
		type: 'Catalog mission type.',
		lcc: 'Reported prime-mission life-cycle cost, in millions of U.S. dollars before inflation adjustment. Includes documented partner contributions; excludes extended-mission spending.',
		adjusted_lcc: `Prime-mission life-cycle cost in millions of ${site.costBaseYear} U.S. dollars.`,
		status: 'Catalog mission status, including full or partial failures where recorded.',
		selection: 'Catalog selection strategy as exported.',
		formulation_start: 'Project formulation start date, or selection date for competed missions, YYYY-MM-DD when known.',
		launch_date: 'Catalog launch date, YYYY-MM-DD when known.',
		science_start: 'Catalog start of science operations, YYYY-MM-DD when known.',
		active_window_start: 'Exported start boundary of the mission-specific Active Mission Window, YYYY-MM-DD.',
		active_window_end: 'Exported end boundary of the mission-specific Active Mission Window, YYYY-MM-DD.',
		active_papers: 'Tracked publications in the Active Mission Window.',
		active_citations: `Citations from qualifying peer-reviewed articles to active-window publications during each paper’s publication year and the following ${site.fullPolicy.citationYears} calendar years.`,
		active_top10: 'Active-window top-10% publication credit within the division. Fractional credit accounts for ties and papers shared by missions.',
		active_top1: 'Active-window top-1% publication credit within the division. Fractional credit accounts for ties and papers shared by missions.',
		lifetime_papers: 'Every tracked publication associated with the mission as of the snapshot.',
		lifetime_citations: 'Citations from qualifying peer-reviewed articles through the snapshot date, summed across tracked papers in mission summaries and reported per paper in publication exports.',
		h_index: 'Lifetime h-index: the largest h for which h tracked papers each have at least h citations.',
		g_index: 'Lifetime g-index: the largest g for which the g most-cited tracked papers have at least g² citations in total.',
		url: 'Canonical active-window mission page URL.',
		bibcode: 'SciX/ADS publication identifier. Deduplicate by bibcode when counting distinct publications across missions.',
		doi: 'Primary DOI from SciX/ADS. Blank when the record has none.',
		year: 'Publication year from SciX/ADS; may differ from the year encoded in the bibcode.',
		pubdate: 'SciX/ADS publication date as a string. Zero month or day means unknown precision (for example 2003-01-00); do not parse as an ordinary ISO calendar date.',
		title: 'Publication title with source markup removed.',
		first_author: 'First author supplied by SciX/ADS, with source markup removed.',
		shared_by: 'Number of missions in the division associated with this publication in the lifetime cohort. This can differ from active-window sharing; it is not the denominator for reconstructing active-window high-impact credit.',
		scix_url: 'Direct link to the publication record in NASA Science Explorer.',
		curated: 'Publication JSON only: 1 for a paper added by human-reviewed curation rather than returned by the query; 0 for one the query returned.',
	};
	return {
		asOf: site.asOf,
		citationPolicy: site.citationPolicy,
		filterFingerprint: site.filterFingerprint,
		costBaseYear: site.costBaseYear,
		license: LICENSE,
		rights: RIGHTS,
		sourceTerms: site.attribution.adsTermsUrl,
		notes: [
			'All citation counts, rankings and indices use citations from confirmed refereed articles, excluding news and magazine sources and meeting abstracts. Each citing article counts once per cited paper. Counts include self-citations.',
			'Unresolved citations are excluded. Counts can understate qualifying citations and differ from unrestricted SciX totals. Changes in coverage can affect rankings and thresholds.',
			'CSV files use UTF-8, a header row, and comma-separated fields with standard CSV quoting. Row counts exclude the header.',
			'The all-publications file is a ZIP holding one CSV. Its manifest row count describes that CSV; its size and checksum describe the ZIP.',
			'Mission summaries have one row per mission. Publication exports have one row per mission and paper: a paper associated with two missions appears twice. Within a mission, bibcode identifies a publication.',
			'CLPS exports have one row per lander and paper, or one row with blank paper fields for a lander with no papers. The lander’s lifetime_papers repeats on each of its rows, so do not sum it; zero is measured no output and blank is unavailable.',
			'An empty CSV field or JSON null is missing, unavailable, outside the applicable window, or not measured; it is not zero. A numeric zero is recorded output or an explicitly assumed failure zero, as explained on the mission page.',
			'Compare citation ranks within a science division. Publication cultures differ; these measures do not rank the overall scientific value of different fields.',
			'Files at these URLs are replaced by later snapshots. The manifest version identifies the current export contents; these URLs are not a historical archive.'
		],
		scopes: {
			active: `${fullWindowText(site.fullPolicy, site.asOf)} Each paper’s citations cover its publication year and the following ${site.fullPolicy.citationYears} calendar years. Internal JSON uses “full” for this scope.`,
			lifetime: `All tracked publications and their qualifying citations through the ${site.asOf} snapshot. Lifetime counts favor older papers, so this scope has no top-10% or top-1% measure. Use the Active Mission Window for high-impact comparisons.`
		},
		schemas: {
			missions: missionColumns,
			allMissions: ['division', ...missionColumns],
			publications: CSV_HEADER,
			allPublications: ['division', 'mission', ...CSV_HEADER],
			clps: header(clpsCsv([]))
		},
		fields
	};
}
