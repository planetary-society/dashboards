/**
 * Accumulation series: publications per calendar year, citations by citing
 * year, and the two window series (papers per month since science start,
 * citations by calendar-year offset).
 *
 * Citing-bibcode lists are read here and never leave: only yearly aggregates
 * are returned.
 */

import { PackagingError } from './invariants.mjs';
import { parseYearMonth } from './util.mjs';

/**
 * Fold a year -> count map so that nothing sits past the as-of year (the
 * as-of year is the only partial year in the data).
 */
export function foldYears(counts, asOfYear) {
	const out = new Map();
	for (const [rawYear, count] of counts) {
		const year = Number(rawYear);
		if (!Number.isFinite(year)) continue;
		const bucket = year > asOfYear ? asOfYear : year;
		out.set(bucket, (out.get(bucket) ?? 0) + count);
	}
	return out;
}

/**
 * Turn `publications_by_year` (missions: `[{year,total,refereed}]`) or
 * `papers_by_year` (divisions: `{ "1990": 3, ... }`) into a year -> count Map.
 * Mission counts use refereed papers to match the statistics and paper tables.
 */
export function papersByYearMap(source) {
	const out = new Map();
	if (Array.isArray(source)) {
		for (const row of source) {
			const year = Number(row?.year);
			if (!Number.isFinite(year)) continue;
			const count = Number(row?.refereed ?? row?.total ?? 0);
			if (!Number.isFinite(count)) continue;
			out.set(year, (out.get(year) ?? 0) + count);
		}
	} else if (source && typeof source === 'object') {
		for (const [key, value] of Object.entries(source)) {
			const year = Number(key);
			const count = Number(value);
			if (!Number.isFinite(year) || !Number.isFinite(count)) continue;
			out.set(year, (out.get(year) ?? 0) + count);
		}
	}
	return out;
}

/** A citing bibcode's year (its first four characters); null when it has none. */
function citingYear(bibcode) {
	if (typeof bibcode !== 'string' || bibcode.length < 4) return null;
	const year = Number.parseInt(bibcode.slice(0, 4), 10);
	return Number.isFinite(year) ? year : null;
}

/**
 * Add one mission's citing years into every sink, in a single pass over the
 * citation map. A mission's citation list is the largest object the packager
 * reads, and it feeds two accumulators at once (the mission's own series and
 * its division's de-duplicated one), so it is walked once rather than twice.
 *
 * @param {object} args
 * @param {Record<string,string[]>} args.citations cited bibcode -> citing bibcodes
 * @param {Map<string, number|null>} args.paperYears the bibcodes that count, and
 *   the publication year of each; a cited bibcode outside this map is skipped,
 *   which is how "restricted to the bibcodes in the stats papers.json" is applied
 * @param {number} args.asOfYear years beyond this fold into it
 * @param {{into: Map<number, number>, seen?: Set<string>}[]} args.sinks one entry
 *   per accumulator. `seen` holds the cited bibcodes that sink has already
 *   counted; pass one Set across a division's missions so a shared paper is
 *   counted once. A sink without one counts every cited paper it is given.
 * @param {Map<string, string[]>} [args.overrides] rebuilt citing lists, used
 *   in place of this mission's own copy
 * @returns {number[]} citation edges counted into each sink, in `sinks` order
 */
export function accumulateCitationYears({ citations, paperYears, asOfYear, sinks, overrides }) {
	const edges = new Array(sinks.length).fill(0);
	if (!citations || typeof citations !== 'object') return edges;
	const wanted = [];
	for (const cited in citations) {
		if (!paperYears.has(cited)) continue;
		// Claim the paper for each sink first: a cited bibcode whose citing value
		// is unusable is still spent, exactly as when each sink had its own pass.
		wanted.length = 0;
		for (let i = 0; i < sinks.length; i += 1) {
			const { seen } = sinks[i];
			if (seen) {
				if (seen.has(cited)) continue;
				seen.add(cited);
			}
			wanted.push(i);
		}
		if (wanted.length === 0) continue;
		const citing = overrides?.get(cited) ?? citations[cited];
		if (!Array.isArray(citing)) continue;
		const paperYear = paperYears.get(cited);
		for (const bibcode of citing) {
			let year = citingYear(bibcode);
			if (year == null) continue;
			// A citing paper cannot predate the paper it cites; ADS bibcode years
			// occasionally say otherwise (preprint vs journal year), so clamp up.
			if (paperYear !== null && paperYear !== undefined && year < paperYear) year = paperYear;
			if (year > asOfYear) year = asOfYear;
			for (const i of wanted) {
				const { into } = sinks[i];
				into.set(year, (into.get(year) ?? 0) + 1);
				edges[i] += 1;
			}
		}
	}
	return edges;
}

/**
 * Default to the first year with data through the snapshot. For one active mission,
 * use its publication start through the last eligible citing year, including quiet years.
 * Returns null when there is no data at all.
 */
export function buildLifetimeSeries({ papers, citations, asOfYear, missionBounds }) {
	const foldedPapers = foldYears(papers, asOfYear);
	const foldedCitations = foldYears(citations, asOfYear);
	const allYears = [...foldedPapers.keys(), ...foldedCitations.keys()];
	if (allYears.length === 0) return null;
	const firstYear = missionBounds ? Number(missionBounds.start.slice(0, 4)) : Math.min(...allYears);
	// citationBuckets already accounts for the exclusive publication end and citation policy.
	const lastYear = missionBounds ? Math.min(asOfYear, firstYear + missionBounds.citationBuckets - 1) : asOfYear;
	if (missionBounds && allYears.some((year) => year < firstYear || year > lastYear)) {
		throw new PackagingError(`Active mission timeline has data outside its ${firstYear}–${lastYear} window`);
	}
	const years = [];
	const papersOut = [];
	const citationsOut = [];
	for (let year = firstYear; year <= lastYear; year += 1) {
		years.push(year);
		papersOut.push(foldedPapers.get(year) ?? 0);
		citationsOut.push(foldedCitations.get(year) ?? 0);
	}
	return {
		years,
		papers: papersOut,
		citations: citationsOut,
		partialFromYear: asOfYear >= firstYear && asOfYear <= lastYear ? asOfYear : null
	};
}

/**
 * A windowed scope's by-year series: each paper once (a shared paper is one row per mission),
 * binned by publication year, its citations counted from that year through `citationYears`
 * calendar years after, the scope's own rule. Unlike the lifetime series, a citing year before the
 * paper's is dropped, not clamped up: upstream's WindowedPublication counts Y <= year <= Y + C only.
 * Years past the as-of year fold into it in buildLifetimeSeries.
 *
 * @param {object} args
 * @param {{bibcode: string, year: number|string}[]} args.rows the scope's paper rows
 * @param {Map<string, string[]>} args.citations bibcode -> its representative citing list
 * @param {number} args.citationYears calendar years after publication that still count
 * @param {number} args.asOfYear
 * @param {Map<number, number>} [args.laterPapers] year -> papers counted with no citations (papersPastCeiling)
 * @param {{start: string, citationBuckets: number}} [args.missionBounds] active mission axis, omitted for a division
 * @returns {{series: object|null, edges: number}} the series, and the citations counted into it
 */
export function buildWindowSeries({ rows, citations, citationYears, asOfYear, laterPapers = new Map(), missionBounds }) {
	const papers = new Map(laterPapers);
	const cites = new Map();
	const seen = new Set();
	let edges = 0;
	for (const { bibcode, year: rawYear } of rows) {
		if (seen.has(bibcode)) continue;
		seen.add(bibcode);
		const year = Number(rawYear);
		if (!Number.isFinite(year)) continue;
		papers.set(year, (papers.get(year) ?? 0) + 1);
		for (const y of windowCitingYears(citations.get(bibcode) ?? [], year, citationYears)) {
			cites.set(y, (cites.get(y) ?? 0) + 1);
			edges += 1;
		}
	}
	return { series: buildLifetimeSeries({ papers, citations: cites, asOfYear, missionBounds }), edges };
}

/** The same inclusive exposure window for the timeline and the per-paper audit. */
export function* windowCitingYears(list, year, citationYears) {
	for (const code of list) {
		const y = citingYear(code);
		if (y !== null && y >= year && y <= year + citationYears) yield y;
	}
}

/**
 * Papers a full-mission window cut at the maturity ceiling would hold uncut, for the by-year chart
 * only: each mission's papers dated from its cut (`from`) to its natural end, and before `until`,
 * each paper once. The natural end is upstream's publication_end: the first of the month after
 * mission end + `postEndYears`, open while the mission operates (no end date). Their citation
 * windows have not closed, so they carry no citations and stay out of every statistic.
 *
 * @param {{records: {bibcode: string, date?: string}[], from: string, missionEnd: string|null}[]} spans
 * @param {number} postEndYears
 * @param {string} until exclusive YYYY-MM-DD
 * @returns {Map<number, number>} year -> papers
 */
export function papersPastCeiling(spans, postEndYears, until) {
	const seen = new Set();
	const out = new Map();
	for (const { records, from, missionEnd } of spans) {
		let stop = until;
		if (missionEnd) {
			const [y, m] = missionEnd.split('-').map(Number);
			const next = (y + postEndYears) * 12 + m; // the month after the end month, as months since year 0
			const end = `${Math.floor(next / 12)}-${String((next % 12) + 1).padStart(2, '0')}-01`;
			if (end < stop) stop = end;
		}
		for (const { bibcode, date } of records) {
			const day = date?.slice(0, 10);
			// upstream's start <= date < end, on ADS's normalized `date`; an undated record is out
			if (!(day >= from && day < stop) || seen.has(bibcode)) continue;
			seen.add(bibcode);
			const year = Number(day.slice(0, 4));
			out.set(year, (out.get(year) ?? 0) + 1);
		}
	}
	return out;
}

/**
 * Month offset of a publication date from the window's science start, by plain
 * calendar months (the raw dates are month-precision, so day arithmetic would
 * invent precision the data does not have). Null when either date is unusable.
 */
export function monthOffset(dateValue, startDate) {
	const date = parseYearMonth(dateValue);
	const start = parseYearMonth(startDate);
	if (!date || !start) return null;
	return (date.y - start.y) * 12 + (date.m - start.m);
}


