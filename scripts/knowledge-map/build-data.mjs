/**
 * Build the data of the NASA Knowledge Generation Map (docs/knowledge-map).
 *
 * The papers, titles, citations, missions and division cutoffs are Science
 * Mission Impact's, read from the files that dashboard publishes. This script
 * adds where the authors worked (data/knowledge-map/paper-places.jsonl.gz, from
 * the Science Mission Impact packager) and counts by congressional district. Science Mission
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

import { existsSync, mkdirSync, mkdtempSync, renameSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { FIPS_STATE_MAP } from '../../docs/shared/js/constants.js';
import {
    VOTING_DISTRICTS, isMappedArea, isVotingDistrict,
    districtEntry,
    districtsToCsv,
    measureDistricts,
    papersByDistrict
} from '../../docs/knowledge-map/js/knowledge-data.js';
import { membershipHash, loadReferences, placementInputs } from './references.mjs';
import { assertColumnLengths } from '../../science-mission-impact/scripts/lib/papers.mjs';
import { cleanTitle } from '../../science-mission-impact/scripts/lib/text.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const GENERATED = join(ROOT, 'science-mission-impact/src/lib/data/generated');
const PUBLISHED = join(ROOT, 'docs/science-mission-impact/data/papers');
const PLACES = join(ROOT, 'data/knowledge-map/paper-places.jsonl.gz');
const OUTPUT = join(ROOT, 'docs/data/knowledge-map');

const readJson = path => JSON.parse(readFileSync(path, 'utf8'));

/** "Bennett, C. L." → "C. L. Bennett"; a team's name has no comma and stays. */
export function displayName(name) {
    const [last, first, ...suffix] = cleanTitle(name).split(/\s*,\s*/);
    return [first, last, ...suffix].filter(Boolean).join(' ').replaceAll(';', ',');
}

/**
 * Read the author locations: a header line, then one line a paper,
 * [bibcode] or [bibcode, author count, [[site id, [[position, name], ...] or null]]].
 * The archive names sites only. Each site's district and name come from the
 * references here, so new boundaries or a moved point need only this build.
 * @param {string} text
 * @param {Map} sites Reference sites: id → { geoid, name }; a null geoid earns no district
 * @returns {{header: Object, places: Map<string, Array|null>}} Null means no mapped site.
 *   A place is [GEOID, institution, [[position, display name], ...] or null, site id]
 */
export function parsePlaces(text, sites) {
    const [first, ...lines] = text.trim().split('\n');
    const header = JSON.parse(first);
    if (header.version !== 3) throw new Error('The author locations have no header');
    const places = new Map();
    for (const line of lines) {
        const row = JSON.parse(line);
        const [bibcode, authorCount, found] = row;
        if (typeof bibcode !== 'string' || !bibcode || places.has(bibcode)) throw new Error(`Duplicate or missing placement key ${bibcode}`);
        if (row.length === 1) {
            places.set(bibcode, null);
            continue;
        }
        if (row.length !== 3 || !Array.isArray(found) || !found.length ||
            (authorCount !== null && (!Number.isSafeInteger(authorCount) || authorCount < 0))) {
            throw new Error(`${bibcode}: invalid placement row`);
        }
        const seen = new Set();
        const located = found.map(([site, authors]) => {
            const reference = sites.get(site);
            if (!reference?.name || seen.has(site) ||
                (reference.geoid !== null && !isMappedArea(reference.geoid)) ||
                (authors !== null && (!Array.isArray(authors) || !authors.length))) {
                throw new Error(`${bibcode}: invalid placement`);
            }
            seen.add(site);
            const positions = new Set();
            const names = authors && authors.map(author => {
                const [position, name] = author;
                if (!Number.isSafeInteger(position) || position < 0 || position >= authorCount || positions.has(position) || !name) {
                    throw new Error(`${bibcode}: invalid local author position`);
                }
                positions.add(position);
                return [position, displayName(name)];
            });
            return [reference.geoid, reference.name, names, site];
        }).filter(([geoid]) => geoid !== null);
        places.set(bibcode, located.length ? [authorCount, located] : null);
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
 * @param {number} input.congress - The Congress the references' districts belong to
 */
export function buildData({ index, divisions, asOf, published, located, boundaries, congress, boundarySha256, failed = new Set() }) {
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

    // The one place the boundary file is checked: 435 voting districts, no more, beside D.C.
    const geoids = [...boundaries].filter(isMappedArea).sort();
    const voting = geoids.filter(isVotingDistrict).length;
    const districts = geoids.map(geoid => {
        const state = FIPS_STATE_MAP[geoid.slice(0, 2)];
        return { geoid, state, district: `${state}-${geoid.slice(2)}` };
    });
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
    const citations = Object.fromEntries(usPapers
        .sort((a, b) => (a.bibcode < b.bibcode ? -1 : 1))
        .map(({ bibcode, citations: count }) => [bibcode, count]));
    const metadata = {
        lastUpdated: asOf,
        congress,
        papers: all.length,
        mappedPapers: usPapers.length,
        mappedCitations: usPapers.reduce((sum, paper) => sum + paper.citations, 0),
        papersWithoutAffiliations: header.papersWithoutAffiliations,
        directoryHashes: header.directories,
        boundarySha256,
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

/** Number sites locally so the public files carry only the names they display. */
function siteIndex() {
    const institutions = [];
    const numbers = new Map();
    function number(site, name) {
        if (!numbers.has(site)) numbers.set(site, institutions.push(name) - 1);
        return numbers.get(site);
    }
    return { institutions, number };
}

/**
 * districts/<geoid>.json: each paper as [bibcode, title, pubdate, first author,
 * DOI, author count, mission ids, places], a place being [institution number,
 * local author positions and display names or null]. Citations are in citations.json.
 */
function districtFile(geoid, papers) {
    const { institutions, number } = siteIndex();
    const rows = [...papers]
        .sort((a, b) => (a.bibcode < b.bibcode ? -1 : 1))
        .map(({ bibcode, title, pubdate, firstAuthor, doi, authorCount, missions, places }) => [
            bibcode, title, pubdate, firstAuthor, doi, authorCount, missions,
            places.filter(([id]) => id === geoid).map(([, institution, authors, site]) => [number(site, institution), authors])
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
    const { institutions, number } = siteIndex();
    const located = {};
    const otherDivisions = {};
    for (const code of codes) {
        const { authorCount, places, divisions } = papers.get(code);
        const others = divisions.filter(slug => slug !== division);
        if (others.length) otherDivisions[code] = others;
        if (!places.length) continue;
        located[code] = [authorCount, places.map(([geoid, institution, authors, site]) => [geoid, number(site, institution), authors])];
    }
    return { institutions, otherDivisions, papers: located };
}

/** Write a JSON object with one entry a line, so a refresh diffs by entry */
function lines(object) {
    return `{\n${Object.entries(object).map(([key, value]) => `${JSON.stringify(key)}:${JSON.stringify(value)}`).join(',\n')}\n}\n`;
}

/** Validate the fixed catalog before touching either published dashboard. */
export function readPublished(index, generated, published) {
    const files = new Map();
    const failed = new Set();
    for (const { id } of index) {
        const mission = readJson(join(generated, 'missions', id + '.json'));
        if (mission.id !== id) throw new Error(`${id}: wrong mission document`);
        if (mission.meta?.failed) failed.add(id);
        const file = join(published, id + '.json');
        if (mission.papersFile === null && !existsSync(file)) continue;
        const doc = readJson(file);
        if (doc.id !== id || !Number.isSafeInteger(doc.rows) || doc.rows <= 0 ||
            doc.rows !== mission.papersFile?.rows || !['bibcode', 'year', 'citations', 'title'].every(k => Array.isArray(doc.columns[k])) ||
            Object.values(doc.columns).some(values => !Array.isArray(values)) ||
            new Set(doc.columns.bibcode).size !== doc.rows || doc.columns.bibcode.some(code => !code)) {
            throw new Error(`${id}: published paper table does not match mission`);
        }
        assertColumnLengths(doc);
        files.set(id, doc);
    }
    return { published: files, failed };
}

function prepareBuild({ generated = GENERATED, published = PUBLISHED, places = PLACES } = {}) {
    const refs = loadReferences();
    const located = parsePlaces(gunzipSync(readFileSync(places)).toString('utf8'), refs.sites);
    const { header } = located;
    const asOf = readJson(join(generated, 'site.json')).asOf;
    const index = readJson(join(generated, 'index.json'));
    const inputs = readPublished(index, generated, published);
    const membership = new Map(index.map(({ id }) => [id, inputs.published.get(id)?.columns.bibcode ?? []]));
    const codes = new Set([...membership.values()].flat());
    // Districts are deliberately absent: the archive depends on the crosswalk and corrections alone
    if (header.asOf !== asOf || header.membership !== membershipHash(membership) ||
        JSON.stringify(header.references) !== JSON.stringify(placementInputs(refs)) ||
        codes.size !== located.places.size || [...codes].some(code => !located.places.has(code))) {
        throw new Error('Stale institution placements. Repackage Science Mission Impact with current references.');
    }
    const features = readJson(join(ROOT, `docs/data/${refs.congress}-us_congressional_districts.geojson`)).features;
    return buildData({
        index, asOf, located, ...inputs, boundaries: new Set(features.map(f => f.properties.GEOID)),
        congress: refs.congress, boundarySha256: refs.boundarySha256,
        divisions: readdirSync(join(generated, 'divisions')).sort().filter(f => f.endsWith('.json'))
            .map(name => readJson(join(generated, 'divisions', name)))
    });
}

/** Serialize to a sibling directory. The previous map stays intact on staging errors. */
export function build(options = {}, sync = () => {}) {
    const { metadata, csv, details, missions, districts, citations } = prepareBuild(options);
    const output = options.output ?? OUTPUT;
    mkdirSync(dirname(output), { recursive: true });
    const temp = mkdtempSync(join(dirname(output), '.knowledge-map-'));
    const stage = join(temp, 'ready');
    const previous = join(temp, 'previous');
    try {
        for (const folder of ['missions', 'districts']) mkdirSync(join(stage, folder), { recursive: true });
        writeFileSync(join(stage, 'metadata.json'), JSON.stringify(metadata, null, 2) + '\n');
        writeFileSync(join(stage, metadata.congress + '-district-metrics.csv'), csv);
        writeFileSync(join(stage, metadata.congress + '-district-details.json'), lines(details));
        for (const [id, data] of missions) writeFileSync(join(stage, 'missions', id + '.json'), JSON.stringify(data) + '\n');
        for (const [geoid, data] of districts) writeFileSync(join(stage, 'districts', geoid + '.json'), districtLines(data));
        writeFileSync(join(stage, 'citations.json'), lines(citations));
        sync();
        if (existsSync(output)) renameSync(output, previous);
        try {
            renameSync(stage, output);
        } catch (error) {
            if (existsSync(previous)) renameSync(previous, output);
            throw error;
        }
        if (existsSync(previous)) rmSync(previous, { recursive: true });
    } finally {
        if (!existsSync(previous)) rmSync(temp, { recursive: true, force: true });
    }
    console.log(`knowledge-map: ${metadata.mappedPapers} papers in ${Object.keys(details).length} districts, ${missions.size} missions with papers, as of ${metadata.lastUpdated}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) build();
