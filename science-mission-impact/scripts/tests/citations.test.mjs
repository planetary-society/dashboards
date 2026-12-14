import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertScopeCitations, citationCoverage, citationRepresentatives } from '../lib/citations.mjs';

const source = (name, count, list) => ({ name, records: [{ bibcode: 'paper', refereed_citations: count, all_citations: 9 }], citations: { paper: list } });
test('representative selection matches upstream counts and title tie-break, never unions histories', () => {
	const sources = [source('A', 2, ['2000a', '2001b']), source('Z', 2, ['2000a', '2002c']), source('Top', 1, ['2003d'])];
	const expected = new Map([['paper', 2]]);
	const before = citationRepresentatives(sources, expected);
	assert.deepEqual(before.get('paper'), ['2000a', '2002c']);
	assert.deepEqual(citationRepresentatives([...sources].reverse(), expected), before);
});
test('a real zero needs an empty list even when unrestricted citations exist', () => {
	const expected = new Map([['paper', 0]]);
	assert.deepEqual(citationRepresentatives([source('A', 0, [])], expected).get('paper'), []);
	assert.throws(() => citationRepresentatives([source('A', 0, undefined)], expected), /no list/);
	for (const count of [null, undefined, -1, 0.5, '0']) {
		assert.throws(() => citationRepresentatives([source('A', count, [])], expected), /invalid refereed_citations/);
	}
});
test('filtered histories must be distinct, dated and exact even for a single missing citation', () => {
	const expected = new Map([['paper', 2]]);
	for (const list of [['2000a'], ['2000a', '2000a'], ['2000a', 'undated'], ['2000a', '2001b', '2002c']]) {
		assert.throws(() => citationRepresentatives([source('A', 2, list)], expected), /distinct dated/);
	}
	assert.throws(() => citationRepresentatives([source('A', 1, ['2000a'])], expected), /do not reconcile/);
});
test('timeline totals require exact agreement', () => {
	assert.equal(citationCoverage({ expected: 1000, observed: 1000 }).status, 'complete');
	for (const observed of [999, 1001]) assert.throws(() => citationCoverage({ expected: 1000, observed }), /dated edges/);
	for (const expected of [null, NaN, -1, 0.5]) assert.throws(() => citationCoverage({ expected, observed: 0 }), /integer totals/);
});

test('both windows check the inclusive year range, mission sums and distinct division totals', () => {
	for (const scope of ['window', 'full']) {
		const row = { bibcode: 'shared', year: 2000, citations: 4, window_citations: 2 };
		const resolved = ['A', 'B'].map((shortTitle) => ({ shortTitle, statsMission: { window_citations: 2, full_mission_citations: 2 } }));
		const summary = { papers: 1, citations_total: 2 };
		const check = () => assertScopeCitations({
			slug: 'test', scope, years: 3, summary, resolved,
			grouped: new Map([['A', [row]], ['B', [row]]]),
			lists: new Map([['shared', ['1999a', '2000b', '2003c', '2004d']]])
		});
		assert.doesNotThrow(check);
		row.window_citations = 3;
		assert.throws(check, /inconsistent .* refereed citations/);
		row.window_citations = 2;
		summary.citations_total = 4;
		assert.throws(check, /packaged citations 2/);
		resolved[0].statsMission = { window_citations: 1, full_mission_citations: 1 };
		assert.throws(check, /statistics report 1/);
	}
});
