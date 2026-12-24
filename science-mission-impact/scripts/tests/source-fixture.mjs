import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../lib/config.mjs';

export const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Small schema-9/14 export with deliberately nonstandard companion paths. */
export function sourceFixture(rawDir, { compatible = true } = {}) {
	// The real config, less its per-mission maps: they name real missions, not the fixture's.
	const { names, thumbnails, ...config } = loadConfig(APP_DIR);
	const policy = { citation_policy: 'refereed_articles_v1', filter_fingerprint: 'a'.repeat(64) };
	const index = { kind: 'mission_index', schema_version: 9, ...policy, missions: [] };
	const csv = 'aff_id,institution_id,name,country,ror\nA00001,A00001,Example,US,\n';
	const directory = { sha256: createHash('sha256').update(csv).digest('hex'), ror_sha256: 'b'.repeat(64) };
	index.affiliation_inputs = { policy: 'institutional_identity_v1', directory_sha256: directory.sha256 };
	fs.mkdirSync(path.join(rawDir, 'institutions'), { recursive: true });
	fs.writeFileSync(path.join(rawDir, 'institutions', directory.sha256 + '.csv'), csv);
	const runs = [];
	const write = (relative, doc) => {
		const file = path.join(rawDir, relative);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		const bytes = Buffer.from(JSON.stringify(doc));
		fs.writeFileSync(file, bytes);
		return { path: relative, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
	};
	for (const division of config.divisions) {
		const label = division.statsLabel;
		const id = `fixture_${label}`;
		const shortTitle = `Fixture ${label}`;
		const provenance = { ...policy, affiliation_inputs: index.affiliation_inputs, as_of_date: '2026-10-02', input_fingerprint: `envelope-${label}` };
		const cohort = { publication_start_date: '2000-01-01', publication_end_date: '2003-01-01', status: 'available' };
		const corpus = {
			kind: 'mission_corpus', schema_version: 9, mission_id: id, short_title: shortTitle,
			division: division.name, image_url: label === 'bps' ? null : `https://example.test/${id}.jpg`,
			provenance, institutions: { directory }, mission: { mission_launch_date: '2000-01-01' }, files: {}
		};
		for (const kind of ['records', 'citations', 'records_window', 'citations_window', 'institutions']) {
			const scope = kind === 'institutions' ? undefined : kind.endsWith('_window') ? 'window' : 'lifetime';
			corpus.files[kind] = write(`payload/${label}/${kind}.json`, {
				kind: `mission_${kind}`, schema_version: 9, mission_id: id, scope, provenance, directory, organizations: [], institutions: [],
				window: { ...cohort, citation_window_years: 3, ...(compatible ? {} : { post_prime_years: 2 }) },
				records: [], refereed_citing_bibcodes: {}, window_refereed_citing_bibcodes: {}
			});
		}
		const ref = write(`payload/${label}/envelope.json`, corpus);
		index.missions.push({ mission_id: id, short_title: shortTitle, division: division.name, files: { corpus: ref } });
		const stats = {
			kind: 'corpus_stats', schema_version: 14, ...policy,
			run: { label, as_of_date: '2026-10-02', processing_failures: [], processing_failure_count: 0,
				policy: compatible ? { publication_years: 3, citation_years: 3 } : { post_prime_years: 2, citation_years: 3 },
				full_mission_policy: { post_prime_years: 2, citation_years: 3, maturity_grace_months: 3, anchor: 'mission_end', opens_at: 'mission_start', min_window_years: 2 },
				filter: { description: 'Fixture selection' } },
			provenance: { ...provenance, input_fingerprint: `stats-custom-${label}` },
			// The full-mission cohort carries the same dates as a separate object, so a test can break one cohort alone.
			missions: [{ short_title: shortTitle, division: division.name, adjusted_lcc: 20, mission_status: 'Completed', lifetime_output_basis: 'measured',
				// The planetary fixture is the one CLPS lander, so the CLPS chart has a population.
				program: label === 'psd' ? 'Commercial Lunar Payload Services (CLPS)' : 'Fixture program',
				cost_bin: compatible ? '< $100M' : '< $50M', window_cohort: cohort, lifetime_papers: 0, lifetime_citations: 0, window_papers: 0, window_citations: 0, window_status: 'available', window_output_basis: 'measured',
				full_mission_cohort: { ...cohort }, full_mission_papers: 0, full_mission_citations: 0, full_mission_status: 'available', full_mission_output_basis: 'measured' }],
			summary: { lifetime: { [division.name]: { papers: 0, citations_total: 0 } }, window: { [division.name]: { papers: 0, citations_total: 0 } }, full_mission: { [division.name]: { papers: 0, citations_total: 0 } } },
			// The full-mission pool carries its cutoffs: the Analysis page's N50 divides by the top-50% one.
			scopes: { lifetime: { divisions: { [division.name]: {} } }, window: { divisions: { [division.name]: {} } }, full_mission: { divisions: { [division.name]: {
				pooled: { n: 0, total: 0, cutoffs: { ks: config.tierPercents, cutoffs: config.tierPercents.map(() => 1) } },
				pooled_cutoffs: { top_k_distinct_counts: Object.fromEntries(config.tierPercents.map((p) => [p, 0])) }
			} } } },
			companion_exports: { requested: { missions: true, csv: false }, missions: { [shortTitle]: ref } },
			files: {}
		};
		for (const [key, scope] of [['papers_json', 'lifetime'], ['papers_window_json', 'window'], ['papers_full_mission_json', 'full_mission']]) {
			stats.files[key] = write(`tables/${label}/${scope}.json`, {
				kind: 'corpus_stats_papers', schema_version: 14, ...policy, label, scope, papers: []
			});
		}
		const statsPath = `stats/${label}/corpus_stats.json`;
		write(statsPath, stats);
		runs.push({ id, shortTitle, corpus, ref, stats, statsPath });
	}
	// Accumulated index inventory does not expand the selected population.
	index.missions.push({ mission_id: 'unused', short_title: 'Unused inventory' });
	write('index.json', index);
	return { rawDir, config, index, runs, write };
}

/** Re-pin run i's envelope after editing `f.runs[i].corpus`: its index entry and statistics companion. */
export function repin(f, i = 0) {
	const m = f.runs[i];
	m.ref = f.write(m.ref.path, m.corpus);
	m.stats.companion_exports.missions[m.shortTitle] = m.ref;
	f.index.missions[i].files.corpus = m.ref;
	f.write('index.json', f.index);
	f.write(m.statsPath, m.stats);
}

/**
 * A throwaway copy of the app's scripts and config whose CLPS dataset is the
 * fixture itself (astro fixture as the comparator, three months), so packaging
 * the fixture never reads the real upstream export.
 */
export function fixtureApp(f, dir, clps = {}) {
	const parent = path.dirname(dir);
	for (const file of ['scripts/knowledge-map/references.mjs', 'docs/shared/js/utils.js', 'docs/shared/js/constants.js']) {
		fs.cpSync(path.resolve(APP_DIR, '..', file), path.join(parent, file));
	}
	const ref = path.join(parent, 'data/reference/institutions');
	fs.mkdirSync(path.join(ref, 'ipeds'), { recursive: true });
	const ipeds = 'UNITID,INSTNM,STABBR,LONGITUD,LATITUDE\n';
	const pins = { congress: 120, boundarySha256: 'e'.repeat(64) };
	fs.writeFileSync(path.join(ref, 'ipeds/hd2023.csv'), ipeds);
	const locations = gzipSync('{}');
	fs.writeFileSync(path.join(ref, 'ror-locations.json.gz'), locations);
	fs.writeFileSync(path.join(ref, 'manifest.json'), JSON.stringify({
		...pins, schema: 1, ror: { archiveSha256: 'b'.repeat(64), sha256: createHash('sha256').update(locations).digest('hex') },
		ipeds: { file: 'ipeds/hd2023.csv', sha256: createHash('sha256').update(ipeds).digest('hex') }
	}));
	fs.writeFileSync(path.join(ref, 'districts.json'), JSON.stringify({ ...pins, sites: {} }));
	fs.writeFileSync(path.join(ref, 'facilities.csv'), 'facility_id,name,state,latitude,longitude,source\n');
	fs.writeFileSync(path.join(ref, 'ads-crosswalk.csv'), 'aff_id,name,parent_id,country,city,decision,site,reason\n');
	fs.writeFileSync(path.join(ref, 'affiliation-corrections.csv'), 'bibcode,aff_id,action,reason\n');
	fs.cpSync(path.join(APP_DIR, 'scripts'), path.join(dir, 'scripts'), { recursive: true });
	// The packager shares modules with the page (the affiliation maps' projections, for one), so the
	// fixture carries the page's library too, all but its generated data.
	const generated = path.join(APP_DIR, 'src/lib/data/generated');
	fs.cpSync(path.join(APP_DIR, 'src/lib'), path.join(dir, 'src/lib'), { recursive: true, filter: (src) => !src.startsWith(generated) });
	fs.symlinkSync(path.join(APP_DIR, 'node_modules'), path.join(dir, 'node_modules'));
	const config = { ...f.config, clps: { rawDir: f.rawDir, comparators: [f.runs[0].id], surface: [f.runs[0].id], horizonMonths: 3, ...clps } };
	fs.writeFileSync(path.join(dir, 'smi.config.json'), JSON.stringify(config, null, 2));
	return dir;
}
