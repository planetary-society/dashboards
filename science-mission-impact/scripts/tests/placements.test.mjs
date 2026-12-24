import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { gunzipSync } from 'node:zlib';
import { hash, parseDirectory } from '../../../scripts/knowledge-map/references.mjs';
import { placementCollector } from '../lib/placements.mjs';
import { directorySnapshot } from '../lib/source.mjs';

const csv = [
	'aff_id,institution_id,name,country,ror',
	'A00001,A00001,Campus,US,',
	'A00002,A00001,Branch,US,',
	'A00003,A00001,Office,US,',
	'A99999,,Role,US,',
	'A00007,A00007,Parent,BE,https://ror.org/000000001',
	'A00008,A00007,Paris branch,FR,',
	'A00009,A00004,Conflicting branch,FR,https://ror.org/000000003',
	'A00004,A00004,Abroad,FR,https://ror.org/000000001',
	'A00005,A00001,Capital lab,US,https://ror.org/000000002',
	'A00006,A00001,Spread out,US,',
	'ror:000000003,ror:000000003,Registry only,,https://ror.org/000000003',
	'ror:000000004,A00001,Remote office,,https://ror.org/000000004'
].join('\n');

function fixture(t) {
	const root = mkdtempSync(join(tmpdir(), 'locations-'));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const directory = { sha256: hash(csv) };
	mkdirSync(join(root, 'institutions'));
	const file = join(root, 'institutions', directory.sha256 + '.csv');
	writeFileSync(file, csv);
	const site = { id: 'ipeds:100', name: 'Campus', geoid: '2501' };
	const refs = {
		fingerprints: {},
		rorLocations: () => new Map([
			['https://ror.org/000000001', ['FR', 'Paris', 48.86, 2.35]],
			['https://ror.org/000000002', ['US', 'Washington', 38.9, -77.04]],
			['https://ror.org/000000003', ['DE', 'Berlin', 52.52, 13.4]],
			['https://ror.org/000000004', ['US', 'New York', 40.7, -74]]
		]),
		sites: new Map([[site.id, site]]),
		decisions: new Map([
			...['A00001', 'A00003'].map(id => [id, {
				name: id === 'A00001' ? 'Campus' : 'Old name', parent_id: 'A00001',
				country: 'US', city: 'Boston', decision: 'ipeds', site: '100'
			}]),
			['A00005', { name: 'Capital lab', parent_id: 'A00001', country: 'US', city: 'Washington', decision: 'excluded', site: '' }],
			['A00006', { name: 'Spread out', parent_id: 'A00001', country: 'US', city: 'Boston', decision: 'unresolved', site: '' }]
		]),
		corrections: new Map([
			['rejected/A00001', { action: 'exclude' }],
			['held/A00001', { action: 'withhold' }]
		])
	};
	const collector = placementCollector(root, refs);
	const organizations = [...parseDirectory(csv).values()].map(row => ({ id: row.aff_id, institution_id: row.institution_id }));
	const institutions = organizations.filter(org => org.id === org.institution_id);
	const points = new Map();
	const collect = (id, records, fixed = true) => collector.collect(id, { institutions: { directory } },
		{ directory, organizations, institutions }, records, points, fixed);
	const snapshot = () => gunzipSync(collector.snapshot('2026-12-17')).toString().trim().split('\n').map(JSON.parse);
	return { root, file, directory, collector, collect, snapshot, points };
}

const paper = (bibcode, ids = ['A00001'], author = ['A'], parent = 'A00001') => ({
	bibcode, author, institution_ids: [parent],
	affiliations: ids.flatMap((token, i) => token.split(';').map(organization_id => ({
		organization_id, institution_id: parent, source: 'openalex_ror',
		position: author[i] ? i : null, attribution_eligible: !!author[i]
	})))
});

test('OpenAlex-only organizations use registry geography and eligible positions without raw ADS tokens', t => {
	const { collect, points, snapshot } = fixture(t);
	const held = paper('unreliable');
	held.affiliations[0].attribution_eligible = false;
	const key = 'ror:000000003';
	const grid = collect('mission', [paper('abroad', [key], ['A'], key), held, paper('local')]);
	assert.deepEqual(grid.get('abroad'), [key]);
	assert.equal(points.get(key).country, 'DE');
	assert.equal(points.get(key).latitude, 52.52);
	assert.deepEqual(snapshot().slice(1), [
		['abroad'], ['local', 1, [['ipeds:100', [[0, 'A']]]]], ['unreliable', 1, [['ipeds:100', null]]]
	]);
	assert.throws(() => collect('bad', [paper('broken', [key])]), /invalid organization link/);
});

test('an unreviewed US registry branch keeps its own world point and never borrows the parent district', t => {
	const { collect, points, snapshot, collector } = fixture(t);
	const key = 'ror:000000004';
	collect('mission', [paper('remote', [key])]);
	assert.equal(points.get(key).worldOnly, true);
	assert.deepEqual(snapshot()[1], ['remote']);
	assert.deepEqual(collector.report().rows, [[key, 'Remote office', 'New York', 'A00001', 1, 1, 'Unmatched']]);
});

test('foreign branches use a matching registry country and reject a conflicting direct location', t => {
	const { collect } = fixture(t);
	const grid = collect('mission', [
		paper('parent', ['A00007'], ['A'], 'A00007'),
		paper('paris', ['A00008'], ['A'], 'A00007'),
		paper('conflict', ['A00009'], ['A'], 'A00004')
	]);
	assert.deepEqual(grid.get('parent'), []);
	assert.deepEqual(grid.get('paris'), ['A00007']);
	assert.deepEqual(grid.get('conflict'), []);
});

test('original affiliations preserve byline positions and never inherit a parent campus', t => {
	const { collect, collector, snapshot } = fixture(t);
	const records = [
		paper('same', ['A00001;A00001', 'A00001'], ['A', 'A']),
		paper('branch', ['A00002']), paper('changed', ['A00003']), paper('held'), paper('rejected'),
		paper('unaligned', ['A00001'], []),
		{ bibcode: 'role', aff_id: ['A99999'], affiliations: [], institution_ids: [] },
		paper('foreign', ['A00004'], ['A'], 'A00004'),
		paper('capital', ['A00005']), paper('spread', ['A00006'])
	];
	const grid = collect('a', records);
	collect('b', records);
	collect('preview', [paper('new', ['A00002'])], false);
	assert.deepEqual(grid.get('foreign'), ['A00004']);
	assert.deepEqual(grid.get('branch'), []);
	assert.deepEqual(grid.get('rejected'), []);
	// No district, but the world grid keeps a reviewed row's own city and never a parent's
	assert.deepEqual(grid.get('capital'), ['A00005']);
	assert.deepEqual(grid.get('spread'), []);
	assert.deepEqual(grid.get('same'), ['ipeds:100']);
	const [header, ...rows] = snapshot();
	assert.equal(header.papersWithoutAffiliations, 1);
	assert.equal(rows.length, records.length);
	const sites = new Map(rows.map(([code, , places]) => [code, places]));
	assert.deepEqual(sites.get('same'), [['ipeds:100', [[0, 'A'], [1, 'A']]]]);
	for (const key of ['branch', 'changed', 'foreign', 'role', 'rejected', 'capital', 'spread']) assert.equal(sites.get(key), undefined);
	for (const key of ['held', 'unaligned']) assert.equal(sites.get(key)[0][1], null);
	assert.deepEqual(collector.report().rows.map(row => row.slice(4)), [[1, 2, 'Unmatched'], [1, 2, 'Identity changed']]);
});

test('conflicting affiliations or bylines fail before publication', t => {
	const { collect } = fixture(t);
	collect('a', [paper('shared')]);
	assert.throws(() => collect('b', [paper('shared', ['A00002'])]), /conflicting shared/);
	assert.throws(() => collect('b', [paper('shared', ['A00001'], ['B'])]), /conflicting shared/);
	assert.throws(() => collect('b', [paper('dup'), paper('dup')]), /duplicate/);
	assert.throws(() => collect('b', [{ ...paper('bad'), institution_ids: [] }]), /disagrees/);
});

test('the pinned CSV must exist, match its hash and have a unique, valid directory', t => {
	const { root, file, directory, collector } = fixture(t);
	assert.throws(() => collector.collect('a', {}, { directory }), /inconsistent/);
	assert.throws(() => directorySnapshot(root, '../foo'), /fingerprint/);
	writeFileSync(file, csv + 'x');
	assert.throws(() => directorySnapshot(root, directory.sha256), /mismatch/);
	rmSync(file);
	assert.throws(() => directorySnapshot(root, directory.sha256), /not found/);
	assert.throws(() => parseDirectory(csv + '\nA00001,A00001,Duplicate,US,City'), /duplicate/);
	assert.throws(() => parseDirectory(csv.replace('A00002,A00001', 'A00002,A00005')), /Invalid ADS/);
});
