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
	'aff_id,institution_id,name,country,city,latitude,longitude,location_method',
	'A00001,A00001,Campus,US,Boston,42.36,-71.06,own_ror',
	'A00002,A00001,Branch,US,Boston,42.36,-71.06,parent_ror',
	'A00003,A00001,Office,US,Boston,42.36,-71.06,parent_ror',
	'A99999,,Role,US,,,,',
	'A00004,A00004,Abroad,FR,Paris,48.86,2.35,own_ror',
	'A00005,A00001,Capital lab,US,Washington,38.9,-77.04,own_ror',
	'A00006,A00001,Spread out,US,Boston,42.36,-71.06,parent_ror'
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
	const institutions = new Map([['A00001', { country: 'US' }], ['A00004', { country: 'FR' }]]);
	const collect = (id, records, fixed = true) => collector.collect(id, { institutions: { directory } },
		{ directory }, records, institutions, fixed);
	const snapshot = () => gunzipSync(collector.snapshot('2026-12-17')).toString().trim().split('\n').map(JSON.parse);
	return { root, file, directory, collector, collect, snapshot };
}

const paper = (bibcode, ids = ['A00001'], author = ['A']) =>
	({ bibcode, aff_id: ids, author, institution_ids: ['A00001'] });

test('original affiliations preserve byline positions and never inherit a parent campus', t => {
	const { collect, collector, snapshot } = fixture(t);
	const records = [
		paper('same', ['A00001;A00001', 'A00001'], ['A', 'A']),
		paper('branch', ['A00002']), paper('changed', ['A00003']), paper('held'), paper('rejected'),
		paper('unaligned', ['A00001'], []),
		{ bibcode: 'role', aff_id: ['A99999'], institution_ids: [] },
		{ bibcode: 'foreign', aff_id: ['A00004'], institution_ids: ['A00004'] },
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
