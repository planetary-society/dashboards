/** Join the lifetime records before their bylines and original ADS IDs are discarded. */
import { gzipSync } from 'node:zlib';
import { hash, membershipHash, parseDirectory, placementInputs, resolveAffiliation } from '../../../scripts/knowledge-map/references.mjs';
import { directorySnapshot } from './source.mjs';
import { PackagingError } from './invariants.mjs';
import { byText } from './util.mjs';

export function placementCollector(rawDir, refs) {
	const directories = new Map();
	const papers = new Map();
	const missions = new Map();
	const pending = new Map();
	const omitted = new Map();
	let missing = 0;

	function directoryFor(id, corpus, companion) {
		const digest = companion.directory?.sha256;
		if (!digest || digest !== corpus.institutions?.directory?.sha256) {
			throw new PackagingError(`${id}: inconsistent institution directory fingerprints`);
		}
		if (!directories.has(digest)) {
			const rows = parseDirectory(directorySnapshot(rawDir, digest).toString('utf8'));
			for (const row of rows.values()) {
				if (!row.institution_id || (row.country !== 'US' && !refs.decisions.has(row.aff_id))) continue;
				Object.assign(row, resolveAffiliation(row, refs));
			}
			directories.set(digest, rows);
		}
		return directories.get(digest);
	}

	/** The directory's own location for a row, as one record the grid can share. Inherited parent locations do not count. */
	function ownPoint(row) {
		if (row.point === undefined) {
			const [latitude, longitude] = [row.latitude, row.longitude].map(value => (value ? Number(value) : NaN));
			row.point = row.location_method === 'own_ror' && Number.isFinite(latitude) && Number.isFinite(longitude)
				? { id: row.aff_id, name: row.name, country: row.country, latitude, longitude }
				: null;
		}
		return row.point;
	}

	function review(row, id, code) {
		if (row.omitted) {
			omitted.set(row.aff_id, row.omitted);
			return;
		}
		if (!row.review) return;
		let entry = pending.get(row.aff_id);
		if (!entry) {
			entry = { row, papers: new Set(), missions: new Set() };
			pending.set(row.aff_id, entry);
		}
		entry.papers.add(code);
		entry.missions.add(id);
	}

	function collect(id, corpus, companion, records, institutions, districtScope) {
		const directory = directoryFor(id, corpus, companion);
		const codes = new Set();
		const resolved = new Map();
		for (const record of records) {
			const { bibcode: code, aff_id: ids, author } = record;
			if (!code || codes.has(code)) throw new PackagingError(`${id}: duplicate or missing bibcode ${code}`);
			codes.add(code);
			if (ids != null && !Array.isArray(ids)) throw new PackagingError(`${code}: invalid ADS affiliations`);
			const aligned = Array.isArray(author) && author.length === ids?.length;
			const sites = new Map();
			const grid = new Set();
			const parents = new Set();
			for (const [position, token] of (ids ?? []).entries()) {
				for (const key of String(token).match(/A\d{5}/g) ?? []) {
					const row = directory.get(key);
					if (!row?.institution_id) continue; // Includes fellowship and other non-site roles.
					parents.add(row.institution_id);
					const correction = refs.corrections.get(code + '/' + key);
					if (correction?.action === 'exclude') continue;
					if (districtScope) review(row, id, code);
					if (!row.site) {
						// Only the broad world grid uses approximate ROR city locations.
						if (row.omitted) {
							// A reviewed U.S. row with no district still has a city: its own registry point, never a parent's.
							const point = ownPoint(row);
							if (point) {
								if (row.aff_id !== row.institution_id) institutions.set(row.aff_id, point);
								grid.add(row.aff_id);
							}
						} else if (!row.review && row.country !== 'US' && institutions.get(row.institution_id)?.country !== 'US') {
							grid.add(row.institution_id);
						}
						continue;
					}
					const site = row.site;
					grid.add(site.id);
					institutions.set(site.id, site);
					if (!districtScope) continue;
					if (!sites.has(site)) sites.set(site, new Map());
					if (aligned && author[position]?.trim() && correction?.action !== 'withhold') {
						sites.get(site).set(position, author[position]);
					}
				}
			}
			const reported = record.institution_ids ?? [];
			if (parents.size !== reported.length || reported.some(key => !parents.has(key) || !institutions.has(key))) {
				throw new PackagingError(`${id}/${code}: ADS directory disagrees with institution_ids`);
			}
			resolved.set(code, [...grid]);
			if (!districtScope) continue;
			const total = record.author_count ?? author?.length ?? null;
			const signature = hash(JSON.stringify([ids, author, total, [...grid]]));
			const previous = papers.get(code);
			if (previous) {
				if (signature !== previous.signature) throw new PackagingError(`${code}: conflicting shared affiliations or bylines`);
				continue;
			}
			if (!parents.size) missing++;
			// Sites only: the map build looks up each site's district, so new boundaries need no repackaging
			const places = [...sites].map(([site, names]) => [site.id, names.size ? [...names] : null]);
			papers.set(code, { signature, line: JSON.stringify(places.length ? [code, total, places] : [code]) });
		}
		if (districtScope) missions.set(id, codes);
		return resolved;
	}

	function report() {
		const rows = [...pending.values()].map(({ row, papers, missions }) =>
			[row.aff_id, row.name, row.city || 'Unknown', row.institution_id, papers.size, missions.size, row.review]);
		rows.sort((a, b) => b[4] - a[4] || byText(a[0], b[0]));
		return { rows, missing, reviewed: omitted.size };
	}

	function snapshot(asOf) {
		const header = {
			version: 3, asOf, papersWithoutAffiliations: missing,
			membership: membershipHash(missions), directories: [...directories.keys()].sort(),
			references: placementInputs(refs)
		};
		const lines = [...papers.keys()].sort().map(code => papers.get(code).line);
		return gzipSync([JSON.stringify(header), ...lines, ''].join('\n'), { level: 6 });
	}
	return { collect, report, snapshot };
}
