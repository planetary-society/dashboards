import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseCSV } from '../docs/shared/js/utils.js';
import {
    METRICS,
    buildRoute,
    citeAuthors,
    colorSteps,
    createKnowledgeValueBoxes,
    districtEntry,
    districtFilePapers,
    districtLabel,
    districtName,
    districtPapers,
    districtsToCsv,
    doiUrl,
    fieldWeight,
    formatMetric,
    formatPubdate,
    formatWeight,
    measurePapers,
    missionCounts,
    missionPapers,
    noPapersText,
    paperUrl,
    papersByDistrict,
    papersRoute,
    parseRoute,
    processDistrictRows,
    rankByField,
    roundBreaks,
    sortPapers,
    topDistricts
} from '../docs/knowledge-map/js/knowledge-data.js';
import { DistrictExplorer } from '../docs/knowledge-map/js/district-explorer.js';
import { buildData, displayName, parsePlaces, readPublished } from '../scripts/knowledge-map/build-data.mjs';

const metric = id => METRICS.find(entry => entry.id === id);
const measures = values => Object.fromEntries(METRICS.map(({ id }) => [id, String(values[id] ?? 0)]));
const FIELDS = {
    astrophysics: { name: 'Astrophysics', c50: 20, c90: 100, c99: 400 },
    earth: { name: 'Earth Science', c50: 10, c90: 50, c99: 200 }
};
const paper = (bibcode, citations, divisions = ['astrophysics'], places = []) =>
    ({ bibcode, title: bibcode, year: 2010, citations, divisions, authorCount: 5, places });

// --- Measures --------------------------------------------------------------

test('color steps put every value in the step whose label holds it', () => {
    const colorOf = (id, value) => colorSteps(metric(id)).find(step => value < step.threshold).label;
    assert.equal(colorOf('papers', 9), '< 10');
    assert.equal(colorOf('papers', 10), '10 to 49');
    assert.equal(colorOf('papers', 49), '10 to 49');
    assert.equal(colorOf('papers', 50), '50 to 249');
    assert.equal(colorOf('papers', 18435), '5K+');
    assert.equal(colorOf('i_c99', 1), '1');
    assert.equal(colorOf('n50', 99.9), '10 to 100');
    for (const entry of METRICS) {
        const steps = colorSteps(entry);
        assert.equal(steps.length, 6);
        assert.equal(steps.at(-1).threshold, Infinity);
        assert.equal(new Set(steps.map(step => step.label)).size, 6, `${entry.id} labels repeat`);
    }
});

test('a mission gets up to six steps of round numbers that cover its own range', () => {
    assert.deepEqual(roundBreaks([0, 0]), null);
    assert.deepEqual(roundBreaks([0, 1, 1]), []);
    assert.deepEqual(roundBreaks([1, 2, 3]), [2]);
    assert.deepEqual(roundBreaks([1, 2, 7]), [2, 5]);
    const breaks = roundBreaks([1.5, 40, 3797]);
    assert.equal(breaks.length, 5);
    assert.deepEqual([breaks[0], breaks.at(-1)], [2, 2000]);
    assert.deepEqual(breaks, [...new Set(breaks)].sort((a, b) => a - b));

    assert.deepEqual(colorSteps(metric('papers'), null), []);
    assert.deepEqual(colorSteps(metric('papers'), []).map(step => step.label), ['Any']);
    const [light, dark] = colorSteps(metric('papers'), [2]);
    assert.deepEqual([light.label, dark.label], ['1', '2+']);
    assert.notEqual(light.color, dark.color);
});

test('numbers print as the page shows them', () => {
    assert.equal(formatMetric(metric('n50'), 87543.04), '87,543');
    assert.equal(formatWeight(440.14), '440× field median');
    assert.equal(formatWeight(0.07), '0.1× field median');
});

// --- Counting ---------------------------------------------------------------

test('measurePapers follows the published definitions', () => {
    const papers = [paper('2001A', 400), paper('2005B', 100), paper('2010C', 2), paper('2010D', 0)];
    const total = measurePapers(papers, FIELDS);
    assert.equal(total.papers, 4);
    assert.equal(total.citations, 502);
    assert.equal(total.n50, 4 + 502 / 20);
    assert.equal(total.i_c90, 2);
    assert.equal(total.i_c99, 1);
    assert.equal(total.h_index, 2);
    assert.deepEqual(Object.keys(total).sort(), METRICS.map(({ id }) => id).sort());
    assert.equal(measurePapers([], FIELDS).h_index, 0);
});

test('a paper of two divisions: highest median in N50 and in the ranking', () => {
    const shared = paper('2010X', 60, ['astrophysics', 'earth']);
    assert.equal(measurePapers([shared], FIELDS).n50, 1 + 60 / 20);
    assert.equal(measurePapers([shared], FIELDS).i_c90, 1); // Top 10% in Earth science
    assert.equal(fieldWeight(shared, FIELDS), 3); // 60 ÷ 20, not 60 ÷ 10

    // Within a mission, its own division's cutoffs hold
    assert.equal(measurePapers([shared], FIELDS, 'earth').n50, 1 + 60 / 10);
    assert.equal(measurePapers([shared], FIELDS, 'astrophysics').i_c90, 0);
});

test('the ranking weighs citations by field, and ties go by bibcode', () => {
    const ranked = rankByField([
        paper('2010A', 100), paper('2010B', 80, ['earth']), paper('2010D', 40), paper('2010C', 20, ['earth'])
    ], FIELDS);
    assert.deepEqual(ranked.map(({ paper: { bibcode } }) => bibcode), ['2010B', '2010A', '2010C', '2010D']);
});

test('a district lists its top institutions and the papers it can stand behind', () => {
    const papers = [
        paper('2010A', 900, ['astrophysics'], [['2404', 'Goddard', []], ['0628', 'JPL', ['Z. Z']]]),
        paper('2010B', 800, ['astrophysics'], [['2404', 'Goddard', null]]),
        paper('2010C', 700, ['astrophysics'], [['2404', 'Small', ['A. A']], ['2404', 'Goddard', ['B. B', 'A. A']]]),
        paper('2010D', 600, ['astrophysics'], [['2404', null, ['C. C']]])
    ];
    const byDistrict = papersByDistrict(papers);
    assert.equal(byDistrict.get('2404').length, 4);
    const entry = districtEntry(byDistrict.get('2404'), '2404', FIELDS);
    // All four count, though nobody at 2010A's Goddard place was confirmed
    assert.deepEqual(entry.institutions, [{ name: 'Goddard', papers: 3 }, { name: 'Small', papers: 1 }]);
    assert.deepEqual(entry.papers.map(({ bibcode }) => bibcode), ['2010B', '2010C', '2010D']);
    assert.equal(entry.papers[0].local, null);
    assert.deepEqual(entry.papers[0].localInstitutions, ['Goddard']);
    assert.deepEqual(entry.papers[1].local.map(({ institution }) => institution), ['Goddard', 'Small']);
    assert.equal(entry.papers[1].localCount, 2); // A. A has two institutions and counts once
    assert.equal(entry.papers[1].weight, 35);
    assert.equal(entry.papers[2].local[0].institution, null);
});

test('missionPapers joins the published papers to where their authors worked', () => {
    const papers = missionPapers(
        { id: 'm', division: 'earth' },
        { columns: { bibcode: ['2010A', '2011B'], title: ['T', 'U'], year: [2010, 2011], citations: [5, null] } },
        { institutions: ['X'], otherDivisions: { '2010A': ['astrophysics'] }, papers: { '2010A': [9, [['2404', 0, 'A. A; B. B'], ['0628', null, null], ['0802', 0, '']]] } }
    );
    assert.deepEqual(papers[0].divisions, ['earth', 'astrophysics']);
    assert.deepEqual(papers[0].places, [['2404', 'X', ['A. A', 'B. B'], 0], ['0628', null, null, null], ['0802', 'X', [], 0]]);
    assert.deepEqual([papers[1].citations, papers[1].places], [0, []]);
    // Older files without Science Mission Impact's bibliographic columns still load
    assert.deepEqual([papers[0].pubdate, papers[0].firstAuthor, papers[0].doi], [null, null, null]);

    const [full] = missionPapers(
        { id: 'm', division: 'earth' },
        { columns: { bibcode: ['2004A'], title: ['T'], year: [2004], citations: [3], pubdate: ['2004-12-00'], first_author: ['Squyres, S. W.'], doi: ['10.1/x'] } },
        { institutions: [], otherDivisions: {}, papers: {} }
    );
    assert.deepEqual([full.pubdate, full.firstAuthor, full.doi], ['2004-12-00', 'Squyres, S. W.', '10.1/x']);
});

test('a district\'s bibliography holds every paper it counts, in any of three orders', () => {
    const dated = (bibcode, citations, pubdate, places) => ({ ...paper(bibcode, citations, ['earth'], places), pubdate });
    const papers = [
        dated('2010A', 900, '2010-03-00', [['2404', 'Goddard', []], ['0628', 'JPL', ['Z. Z']]]),
        dated('2012B', 800, '2012-01-00', [['2404', 'Goddard', null]]),
        dated('2010C', 700, '2010-11-00', [['2404', 'Small', ['A. A']], ['2404', 'Goddard', ['B. B', 'A. A']]]),
        dated('2010D', 900, '2010-03-00', [['0628', 'JPL', ['Y. Y']]])
    ];
    const listed = districtPapers(papers, '2404');
    // 2010A counts here though nobody at Goddard was confirmed, so it is listed
    assert.deepEqual(listed.map(({ bibcode }) => bibcode), ['2010A', '2012B', '2010C']);
    assert.deepEqual([listed[0].local, listed[0].localInstitutions], [null, ['Goddard']]);
    assert.equal(listed[2].localCount, 2);

    const order = key => sortPapers(listed, key).map(({ bibcode }) => bibcode);
    assert.deepEqual(order('newest'), ['2012B', '2010C', '2010A']);
    assert.deepEqual(order('oldest'), ['2010A', '2010C', '2012B']);
    assert.deepEqual(order('cited'), ['2010A', '2012B', '2010C']);
    // Equal dates and citations fall back to the bibcode, either way round
    const ties = districtPapers(papers, '0628');
    assert.deepEqual(sortPapers(ties, 'oldest').map(({ bibcode }) => bibcode), ['2010A', '2010D']);
    assert.deepEqual(sortPapers(ties, 'cited').map(({ bibcode }) => bibcode), ['2010D', '2010A']);
});

test('a mission with no papers says why', () => {
    assert.equal(noPapersText({ name: 'Kepler', papers: 4609 }), '');
    assert.equal(noPapersText({ name: 'Glory', papers: 0, failed: true }),
        'Glory was lost before it returned science and produced no publications.');
    assert.equal(noPapersText({ name: 'GeneSat', papers: 0 }),
        'Science Mission Impact found no peer-reviewed publications from GeneSat.');
});

test('a bibliography entry names its first author, month and DOI', () => {
    assert.equal(formatPubdate({ pubdate: '2004-12-00', year: 2004 }), 'December 2004');
    assert.equal(formatPubdate({ pubdate: '2004-00-00', year: 2004 }), '2004');
    assert.equal(formatPubdate({ pubdate: null, year: 2004 }), '2004');
    assert.equal(citeAuthors({ firstAuthor: 'Squyres, S. W.', authorCount: 49 }), 'Squyres, S. W., et al.');
    assert.equal(citeAuthors({ firstAuthor: 'Squyres, S. W.', authorCount: 1 }), 'Squyres, S. W.');
    assert.equal(citeAuthors({ firstAuthor: null, authorCount: 3 }), '');
    assert.equal(doiUrl('10.1002/(SICI)1096-9837#x'), 'https://doi.org/10.1002/(SICI)1096-9837%23x');
});

// --- Districts and addresses -------------------------------------------------

test('district codes read as places, including at-large seats and delegates', () => {
    assert.equal(districtLabel('MD-04'), 'MD-04');
    assert.equal(districtLabel('WY-00'), 'WY At-Large');
    assert.equal(districtLabel('DC-98'), 'DC');
    assert.equal(districtName('MD-04'), 'Maryland’s 4th Congressional District');
    assert.equal(districtName('CA-11'), 'California’s 11th Congressional District');
    assert.equal(districtName('CA-22'), 'California’s 22nd Congressional District');
    assert.equal(districtName('TX-03'), 'Texas’ 3rd Congressional District');
    assert.equal(districtName('WY-00'), 'Wyoming’s at-large congressional district');
    assert.equal(districtName('PR-98'), 'Puerto Rico');
});

test('processDistrictRows reads what districtsToCsv writes', () => {
    const rows = processDistrictRows([
        { geoid: '2404', ...measures({ papers: 3, n50: 4.5 }) },
        { geoid: '1198', ...measures({ papers: 2 }) },
        { geoid: '7298', ...measures({ papers: 7 }) },
        { geoid: '9999', ...measures({}) }
    ]);
    // D.C. is mapped; Puerto Rico and unknown codes are not
    assert.deepEqual(rows.map(row => row.district), ['MD-04', 'DC-98']);
    assert.equal(rows[0].n50, 4.5);
    // Written alphabetically by district code, as the page lists them
    assert.deepEqual(processDistrictRows(parseCSV(districtsToCsv(rows))), [rows[1], rows[0]]);
    assert.match(districtsToCsv(rows), /^1198,DC,District of Columbia,2,.*\n2404,MD-04,Maryland,3,0,4\.5,/m);
});

test('the boxes count voting districts only, and topDistricts adds D.C. but no empty ones', () => {
    const rows = processDistrictRows([
        { geoid: '2404', ...measures({ papers: 3 }) },
        { geoid: '2403', ...measures({ papers: 5 }) },
        { geoid: '5600', ...measures({ papers: 0 }) },
        { geoid: '1198', ...measures({ papers: 9 }) }
    ]);
    const boxes = createKnowledgeValueBoxes(rows, {
        first: { title: 'NASA science missions', value: '2' }, usPapers: 17, usCitations: 12345
    });
    assert.deepEqual(boxes.map(box => box.value), ['2', '17', '12,345', '2 of 435 (0%)']);
    assert.deepEqual(boxes.map(box => box.title), [
        'NASA science missions', 'papers mapped to districts', 'citations of papers mapped to districts',
        'House districts represented'
    ]);
    assert.deepEqual(topDistricts(rows, metric('papers')).map(row => row.district), ['DC-98', 'MD-03', 'MD-04']);
});

test('hashes round-trip through parseRoute and buildRoute', () => {
    for (const [route, mission, district] of [
        ['maps', null, null], ['MD-04', null, 'MD-04'], ['mission/kepler', 'kepler', null], ['mission/kepler/MD-04', 'kepler', 'MD-04']
    ]) {
        assert.deepEqual(parseRoute(route), { tab: 'maps', mission, district });
        assert.equal(buildRoute(mission, district), route);
    }
    assert.equal(parseRoute('data').tab, 'data');
    assert.deepEqual(parseRoute('anything'), { tab: 'maps', mission: null, district: null });

    // A district's papers: every mission's, or one mission's
    assert.equal(papersRoute(null, 'MD-04'), 'districts/MD-04');
    assert.deepEqual(parseRoute('districts/MD-04'), { tab: 'papers', mission: null, district: 'MD-04' });
    assert.deepEqual(parseRoute('districts/MD4'), { tab: 'maps', mission: null, district: null });
    assert.equal(papersRoute('opportunity', 'NV-02'), 'mission/opportunity/districts/NV-02');
    assert.deepEqual(parseRoute('mission/opportunity/districts/NV-02'), { tab: 'papers', mission: 'opportunity', district: 'NV-02' });
    // A malformed one falls back to the mission's map
    assert.deepEqual(parseRoute('mission/opportunity/districts/NV2'), { tab: 'maps', mission: 'opportunity', district: null });
    assert.deepEqual(parseRoute('mission/opportunity/districts'), { tab: 'maps', mission: 'opportunity', district: null });
});

test('paperUrl escapes the ampersand in an A&A bibcode', () => {
    assert.equal(paperUrl('2016A&A...594A..13P'), 'https://scixplorer.org/abs/2016A%26A...594A..13P/abstract');
});

// --- District panel --------------------------------------------------------

test('the panel escapes names and titles, and shortens long author lists', () => {
    const explorer = Object.create(DistrictExplorer.prototype);
    const authors = ['A. <b>', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
    const html = explorer.renderPaper({
        bibcode: '2020X"Y', title: 'Is x < y?', year: 2020, citations: 1, weight: 12.4,
        authorCount: 1200, localCount: 8, local: [{ institution: 'AT&T', authors }]
    });
    assert.match(html, /Is x &lt; y\?/);
    assert.match(html, /AT&amp;T/);
    assert.match(html, /A\. &lt;b&gt;/);
    assert.match(html, /8 of 1,200 authors worked here/);
    assert.match(html, /and 2 more/);
    assert.match(html, /Show all 8 local authors/);
    assert.match(html, /<strong>1 citation<\/strong> · 12× field median/);
});

test('the panel names no one when the records do not say who worked there', () => {
    const explorer = Object.create(DistrictExplorer.prototype);
    const html = explorer.renderPaper({
        bibcode: 'x', title: 'T', year: 2017, citations: 5, weight: 1,
        authorCount: 3677, local: null, localInstitutions: ['Example University']
    });
    assert.match(html, /Local affiliation: Example University/);
    assert.match(html, /3,677 authors/);
    assert.doesNotMatch(html, /Show all/);
});

// --- Build -----------------------------------------------------------------

test('displayName puts the family name last and leaves a team name alone', () => {
    assert.equal(displayName('Bennett, C. L.'), 'C. L. Bennett');
    assert.equal(displayName('Constancio, M., Jr.'), 'M. Constancio Jr.');
    assert.equal(displayName('Virgo Collaboration'), 'Virgo Collaboration');
});

const PLACES = [
    '{"version": 3, "papersWithoutAffiliations": 1}',
    '["2010A", 3, [["facility:gsfc", [[0, "Bennett, C. L."]]], ["facility:lab", null]]]',
    '["2011B"]'
].join('\n');
/** The archive names sites; their districts come from the references */
const sitesIn = geoid => new Map([['facility:gsfc', { geoid, name: 'Goddard' }], ['facility:lab', { geoid, name: 'Lab' }]]);
const SITES = sitesIn('2404');

function input(overrides = {}) {
    const cutoffs = [[50, 20], [10, 100], [1, 400]].map(([percent, citations]) => ({ percent, citations }));
    const columns = (...rows) => ({
        bibcode: rows.map(row => row[0]), citations: rows.map(row => row[1]),
        title: rows.map(() => 'T'), year: rows.map(() => 2010)
    });
    return {
        index: [
            { id: 'a', name: 'A', fullName: 'Mission A', division: 'astrophysics', launchYear: 2001 },
            { id: 'b', name: 'B', fullName: 'Mission B', division: 'earth', launchYear: 2002 },
            { id: 'none', name: 'N', fullName: 'Lost at launch', division: 'earth', launchYear: 2003 }
        ],
        divisions: ['astrophysics', 'earth'].map(slug => ({ slug, name: slug, stats: { lifetime: { cutoffs } } })),
        asOf: '2026-12-14',
        published: new Map([
            ['a', { asOf: '2026-12-14', columns: columns(['2010A', 100], ['2011B', 5]) }],
            ['b', { asOf: '2026-12-14', columns: columns(['2010A', 101], ['2026C', 1]) }]
        ]),
        located: parsePlaces(PLACES, SITES),
        congress: 120,
        boundaries: new Set([
            ...Array.from({ length: 435 }, (_, i) =>
                ['01', '04', '06', '24', '48'][Math.floor(i / 87)] + String(i % 87).padStart(2, '0'))
        ]),
        ...overrides
    };
}

test('buildData counts a shared paper once and separates mapped and worldwide totals', () => {
    const { metadata, csv, details, missions } = buildData(input());
    assert.equal(metadata.papers, 3);
    assert.equal(metadata.mappedPapers, 1);
    assert.equal(metadata.fields.earth.c50, 20);
    assert.deepEqual(metadata.missions.map(({ papers }) => papers), [2, 2, 0]);
    assert.equal(metadata.mappedCitations, 101);
    assert.deepEqual(metadata.missions.map(({ failed }) => failed), [undefined, undefined, undefined]);
    const lost = buildData(input({ failed: new Set(['none']) })).metadata.missions.at(-1);
    assert.equal(lost.failed, true);

    const [row] = processDistrictRows(parseCSV(csv)).filter(entry => entry.district === 'MD-04');
    assert.equal(row.papers, 1);
    assert.equal(row.citations, 101); // The higher of the two divisions' counts
    assert.deepEqual(Object.keys(details), ['2404']);
    assert.deepEqual(details['2404'].papers[0].local, [{ institution: 'Goddard', authors: ['C. L. Bennett'] }]);

    assert.deepEqual([...missions.keys()], ['a', 'b']);
    assert.deepEqual(missions.get('a').otherDivisions, { '2010A': ['earth'] });
    assert.deepEqual(missions.get('a').papers['2010A'], [3, [['2404', 0, [[0, 'C. L. Bennett']]], ['2404', 1, null]]]);
});

test('buildData maps D.C. beside the 435 voting districts, and no other delegate district', () => {
    const boundaries = new Set([...input().boundaries, '1198', '7298']);
    const { csv, details, districts } = buildData(input({ boundaries, located: parsePlaces(PLACES, sitesIn('1198')) }));
    const rows = processDistrictRows(parseCSV(csv));
    assert.equal(rows.length, 436);
    assert.equal(rows.find(row => row.district === 'DC-98').papers, 1);
    assert.ok(!csv.includes('7298'));
    assert.deepEqual(Object.keys(details), ['1198']);
    assert.deepEqual([...districts.keys()], ['1198']);
    // D.C. cannot stand in for a missing voting district
    boundaries.delete('2404');
    assert.throws(() => buildData(input({ boundaries })), /hold 434 voting districts/);
});

test('buildData writes each district\'s papers, and their citations apart', () => {
    const { districts, citations } = buildData(input());
    assert.deepEqual([...districts.keys()], ['2404']);
    const file = districts.get('2404');
    assert.deepEqual(file.institutions, ['Goddard', 'Lab']);
    // One record for a paper two missions claim, naming both
    assert.deepEqual(file.papers, [['2010A', 'T', null, null, null, 3, ['a', 'b'], [[0, [[0, 'C. L. Bennett']]], [1, null]]]]);
    // Only located papers, at the higher count
    assert.deepEqual(citations, { '2010A': 101 });

    const [paper] = districtFilePapers(file, citations);
    assert.deepEqual(paper.places, [['2404', 'Goddard', [[0, 'C. L. Bennett']]], ['2404', 'Lab', null]]);
    assert.deepEqual([paper.citations, paper.year, paper.missions], [101, 2010, ['a', 'b']]);
});

test('a district file reads back into the records its bibliography lists', () => {
    const file = {
        geoid: '2404',
        institutions: ['Goddard', 'Small'],
        papers: [
            ['2004A', 'T', '2004-12-00', 'Squyres, S. W.', '10.1/x', 49, ['opportunity', 'spirit'], [[0, 'A. A; B. B'], [1, '']]],
            ['2010B', 'U', '2011-01-00', null, null, 3, ['hst'], [[null, null]]]
        ]
    };
    const papers = districtFilePapers(file, { '2004A': 690 });
    assert.deepEqual(papers.map(({ year, citations }) => [year, citations]), [[2004, 690], [2011, 0]]);
    assert.deepEqual(papers[0].places, [['2404', 'Goddard', ['A. A', 'B. B']], ['2404', 'Small', []]]);
    const listed = districtPapers(papers, '2404');
    assert.deepEqual(listed[0].local, [{ institution: 'Goddard', authors: ['A. A', 'B. B'] }]);
    assert.deepEqual(listed[0].missions, ['opportunity', 'spirit']);
    assert.deepEqual([listed[1].local, listed[1].localInstitutions], [null, []]);
    assert.deepEqual([...missionCounts(listed)], [['opportunity', 1], ['spirit', 1], ['hst', 1]]);
});

test('buildData refuses input that does not belong together', () => {
    const stale = input();
    stale.published.get('b').asOf = '2026-12-01';
    assert.throws(() => buildData(stale), /b's papers are as of 2026-12-01/);
    assert.throws(() => buildData(input({ boundaries: new Set(['2404']) })), /hold 1 voting districts/);
    const elsewhere = parsePlaces(PLACES, sitesIn('5697'));
    assert.throws(() => buildData(input({ located: elsewhere })), /unknown districts: 5697/);
    assert.throws(() => buildData(input({
        divisions: [{ slug: 'astrophysics', name: 'Astrophysics', stats: { lifetime: { cutoffs: [] } } }]
    })), /no lifetime top-50% cutoff/);
    assert.throws(() => parsePlaces('["2010A"]', SITES), /no header/);
});

test('placement rows must match the site and identify each byline position once', () => {
    assert.throws(() => parsePlaces(PLACES, new Map()), /invalid placement/);
    assert.throws(() => parsePlaces(PLACES.replace('[[0,', '[[3,'), SITES), /author position/);
    assert.throws(() => parsePlaces(PLACES.replace('[[0,', '[[0, "Other"], [0,'), SITES), /author position/);
    assert.throws(() => parsePlaces(PLACES, sitesIn('7298')), /invalid placement/);
    assert.throws(() => parsePlaces(PLACES + '\n["2010A"]', SITES), /Duplicate/);
    assert.throws(() => parsePlaces(PLACES.replace('["2011B"]', '["2011B", 2, []]'), SITES), /invalid placement/);
    // The same archive under new boundaries: a site on a district line earns none, with no repackaging
    assert.equal(parsePlaces(PLACES, sitesIn('0612')).places.get('2010A')[1][0][0], '0612');
    assert.equal(parsePlaces(PLACES, sitesIn(null)).places.get('2010A'), null);
});

test('mission site identity survives unnamed authors and repeated display names', () => {
    const records = missionPapers(
        { id: 'm', division: 'earth' },
        { columns: { bibcode: ['a', 'b'], title: ['T', 'U'], year: [2010, 2011], citations: [5, 7] } },
        { institutions: ['Lab', 'Lab'], otherDivisions: {}, papers: {
            a: [2, [['2404', 0, [[0, 'A'], [1, 'A']]], ['2404', 1, [[0, 'A']]]]],
            b: [1, [['2404', 0, null]]]
        } }
    );
    const details = districtEntry(records, '2404', FIELDS);
    assert.deepEqual(details.institutions.map(i => i.papers), [2, 1]);
    assert.equal(details.papers.find(p => p.bibcode === 'a').localCount, 2);
});

test('a missing or truncated declared lifetime table cannot silently erase a mission', t => {
    const root = mkdtempSync(join(tmpdir(), 'map-input-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, 'missions'));
    const read = () => readPublished([{ id: 'm' }], root, root);
    writeFileSync(join(root, 'missions/m.json'), JSON.stringify({ id: 'm', papersFile: { rows: 1 } }));
    assert.throws(read, /ENOENT/);
    const columns = { bibcode: ['code'], year: [2020], citations: [], title: ['Title'] };
    writeFileSync(join(root, 'm.json'), JSON.stringify({ id: 'm', rows: 1, columns }));
    assert.throws(read, /citations/);
});

// --- Published files -------------------------------------------------------
// build-data.mjs writes them together, whenever Science Mission Impact changes.

test('the published files agree with one another', () => {
    const folder = new URL('../docs/data/knowledge-map/', import.meta.url);
    const read = name => readFileSync(new URL(name, folder), 'utf8');
    const { congress, missions } = JSON.parse(read('metadata.json'));
    const rows = processDistrictRows(parseCSV(read(`${congress}-district-metrics.csv`)));
    const details = JSON.parse(read(`${congress}-district-details.json`));

    assert.deepEqual(
        readdirSync(new URL('missions/', folder)).map(name => name.replace('.json', '')).sort(),
        missions.filter(({ papers }) => papers > 0).map(({ id }) => id).sort()
    );
    // A district file for every district with papers, one paper a line
    assert.deepEqual(
        readdirSync(new URL('districts/', folder)).map(name => name.replace('.json', '')).sort(),
        rows.filter(row => row.papers > 0).map(row => row.geoid).sort()
    );
    for (const row of rows.filter(entry => entry.papers > 0)) {
        const lines = read(`districts/${row.geoid}.json`).trimEnd().split('\n').length;
        assert.equal(lines - 2, row.papers, `${row.district}'s file and papers disagree`);
    }
    const { mappedPapers } = JSON.parse(read('metadata.json'));
    assert.equal(Object.keys(JSON.parse(read('citations.json'))).length, mappedPapers);
    assert.equal(new Set(rows.map(row => row.geoid)).size, rows.length);
    for (const row of rows) {
        const entry = details[row.geoid];
        assert.equal(Boolean(entry), row.papers > 0, `${row.district} papers and details disagree`);
        if (!entry) continue;
        assert.ok(entry.institutions.length <= 3 && entry.papers.length <= 5);
        assert.ok(entry.institutions.every(({ papers }) => papers <= row.papers));
        const weights = entry.papers.map(({ weight }) => weight);
        assert.deepEqual(weights, [...weights].sort((a, b) => b - a), `${row.district} is out of order`);
        for (const listed of entry.papers) {
            assert.ok(listed.title && listed.year);
            if (listed.local) assert.ok(listed.localCount >= 1 && listed.localCount <= listed.authorCount);
        }
    }
});
