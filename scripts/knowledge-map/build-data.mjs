/**
 * Build the data of the NASA Knowledge Generation Map (docs/knowledge-map).
 *
 * The papers, titles, citations, missions and division cutoffs are Science
 * Mission Impact's, read from the files that dashboard publishes. This script
 * adds where the authors worked (data/knowledge-map/paper-places.jsonl.gz, see
 * import-places.mjs) and counts by congressional district. Science Mission
 * Impact's sync runs it, so an update there updates this map too; so does
 * .github/workflows/knowledge-map-update.yml, for an update that arrives by merge.
 *
 * Writes docs/data/knowledge-map/:
 *   metadata.json                      as-of date, Congress, missions, cutoffs
 *   <congress>-district-metrics.csv    every measure of every district
 *   <congress>-district-details.json   each district's top institutions and papers
 *   missions/<id>.json                 where the authors of a mission's papers worked;
 *                                      the page joins it to that mission's papers
 *   districts/<geoid>.json             every paper with an author in the district, for
 *                                      its bibliography; one paper a line
 *   citations.json                     every located paper's citations. Kept apart from
 *                                      the district files, so that an ordinary refresh,
 *                                      which changes citations, rewrites one file
 *
 * The output depends on the input alone, so building twice changes nothing.
 *
 * Usage: node scripts/knowledge-map/build-data.mjs
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { FIPS_STATE_MAP, NON_STATE_CODES, STATE_FIPS_MAP } from '../../docs/shared/js/constants.js';
import {
    VOTING_DISTRICTS,
    districtEntry,
    districtsToCsv,
    measureDistricts,
    papersByDistrict
} from '../../docs/knowledge-map/js/knowledge-data.js';
import { cleanTitle } from '../../science-mission-impact/scripts/lib/text.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const GENERATED = join(ROOT, 'science-mission-impact/src/lib/data/generated');
const PUBLISHED = join(ROOT, 'docs/science-mission-impact/data/papers');
export const PLACES = join(ROOT, 'data/knowledge-map/paper-places.jsonl.gz');
const OUTPUT = join(ROOT, 'docs/data/knowledge-map');

const readJson = path => JSON.parse(readFileSync(path, 'utf8'));

/** "Bennett, C. L." → "C. L. Bennett"; a team's name has no comma and stays. */
export function displayName(name) {
    const [last, first, ...suffix] = cleanTitle(name).split(/\s*,\s*/);
    return [first, last, ...suffix].filter(Boolean).join(' ').replaceAll(';', ',');
}

/**
 * Read the author locations: a header line, then one line a paper,
 * [bibcode] or [bibcode, author count, [[GEOID, institution, authors or null]]]
 * @param {string} text
 * @returns {{header: Object, places: Map<string, Array|null>}} Null: no U.S. author
 */
export function parsePlaces(text) {
    const [first, ...lines] = text.trim().split('\n');
    const header = JSON.parse(first);
    if (!header.congress) throw new Error('The author locations have no header');
    const places = new Map();
    for (const line of lines) {
        const [bibcode, authorCount, found] = JSON.parse(line);
        places.set(bibcode, found ? [authorCount, found.map(([geoid, institution, authors]) => [
            geoid,
            institution || null,
            authors && authors.map(displayName)
        ])] : null);
    }
    return { header, places };
}

/**
 * Every division's lifetime citation cutoffs, from Science Mission Impact
 * @param {Array<Object>} divisions - generated/divisions/<slug>.json
 * @returns {Object} slug → { name, c50, c90, c99 }
 */
export function readFields(divisions) {
    return Object.fromEntries(divisions.map(({ slug, name, stats }) => {
        const cutoff = percent => {
            const found = stats.lifetime.cutoffs.find(entry => entry.percent === percent)?.citations;
            if (!(found > 0)) throw new Error(`${name} has no lifetime top-${percent}% cutoff`);
            return found;
        };
        return [slug, { name, c50: cutoff(50), c90: cutoff(10), c99: cutoff(1) }];
    }));
}

/**
 * Everything the page needs, from the parsed inputs
 * @param {Object} input
 * @param {Array<Object>} input.index - generated/index.json: the missions
 * @param {Array<Object>} input.divisions - generated/divisions/*.json
 * @param {string} input.asOf - generated/site.json `asOf`
 * @param {Map<string, Object>} input.published - Mission id → its papers file
 * @param {{header: Object, places: Map}} input.located - parsePlaces() output
 * @param {Set<string>} input.boundaries - GEOIDs in the Congress's boundary file
 */
export function buildData({ index, divisions, asOf, published, located, boundaries, failed = new Set() }) {
    const fields = readFields(divisions);
    const { header, places } = located;

    // One record a paper, with every division whose missions claim it
    const papers = new Map();
    for (const { id, division } of index) {
        const file = published.get(id);
        if (!file) continue; // A mission without papers has no file
        if (file.asOf !== asOf) throw new Error(`${id}'s papers are as of ${file.asOf}, not ${asOf}`);
        const { bibcode, title, year, citations, pubdate, first_author: firstAuthor, doi } = file.columns;
        bibcode.forEach((code, i) => {
            const paper = papers.get(code);
            if (paper) {
                if (!paper.divisions.includes(division)) paper.divisions.push(division);
                if (!paper.missions.includes(id)) paper.missions.push(id);
                // Two divisions' counts can differ by a day: the higher is the newer
                paper.citations = Math.max(paper.citations, citations[i] ?? 0);
                return;
            }
            const [authorCount, found] = places.get(code) ?? [null, []];
            papers.set(code, {
                bibcode: code, title: title[i], year: year[i], citations: citations[i] ?? 0,
                pubdate: pubdate?.[i] ?? null, firstAuthor: firstAuthor?.[i] ?? null, doi: doi?.[i] ?? null,
                divisions: [division], missions: [id], authorCount, places: found
            });
        });
    }

    const geoids = [...new Set([
        ...boundaries,
        ...NON_STATE_CODES.map(code => `${STATE_FIPS_MAP[code]}98`)
    ])].sort();
    const districts = geoids.map(geoid => {
        const state = FIPS_STATE_MAP[geoid.slice(0, 2)];
        return { geoid, state, district: `${state}-${geoid.slice(2)}` };
    });
    const voting = geoids.filter(geoid => geoid.slice(2) !== '98').length;
    if (voting !== VOTING_DISTRICTS) throw new Error(`The boundaries hold ${voting} voting districts`);

    const byDistrict = papersByDistrict([...papers.values()]);
    const strays = [...byDistrict.keys()].filter(geoid => !geoids.includes(geoid));
    if (strays.length) throw new Error(`Authors placed in unknown districts: ${strays.join(', ')}`);

    const rows = measureDistricts(districts, byDistrict, fields);
    const details = Object.fromEntries(rows
        .filter(row => row.papers > 0)
        .map(row => [row.geoid, districtEntry(byDistrict.get(row.geoid), row.geoid, fields)]));

    const missions = new Map();
    for (const mission of index) {
        const codes = published.get(mission.id)?.columns.bibcode ?? [];
        if (codes.length) missions.set(mission.id, missionPlaces(mission, codes, papers));
    }

    const districtFiles = new Map([...byDistrict]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([geoid, list]) => [geoid, districtFile(geoid, list)]));

    const all = [...papers.values()];
    const usPapers = all.filter(paper => paper.places.length);
    const citations = Object.fromEntries(all
        .filter(paper => paper.places.length)
        .sort((a, b) => (a.bibcode < b.bibcode ? -1 : 1))
        .map(({ bibcode, citations: count }) => [bibcode, count]));
    const metadata = {
        lastUpdated: asOf,
        congress: header.congress,
        papers: all.length,
        papersWithUsAuthors: usPapers.length,
        citationsWithUsAuthors: usPapers.reduce((sum, paper) => sum + paper.citations, 0),
        papersWithoutAffiliations: header.papersWithoutAffiliations,
        // The commit of the code that located the authors (science-mission-citations)
        locatedWith: header.code ?? null,
        // New in Science Mission Impact since the authors were last located
        papersNotYetLocated: all.filter(paper => !places.has(paper.bibcode)).length,
        fields,
        missions: index.map(({ id, name, fullName, division, launchYear }) => ({
            id, name, fullName, division, launchYear,
            papers: published.get(id)?.columns.bibcode.length ?? 0,
            // Lost before returning science, so Science Mission Impact searched for no papers
            ...(failed.has(id) ? { failed: true } : {})
        }))
    };
    return { metadata, csv: districtsToCsv(rows), details, missions, districts: districtFiles, citations };
}

/**
 * districts/<geoid>.json: each paper as [bibcode, title, pubdate, first author,
 * DOI, author count, mission ids, places], a place being [institution number,
 * "; "-joined local authors or null]. Citations are in citations.json.
 */
function districtFile(geoid, papers) {
    const institutions = [];
    const numbers = new Map();
    const rows = [...papers]
        .sort((a, b) => (a.bibcode < b.bibcode ? -1 : 1))
        .map(({ bibcode, title, pubdate, firstAuthor, doi, authorCount, missions, places }) => [
            bibcode, title, pubdate, firstAuthor, doi, authorCount, missions,
            places.filter(([id]) => id === geoid).map(([, institution, authors]) => {
                if (institution && !numbers.has(institution)) numbers.set(institution, institutions.push(institution) - 1);
                return [institution ? numbers.get(institution) : null, authors && authors.join('; ')];
            })
        ]);
    return { geoid, institutions, papers: rows };
}

/** A district file with one paper a line, so a change diffs by paper */
function districtLines({ geoid, institutions, papers }) {
    return `{"geoid":${JSON.stringify(geoid)},"institutions":${JSON.stringify(institutions)},"papers":[\n`
        + `${papers.map(row => JSON.stringify(row)).join(',\n')}\n]}\n`;
}

/** missions/<id>.json: compact, since the largest mission has 20,000 papers */
function missionPlaces({ division }, codes, papers) {
    const institutions = [];
    const numbers = new Map();
    const located = {};
    const otherDivisions = {};
    for (const code of codes) {
        const { authorCount, places, divisions } = papers.get(code);
        const others = divisions.filter(slug => slug !== division);
        if (others.length) otherDivisions[code] = others;
        if (!places.length) continue;
        located[code] = [authorCount, places.map(([geoid, institution, authors]) => {
            if (institution && !numbers.has(institution)) numbers.set(institution, institutions.push(institution) - 1);
            return [geoid, institution ? numbers.get(institution) : null, authors && authors.join('; ')];
        })];
    }
    return { institutions, otherDivisions, papers: located };
}

/** Write a JSON object with one entry a line, so a refresh diffs by entry */
function lines(object) {
    return `{\n${Object.entries(object).map(([key, value]) => `${JSON.stringify(key)}:${JSON.stringify(value)}`).join(',\n')}\n}\n`;
}

/** Read the inputs, build, and replace the published files */
export function build() {
    const located = parsePlaces(gunzipSync(readFileSync(PLACES)).toString('utf8'));
    const { congress } = located.header;
    const index = readJson(join(GENERATED, 'index.json'));
    const { metadata, csv, details, missions, districts, citations } = buildData({
        index,
        divisions: readdirSync(join(GENERATED, 'divisions')).sort()
            .map(name => readJson(join(GENERATED, 'divisions', name))),
        asOf: readJson(join(GENERATED, 'site.json')).asOf,
        published: new Map(index
            .map(({ id }) => [id, join(PUBLISHED, `${id}.json`)])
            .filter(([, path]) => existsSync(path))
            .map(([id, path]) => [id, readJson(path)])),
        located,
        boundaries: new Set(readJson(join(ROOT, `docs/data/${congress}-us_congressional_districts.geojson`))
            .features.map(feature => feature.properties.GEOID)),
        failed: new Set(index
            .filter(({ id }) => readJson(join(GENERATED, 'missions', `${id}.json`)).meta?.failed)
            .map(({ id }) => id))
    });

    for (const folder of ['missions', 'districts']) {
        rmSync(join(OUTPUT, folder), { recursive: true, force: true });
        mkdirSync(join(OUTPUT, folder), { recursive: true });
    }
    writeFileSync(join(OUTPUT, 'metadata.json'), `${JSON.stringify(metadata, null, 2)}\n`);
    writeFileSync(join(OUTPUT, `${congress}-district-metrics.csv`), csv);
    writeFileSync(join(OUTPUT, `${congress}-district-details.json`), lines(details));
    for (const [id, data] of missions) {
        writeFileSync(join(OUTPUT, 'missions', `${id}.json`), `${JSON.stringify(data)}\n`);
    }
    for (const [geoid, data] of districts) {
        writeFileSync(join(OUTPUT, 'districts', `${geoid}.json`), districtLines(data));
    }
    writeFileSync(join(OUTPUT, 'citations.json'), lines(citations));

    console.log(`knowledge-map: ${metadata.papersWithUsAuthors.toLocaleString('en-US')} papers in `
        + `${Object.keys(details).length} districts, ${missions.size} missions with papers, as of ${metadata.lastUpdated}`);
    if (metadata.papersNotYetLocated) {
        console.warn(`knowledge-map: ${metadata.papersNotYetLocated.toLocaleString('en-US')} new papers are in no `
            + 'district until their authors are located (scripts/knowledge-map/CLAUDE.md)');
    }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) build();
