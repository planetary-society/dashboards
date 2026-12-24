import { strict as assert } from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { assertDashboardCompatibility, loadSourceCatalog, readReferencedJson } from '../lib/source.mjs';
import { loadRuns } from '../package-data.mjs';
import { Warnings } from '../lib/invariants.mjs';
import { fixtureApp, repin, sourceFixture } from './source-fixture.mjs';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'smi-source-')));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const fixture = (options) => sourceFixture(fs.mkdtempSync(path.join(root, 'raw-')), options);
const load = (f) => loadSourceCatalog(f.rawDir, f.config);
const saveStats = (f) => f.write(f.runs[0].statsPath, f.runs[0].stats);
/** Edit a companion in place and re-reference it; the caller repins or saves the parent. */
const rewrite = (f, files, key, edit) => {
	const ref = files[key];
	const doc = JSON.parse(fs.readFileSync(path.join(f.rawDir, ref.path), 'utf8'));
	edit(doc);
	files[key] = f.write(ref.path, doc);
};
/** package-data.mjs in a throwaway app whose CLPS dataset is the fixture. */
const packager = (f) => path.join(fixtureApp(f, fs.mkdtempSync(path.join(root, 'app-'))), 'scripts/package-data.mjs');

describe('namespaced source loader', () => {
	it('rejects legacy exports, unknown policies and inconsistent filter fingerprints', () => {
		const f = fixture();
		f.write('index.json', { ...f.index, schema_version: 6 });
		assert.throws(() => load(f), /unknown schema_version 6/);
		f.write('index.json', { ...f.index, citation_policy: 'all' });
		assert.throws(() => load(f), /citation_policy mismatch/);
		f.write('index.json', f.index);
		const run = f.runs[0];
		f.write(run.statsPath, { ...run.stats, schema_version: 12 });
		assert.throws(() => load(f), /unknown schema_version 12/);
		run.corpus.provenance.filter_fingerprint = 'b'.repeat(64);
		repin(f);
		assert.throws(() => load(f), /filter_fingerprint mismatch/);
	});

	it('uses only filtered counts in both window tables, even when legacy fields are present', () => {
		const f = fixture();
		const { stats } = f.runs[0];
		for (const [scope, key] of [['window', 'papers_window_json'], ['full', 'papers_full_mission_json']]) {
			const row = { bibcode: 'paper', all_citations: 90, citations: 91, window_citations: 92,
				refereed_citations: 4, window_refereed_citations: 0 };
			const read = () => {
				rewrite(f, stats.files, key, (doc) => { doc.papers = [row]; });
				saveStats(f);
				const source = load(f);
				return source.readPapers(source.runs[0], scope).papers[0];
			};
			const normalized = read();
			assert.equal(normalized.citations, 4);
			assert.equal(normalized.window_citations, 0);
			delete row.window_refereed_citations;
			assert.throws(read, /invalid window_refereed_citations/);
			delete row.refereed_citations;
			assert.throws(read, /invalid refereed_citations/);
		}
	});

	it('requires explicit filtered citing maps even when unrestricted lists exist', () => {
		const f = fixture();
		const m = f.runs[0];
		rewrite(f, m.corpus.files, 'citations', (doc) => {
			delete doc.refereed_citing_bibcodes;
			doc.all_citing_bibcodes = {};
		});
		repin(f);
		assert.throws(() => load(f).verifyCompanions(), /invalid refereed_citing_bibcodes/);
	});

	it('uses selected membership and manifest paths, allowing distinct stats fingerprints', () => {
		const f = fixture();
		const source = load(f);
		assert.equal(source.missions.size, 5);
		assert.equal(source.missions.has('unused'), false);
		assert.doesNotThrow(() => source.verifyCompanions());
		assert.equal(source.readMission(f.runs[0].id).short_title, f.runs[0].shortTitle);
		assert.equal(source.readPapers(source.runs[0], 'window').scope, 'window');
		assert.equal(source.readPapers(source.runs[0], 'full').scope, 'full_mission');
		const { snapshot } = loadRuns(f.rawDir, f.config, new Warnings(), source);
		assert.equal(snapshot.windowPolicy.publicationYears, 3);
		assert.equal(snapshot.fullPolicy.postEndYears, 2);
	});

	it('does not fall back to an unprefixed or latest dataset', () => {
		const f = fixture();
		fs.renameSync(path.join(f.rawDir, 'index.json'), path.join(f.rawDir, 'legacy-index.json'));
		assert.throws(() => load(f), /Cannot read source .*index.json/);
	});

	it('rejects missing companions, even if an old conventional file exists', () => {
		const f = fixture();
		delete f.runs[0].stats.companion_exports.missions[f.runs[0].shortTitle];
		f.write(`${f.runs[0].id}.json`, f.runs[0].corpus);
		saveStats(f);
		assert.throws(() => load(f), /missing or invalid companion reference/);
	});

	it('rejects altered bytes, missing files and unknown sibling schemas', () => {
		const f = fixture();
		const ref = f.runs[0].corpus.files.records;
		fs.appendFileSync(path.join(f.rawDir, ref.path), ' ');
		assert.throws(() => load(f).verifyCompanions(), /bytes\/sha256 mismatch/);
		fs.rmSync(path.join(f.rawDir, ref.path));
		assert.throws(() => load(f).verifyCompanions(), /companion not found/);
		f.runs[0].corpus.files.records = f.write(ref.path, { schema_version: 999 });
		repin(f);
		assert.throws(() => load(f).verifyCompanions(), /unknown schema_version 999/);
	});

	it('checks hashes again when files change after preflight', () => {
		const f = fixture();
		const source = load(f);
		source.verifyCompanions();
		fs.appendFileSync(path.join(f.rawDir, f.runs[0].corpus.files.citations.path), ' ');
		assert.throws(() => source.readMission(f.runs[0].id, 'citations'), /bytes\/sha256 mismatch/);
	});

	it('checks paper hashes even when the changed file has the same byte length', () => {
		const f = fixture();
		const ref = f.runs[0].stats.files.papers_json;
		const file = path.join(f.rawDir, ref.path);
		const text = fs.readFileSync(file, 'utf8');
		fs.writeFileSync(file, text.replace('lifetime', 'LIFETIME'));
		assert.equal(fs.statSync(file).size, ref.bytes);
		assert.throws(() => load(f).verifyCompanions(), /bytes\/sha256 mismatch/);
	});

	it('checks paper identity after verifying its bytes', () => {
		const f = fixture();
		rewrite(f, f.runs[0].stats.files, 'papers_window_json', (doc) => { doc.scope = 'full_mission'; });
		saveStats(f);
		assert.throws(() => load(f).verifyCompanions(), /scope mismatch/);
	});

	it('rejects identity mismatches and stale index references', () => {
		const f = fixture();
		f.runs[0].corpus.mission_id = 'wrong';
		repin(f);
		assert.throws(() => load(f), /mission_id mismatch/);
		f.runs[0].corpus.mission_id = f.runs[0].id;
		repin(f);
		f.index.missions[0].files.corpus = { ...f.runs[0].ref, sha256: '0'.repeat(64) };
		f.write('index.json', f.index);
		assert.throws(() => load(f), /index envelope reference disagrees/);
	});

	it('rejects processing failures and unknown statistics schemas', () => {
		const f = fixture();
		f.runs[0].stats.run.processing_failures = [{ short_title: 'Failed', error: 'offline' }];
		saveStats(f);
		assert.throws(() => load(f), /upstream processing failures/);
		f.runs[0].stats.run.processing_failures = [];
		f.runs[0].stats.schema_version = 999;
		saveStats(f);
		assert.throws(() => load(f), /unknown schema_version 999/);
	});

	it('rejects sibling provenance and effective window mismatches independently', () => {
		const f = fixture();
		const m = f.runs[0];
		const ref = m.corpus.files.records_window;
		const doc = JSON.parse(fs.readFileSync(path.join(f.rawDir, ref.path), 'utf8'));
		doc.provenance.input_fingerprint = 'wrong';
		m.corpus.files.records_window = f.write(ref.path, doc);
		repin(f);
		assert.throws(() => load(f).verifyCompanions(), /input_fingerprint mismatch/);
		doc.provenance = m.corpus.provenance;
		doc.window.publication_end_date = '2017-01-01';
		m.corpus.files.records_window = f.write(ref.path, doc);
		repin(f);
		assert.throws(() => load(f).verifyCompanions(), /publication_end_date mismatch/);
		doc.window.publication_end_date = m.stats.missions[0].window_cohort.publication_end_date;
		doc.window.citation_window_years = 9;
		m.corpus.files.records_window = f.write(ref.path, doc);
		repin(f);
		assert.throws(() => load(f).verifyCompanions(), /citation_window_years mismatch/);
	});

	it('rejects a mission from a different enrichment snapshot', () => {
		const f = fixture();
		f.index.affiliation_inputs.openalex_sha256 = 'c'.repeat(64);
		f.write('index.json', f.index);
		assert.throws(() => load(f), /openalex_sha256 mismatch/);
	});

	it('rejects reference traversal and symlink escapes', () => {
		const f = fixture();
		const ref = f.runs[0].ref;
		assert.throws(() => readReferencedJson(f.rawDir, { ...ref, path: '../outside.json' }, 'test'), /escapes dataset root/);
		const outside = path.join(root, 'outside.json');
		fs.writeFileSync(outside, '{}');
		fs.symlinkSync(outside, path.join(f.rawDir, 'link.json'));
		assert.throws(() => readReferencedJson(f.rawDir, { ...ref, path: 'link.json' }, 'test'), /escapes dataset root/);
	});
});

describe('dashboard compatibility preflight', () => {

	it('accepts prime windows and arbitrary upstream bin labels, rejecting invalid window dates', () => {
		const f = fixture({ compatible: false });
		assert.doesNotThrow(() => assertDashboardCompatibility(load(f).runs, f.config));
		f.runs[0].stats.missions[0].window_cohort.publication_end_date = '1999-01-01';
		saveStats(f);
		assert.throws(() => assertDashboardCompatibility(load(f).runs, f.config), /increasing publication/);
	});

	it('rejects statistics without a full-mission policy', () => {
		const f = fixture();
		assert.doesNotThrow(() => assertDashboardCompatibility(load(f).runs, f.config));
		delete f.runs[0].stats.run.full_mission_policy;
		saveStats(f);
		assert.throws(() => assertDashboardCompatibility(load(f).runs, f.config), /full_mission_policy is missing/);
	});

	it('rejects invalid full-mission window dates on their own', () => {
		const f = fixture();
		f.runs[0].stats.missions[0].full_mission_cohort.publication_end_date = '1999-01-01';
		saveStats(f);
		// The prime-phase cohort is untouched, so the failure can only come from the full-mission check.
		assert.equal(f.runs[0].stats.missions[0].window_cohort.publication_end_date, '2003-01-01');
		assert.throws(() => assertDashboardCompatibility(load(f).runs, f.config), /full-mission window\): available window requires valid increasing publication/);
	});

	it('--check succeeds on compatible definitions without creating an output directory', () => {
		const f = fixture();
		const out = path.join(root, 'must-not-exist');
		const result = spawnSync(process.execPath, [packager(f), f.rawDir, '--check', '--out', out], { encoding: 'utf8' });
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /Source check passed: 5 missions/);
		assert.equal(fs.existsSync(out), false);
	});

	it('packages filtered counts, timelines, top papers and standard indices despite incomplete classification', () => {
		const f = fixture();
		const { id, shortTitle, stats, corpus } = f.runs[0];
		const row = { institution_ids: [], affiliations: [], bibcode: '2000paper', year: 2000, refereed_citations: 2, all_citations: 5, mission: shortTitle, shared_by: 1 };
		const zero = { ...row, bibcode: '2000zero', refereed_citations: 0 };
		const update = (files, key, values) => rewrite(f, files, key, (doc) => Object.assign(doc, values));
		corpus.corpus = { top_cited: [row], publications_by_year: [{ year: 2000, refereed: 2 }] };
		corpus.metrics = { lifetime: { local: { h_index: 1, g_index: 1 },
			citations: { tori_index: 0.25, riq_index: 500, mission_tori_index: 2, mission_riq_index: 1414 } } };
		update(corpus.files, 'records', { records: [row, zero] });
		update(corpus.files, 'citations', {
			refereed_citing_bibcodes: { '2000paper': ['2001a', '2005b'], '2000zero': [] },
			all_citing_bibcodes: { '2000paper': ['2001a', '2005b', '2005c', '2006d', '2007e'], '2000zero': ['2002x'] }
		});
		update(stats.files, 'papers_json', { papers: [row, zero] });
		update(stats.files, 'papers_full_mission_json', { papers: [{ ...row, window_refereed_citations: 1, window_shared_by: 1 }] });
		Object.assign(stats.missions[0], { lifetime_papers: 2, lifetime_citations: 2, full_mission_papers: 1, full_mission_citations: 1 });
		Object.assign(stats.summary.lifetime[corpus.division], { papers: 2, citations_total: 2 });
		Object.assign(stats.summary.full_mission[corpus.division], { papers: 1, citations_total: 1 });
		Object.assign(stats.scopes.full_mission.divisions[corpus.division].pooled, { n: 1, total: 1 });
		stats.citation_warnings = [{ scope: 'lifetime', unresolved: 1, unresolved_targets: 0, invalid_histories: 0, missing_references: 0 }];
		repin(f);
		const out = path.join(root, 'refereed-output');
		const result = spawnSync(process.execPath, [packager(f), f.rawDir, '--out', out], { encoding: 'utf8' });
		assert.equal(result.status, 0, result.stdout + result.stderr);
		const read = (file) => fs.readFileSync(path.join(out, file), 'utf8');
		const mission = JSON.parse(read(`src/lib/data/generated/missions/${id}.json`));
		assert.equal(mission.mostCited.citations, 2);
		assert.equal(mission.lifetime.spread.uncited, 1);
		assert.equal(mission.lifetimeSeries.citationCoverage.status, 'complete');
		// The 2005 citation is outside the 2000 paper's citation window. The prime cohort is empty.
		assert.deepEqual(mission.lifetimeSeries.citations.slice(0, 6), [0, 1, 0, 0, 0, 1]);
		assert.deepEqual(mission.fullSeries.years, [2000, 2001, 2002, 2003, 2004, 2005]);
		assert.deepEqual(mission.fullSeries.citations, [0, 1, 0, 0, 0, 0]);
		assert.equal(mission.fullSeries.citationCoverage.expected, 1);
		assert.deepEqual([mission.indices.tori, mission.indices.riq], [0.25, 500]);
		const { columns } = JSON.parse(read(`static/data/papers/${id}.json`));
		assert.deepEqual(columns.citations, [2, 0]);
		assert.deepEqual(columns.full_window_citations, [1, null]);
		assert.match(read('src/lib/data/generated/refresh-report.md'), /1 unresolved citation pair excluded/);
	});

	it('packages recorded lifecycle dates and preserves unknown mission ends', () => {
		const f = fixture();
		f.runs[0].corpus.mission.prime_mission_end_date = '2001-02-03';
		f.runs[0].corpus.mission.mission_end_date = '2005-06-07';
		f.runs[0].corpus.mission.project_publications_list = 'https://example.test/mission-papers?q=science';
		repin(f);
		const out = path.join(root, 'lifecycle-output');
		const script = packager(f);
		const result = spawnSync(process.execPath, [script, f.rawDir, '--out', out], { encoding: 'utf8' });
		assert.equal(result.status, 0, result.stdout + result.stderr);
		const mission = (id) => JSON.parse(fs.readFileSync(path.join(out, 'src/lib/data/generated/missions', `${id}.json`), 'utf8'));
		assert.equal(mission(f.runs[0].id).meta.dates.launch, '2000-01-01');
		assert.equal(mission(f.runs[0].id).meta.dates.primeEnd, '2001-02-03');
		assert.equal(mission(f.runs[0].id).meta.dates.missionEnd, '2005-06-07');
		assert.equal(mission(f.runs[0].id).meta.bibliography, 'https://example.test/mission-papers?q=science');
		assert.equal(mission(f.runs[1].id).meta.dates.missionEnd, null);
		assert.equal(mission(f.runs[1].id).meta.bibliography, null);
	});

	it('packages awaiting mission pages without changing analysis membership or totals', () => {
		const fixed = fixture();
		const latest = fixture();
		const pending = latest.runs[0];
		pending.stats.missions[0].window_status = 'immature';
		pending.stats.missions[0].window_cohort.status = 'immature';
		pending.stats.missions[0].window_cohort.mature_date = '2029-10-01';
		for (const kind of ['records_window', 'citations_window']) {
			rewrite(latest, pending.corpus.files, kind, (doc) => { doc.window.status = 'immature'; });
		}
		repin(latest);
		fixed.runs[0].stats.missions = [];
		saveStats(fixed);
		const out = path.join(root, 'awaiting-output');
		const app = fixtureApp(fixed, fs.mkdtempSync(path.join(root, 'app-')), { rawDir: latest.rawDir });
		const result = spawnSync(process.execPath, [path.join(app, 'scripts/package-data.mjs'), fixed.rawDir, '--out', out], { encoding: 'utf8' });
		assert.equal(result.status, 0, result.stdout + result.stderr);
		const read = (name) => JSON.parse(fs.readFileSync(path.join(out, 'src/lib/data/generated', `${name}.json`), 'utf8'));
		const inclusion = { date: '2029-10-01', basis: 'window', asOf: '2026-10-02' };
		assert.deepEqual(read('awaiting').map((m) => m.id), [pending.id]);
		assert.deepEqual(read(`missions/${pending.id}`).inclusion, inclusion);
		const division = read('divisions/astrophysics');
		assert.deepEqual(division.awaitingMissions[0].inclusion, inclusion);
		assert.equal(division.awaitingMissions[0].lifetime.papers, 0);
		assert.deepEqual(division.missions, []);
		assert.equal(division.facts.missions, 0);
		assert.equal(read('site').missions, 4);
		assert.equal(read('index').length, 4);
		assert.ok(read('scrolly').tiles.every((m) => m.id !== pending.id));
	});

	it('preflight reports inconsistent mission totals across divisions together', () => {
		const f = fixture();
		for (const run of f.runs.slice(0, 2)) {
			run.stats.missions[0].lifetime_papers = 1;
			f.write(run.statsPath, run.stats);
		}
		const out = path.join(root, 'bad-totals-output');
		const result = spawnSync(process.execPath, [packager(f), f.rawDir, '--check', '--out', out], { encoding: 'utf8' });
		assert.equal(result.status, 1);
		assert.match(result.stderr, /astrophysics: mission "fixture_astro" .*: papers\.json holds 0 rows but lifetime_papers is 1/);
		assert.match(result.stderr, /biological-physical: mission "fixture_bps" .*: papers\.json holds 0 rows but lifetime_papers is 1/);
		assert.equal(fs.existsSync(out), false);
	});

	it('check, ordinary import and refresh fail before altering existing outputs or thumbnails', () => {
		const f = fixture({ compatible: false });
		f.runs[0].stats.summary.lifetime[f.config.divisions[0].name].papers = 1;
		saveStats(f);
		const app = fixtureApp(f, fs.mkdtempSync(path.join(root, 'app-')));
		const sentinels = ['src/lib/data/generated/site.json', 'static/data/papers/old.json', 'static/img/missions/old.webp', 'static/img/missions/manifest.json'];
		for (const relative of sentinels) {
			fs.mkdirSync(path.dirname(path.join(app, relative)), { recursive: true });
			fs.writeFileSync(path.join(app, relative), 'unchanged');
		}
		for (const [script, flags] of [['package-data.mjs', ['--check']], ['package-data.mjs', ['--allow-broken-claims']], ['refresh.mjs', ['--allow-broken-claims']]]) {
			const result = spawnSync(process.execPath, [path.join(app, 'scripts', script), f.rawDir, ...flags], { encoding: 'utf8' });
			assert.equal(result.status, 1, result.stdout + result.stderr);
			assert.match(result.stderr, /packaged distinct papers 0/);
			assert.doesNotMatch(result.stdout, /1\/6\s+thumbnails/);
			for (const relative of sentinels) assert.equal(fs.readFileSync(path.join(app, relative), 'utf8'), 'unchanged');
		}
	});
});
