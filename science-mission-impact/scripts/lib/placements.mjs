/** Join the lifetime records before their bylines and organization IDs are discarded. */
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
		if (!digest || digest !== corpus.institutions?.directory?.sha256 || companion.directory.ror_sha256 !== corpus.institutions.directory.ror_sha256) {
			throw new PackagingError(`${id}: inconsistent institution directory fingerprints`);
		}
		const points = refs.rorLocations(companion.directory.ror_sha256);
		if (!directories.has(digest)) {
			const rows = parseDirectory(directorySnapshot(rawDir, digest).toString('utf8'));
			for (const row of rows.values()) {
				const location = points.get(row.ror);
				if (location) {
					const [country, city, latitude, longitude] = location;
					row.country ||= country;
					row.city = city;
					row.point = { id: row.aff_id, name: row.name, country, latitude, longitude, worldOnly: true };
				}
				if (row.institution_id && (row.country === 'US' || refs.decisions.has(row.aff_id))) {
					Object.assign(row, resolveAffiliation(row, refs));
				}
			}
			directories.set(digest, rows);
		}
		return directories.get(digest);
	}

	// Registry cities never give district credit. Only foreign departments can use a parent city.
	function gridPoint(row, directory) {
		if (row.site) return row.site;
		if (row.review === 'Identity changed') return null;
		// Compare the registry city to the authored unit, even when its reporting parent is abroad.
		const point = row.point ?? (row.country !== 'US' ? directory.get(row.institution_id).point : null);
		return point && (point.country === row.country || row.omitted === 'excluded') ? point : null;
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
		if (!Array.isArray(companion.institutions) || !Array.isArray(companion.organizations)) {
			throw new PackagingError(`${id}: missing institution or organization list`);
		}
		const reportedIds = new Set(companion.institutions.map(inst => inst.id));
		if (reportedIds.size !== companion.institutions.length) throw new PackagingError(`${id}: duplicate institution`);
		const organizations = new Map(companion.organizations.map(org => [org.id, org.institution_id]));
		if (organizations.size !== companion.organizations.length) throw new PackagingError(`${id}: duplicate organization`);
		const codes = new Set();
		const resolved = new Map();
		for (const record of records) {
			const { bibcode: code, affiliations, author } = record;
			if (!code || codes.has(code)) throw new PackagingError(`${id}: duplicate or missing bibcode ${code}`);
			codes.add(code);
			if (!Array.isArray(affiliations)) throw new PackagingError(`${code}: missing affiliations`);
			const sites = new Map();
			const grid = new Set();
			const parents = new Set();
			for (const { organization_id: key, institution_id: parent, position, attribution_eligible } of affiliations) {
				const row = directory.get(key);
				if (!parent || row?.institution_id !== parent || organizations.get(key) !== parent || !reportedIds.has(parent)) {
					throw new PackagingError(`${id}/${code}: invalid organization link ${key} → ${parent}`);
				}
				parents.add(parent);
				const correction = refs.corrections.get(code + '/' + key);
				if (correction?.action === 'exclude') continue;
				if (districtScope) review(row, id, code);
				const point = gridPoint(row, directory);
				if (point) {
					grid.add(point.id);
					institutions.set(point.id, point);
				}
				const site = row.site;
				if (!districtScope || !site) continue;
				if (!sites.has(site)) sites.set(site, new Map());
				if (attribution_eligible === true && position !== null && correction?.action !== 'withhold') {
					if (!Number.isSafeInteger(position) || position < 0 || !Array.isArray(author) || !author[position]?.trim()) {
						throw new PackagingError(`${code}: invalid local author position`);
					}
					sites.get(site).set(position, author[position]);
				}
			}
			const reported = record.institution_ids;
			if (!Array.isArray(reported) || parents.size !== reported.length || new Set(reported).size !== reported.length || reported.some(key => !parents.has(key))) {
				throw new PackagingError(`${id}/${code}: directory disagrees with institution_ids`);
			}
			resolved.set(code, [...grid]);
			if (!districtScope) continue;
			const total = record.author_count ?? author?.length ?? null;
			const signature = hash(JSON.stringify([affiliations, author, total, [...grid]]));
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
