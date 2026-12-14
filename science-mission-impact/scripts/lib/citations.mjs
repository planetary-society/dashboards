import { assertDivisionTotals, PackagingError } from './invariants.mjs';
import { missionCitations } from './measures.mjs';
import { windowCitingYears } from './series.mjs';
import { byText, sum } from './util.mjs';

/** Only eligible papers may enter the measures. Missing counts are never measured zeros. */
export function refereedCount(row, label, key = 'refereed_citations') {
	const count = row[key];
	if (!Number.isSafeInteger(count) || count < 0) {
		throw new PackagingError(`${[label, row.mission].filter(Boolean).join('/')} ${row.bibcode}: invalid ${key} (${count})`);
	}
	return count;
}

/** Each eligible target has an explicit list of distinct canonical citers, even at zero. */
export function assertCitingList(map, row, label, key = 'refereed_citations') {
	const count = refereedCount(row, label, key);
	const list = map[row.bibcode];
	const distinct = Array.isArray(list) ? new Set(list).size : null;
	if (distinct === null || list.length !== count || distinct !== count ||
		list.some((code) => typeof code !== 'string' || !/^\d{4}/.test(code))) {
		throw new PackagingError(`${label}/${row.bibcode}: expected ${count} distinct dated citers for ${key}, got ${distinct === null ? 'no list' : `${list.length} (${distinct} distinct)`}`);
	}
}

/** Match upstream analysis_population: greatest count, then casefolded title/name.
 * A union invents a different snapshot. Never merge conflicting histories.
 */
export function citationRepresentatives(sources, expectedCounts) {
	const selected = new Map();
	for (const { name, records, citations } of sources) {
		for (const record of records) {
			const bibcode = record.bibcode;
			if (!expectedCounts.has(bibcode)) continue;
			assertCitingList(citations, record, name);
			const candidate = { name, count: record.refereed_citations, list: citations[bibcode] };
			const prior = selected.get(bibcode);
			if (!prior || candidate.count > prior.count || (candidate.count === prior.count &&
				(byText(name.toLowerCase(), prior.name.toLowerCase()) || byText(name, prior.name)) > 0)) {
				selected.set(bibcode, candidate);
			}
		}
	}
	const errors = [];
	const lists = new Map();
	for (const [bibcode, expected] of expectedCounts) {
		const source = selected.get(bibcode);
		if (!source || source.count !== expected) {
			errors.push(`${bibcode} (${source?.name ?? 'missing record'}): statistics=${expected}, record=${source?.count ?? 'missing'}`);
		} else {
			lists.set(bibcode, source.list);
		}
	}
	if (errors.length) throw new PackagingError(`Citation histories do not reconcile for ${errors.length} paper(s):\n  ${errors.join('\n  ')}\nRepair the upstream records/citation companions and re-export this dataset; no citation counts were adjusted.`);
	return lists;
}

/** A mission counts each of its papers. The division counts a shared paper once. */
export function assertScopeCitations({ slug, scope, grouped, summary, years, resolved, lists }) {
	const windowed = scope !== 'lifetime';
	const distinct = new Map();
	for (const { shortTitle, statsMission } of resolved) {
		const rows = grouped.get(shortTitle) ?? [];
		let total = 0;
		for (const row of rows) {
			const list = lists.get(row.bibcode);
			if (!list || list.length !== row.citations) {
				throw new PackagingError(`${shortTitle}/${row.bibcode}: inconsistent lifetime citations in ${scope}`);
			}
			const count = windowed ? row.window_citations : row.citations;
			if (windowed && !distinct.has(row.bibcode)) {
				distinct.set(row.bibcode, Array.from(windowCitingYears(list, Number(row.year), years)).length);
			}
			if (windowed && distinct.get(row.bibcode) !== count) {
				throw new PackagingError(`${shortTitle}/${row.bibcode}: inconsistent ${scope} refereed citations`);
			}
			total += count;
		}
		const expected = missionCitations(statsMission, scope);
		if (expected === null && !rows.length) continue;
		if (total !== expected) {
			throw new PackagingError(`${shortTitle} (${scope}): paper rows total ${total} refereed citations, statistics report ${expected}`);
		}
	}
	// The lifetime pool is already verified before selecting the representative histories.
	if (windowed) assertDivisionTotals({
		slug: `${slug}/${scope}`, packagedPapers: distinct.size,
		packagedCitations: sum(distinct.values()), summary
	});
}

/** Classification can be incomplete, but every counted citation must appear in the timeline. */
export function citationCoverage({ expected, observed }) {
	if (![expected, observed].every((n) => Number.isSafeInteger(n) && n >= 0)) {
		throw new PackagingError(`Citation history requires nonnegative integer totals: expected=${expected}, observed=${observed}`);
	}
	if (observed !== expected) {
		throw new PackagingError(`Citation history: ${observed} dated edges vs ${expected} refereed citations. Repair upstream citation companions.`);
	}
	return { status: 'complete', expected, observed, missing: 0 };
}
