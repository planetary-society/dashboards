/**
 * NASA Knowledge Generation Map data shaping
 *
 * Pure, DOM-free functions, kept apart from app.js so that the build
 * (scripts/knowledge-map/build-data.mjs) and the root tests can import them. The
 * build measures every mission together and the page measures one mission, both
 * with the functions here, so the two views count alike.
 *
 * A paper record is
 *   { bibcode, title, year, citations, divisions, authorCount, places }
 * (plus pubdate, firstAuthor and doi on a mission's and a district's own
 * records, and on a district's the ids of its missions), with `places` a list of
 * [GEOID, institution, authors, site key]. Author entries are [position, name]
 * pairs, or null for an uncertain byline. Older cached files use plain names.
 */

import { FIPS_STATE_MAP, NON_STATE_CODES, STATE_NAMES } from '../../shared/js/constants.js';
import { escapeHtml, formatCount, formatDate } from '../../shared/js/utils.js';

/** House districts with a voting member; DC and the territories have delegates. */
export const VOTING_DISTRICTS = 435;
export const isVotingDistrict = geoid => /^\d{4}$/.test(geoid) && !geoid.endsWith('98') &&
    Boolean(FIPS_STATE_MAP[geoid.slice(0, 2)]) && !NON_STATE_CODES.includes(FIPS_STATE_MAP[geoid.slice(0, 2)]);

/** What this map shows: the voting districts, and Washington, D.C. as an area of its own that never counts toward the 435. */
export const isMappedArea = geoid => geoid === '1198' || isVotingDistrict(geoid);

const TOP_INSTITUTIONS = 3;
const TOP_PAPERS = 5;

/**
 * Light to dark greens (ColorBrewer Greens), so this map does not look like the
 * blue spending and science maps; the steps match theirs in lightness.
 */
const STEP_COLORS = ['#e5f5e0', '#a1d99b', '#74c476', '#41ab5d', '#238b45', '#005a32'];

/**
 * The map's measures, in menu order, the first shown first; `id` is the CSV
 * column. `label` is plain text, `html` its markup where they differ, and
 * `note` is markup. `breaks` are the lower bounds of the second and later
 * color steps with every mission shown. They are roughly logarithmic, because a
 * few districts hold most of the papers.
 */
export const METRICS = [
    {
        id: 'papers',
        label: 'Papers',
        breaks: [10, 50, 250, 1000, 5000],
        note: 'Papers from NASA science missions with an affiliation mapped to this district.'
    },
    {
        id: 'citations',
        label: 'Citations',
        breaks: [100, 1000, 10000, 100000, 500000],
        note: 'Lifetime citations of the district’s papers by other refereed papers.'
    },
    {
        id: 'n50',
        label: 'N50',
        html: 'N<sub>50</sub>',
        breaks: [10, 100, 1000, 10000, 30000],
        note: 'N<sub>50</sub> = papers + (refereed citations ÷ the median for papers in their NASA division). It counts both output and influence.'
    },
    {
        id: 'i_c90',
        label: 'Top-10% papers',
        breaks: [3, 10, 50, 250, 1000],
        note: 'Papers with at least as many refereed citations as the paper 10% of the way down their NASA division’s ranking.'
    },
    {
        id: 'i_c99',
        label: 'Top-1% papers',
        breaks: [2, 5, 20, 50, 150],
        note: 'Papers with at least as many refereed citations as the paper 1% of the way down their NASA division’s ranking.'
    },
    {
        id: 'h_index',
        label: 'h-index',
        breaks: [5, 20, 50, 100, 200],
        note: 'The most papers (h) in the district with at least h refereed citations each.'
    }
];

/** A measure's name as markup: N<sub>50</sub> for N50 */
export function metricLabelHtml(metric) {
    return metric.html ?? escapeHtml(metric.label);
}

/** N50 is continuous; the other measures are whole numbers. */
const isCount = metric => metric.id !== 'n50';

// --- Measuring papers -------------------------------------------------------

/**
 * Every measure of one set of distinct papers
 * @param {Array<Object>} papers - Paper records
 * @param {Object} fields - metadata.json's `fields`: division → { c50, c90, c99 }
 * @param {string} [division] - The chosen mission's division, whose cutoffs then
 *   hold for all its papers. Without one, a paper of several divisions is held
 *   to the highest of their medians in N50, as in fieldWeight(), and is a top
 *   paper if it is in any of them.
 * @returns {Object} Measure id → value
 */
export function measurePapers(papers, fields, division = null) {
    const total = { n50: 0, papers: papers.length, citations: 0, i_c90: 0, i_c99: 0, h_index: 0 };
    if (papers.length === 0) return total;

    for (const { citations, divisions } of papers) {
        const cutoffs = (division ? [division] : divisions).map(slug => fields[slug]);
        const median = Math.max(...cutoffs.map(({ c50 }) => c50));
        total.n50 += 1 + citations / median;
        total.citations += citations;
        total.i_c90 += cutoffs.some(({ c90 }) => citations >= c90) ? 1 : 0;
        total.i_c99 += cutoffs.some(({ c99 }) => citations >= c99) ? 1 : 0;
    }
    const ranked = papers.map(paper => paper.citations).sort((a, b) => b - a);
    total.h_index = ranked.filter((citations, i) => citations >= i + 1).length;
    total.n50 = Number(total.n50.toFixed(2));
    return total;
}

/**
 * A paper's citations ÷ its field's median (c50). A paper that missions of
 * several divisions claim is held to the highest of their medians.
 */
export function fieldWeight({ citations, divisions }, fields) {
    return citations / Math.max(...divisions.map(slug => fields[slug].c50));
}

/** Papers by field-weighted citations, highest first; the bibcode breaks ties */
export function rankByField(papers, fields) {
    return papers
        .map(paper => ({ paper, weight: fieldWeight(paper, fields) }))
        .sort((a, b) => b.weight - a.weight || (a.paper.bibcode < b.paper.bibcode ? -1 : 1));
}

/** Paper records by each district they have an author in: GEOID → papers */
export function papersByDistrict(papers) {
    const districts = new Map();
    for (const paper of papers) {
        for (const geoid of new Set(paper.places.map(([id]) => id))) {
            if (!districts.has(geoid)) districts.set(geoid, []);
            districts.get(geoid).push(paper);
        }
    }
    return districts;
}

/**
 * What a district's panel lists: its top institutions, by papers, and its
 * most-cited papers, weighted by field
 * @param {Array<Object>} papers - The district's paper records
 * @param {string} geoid
 * @param {Object} fields
 * @returns {{institutions: Array<Object>, papers: Array<Object>}}
 */
export function districtEntry(papers, geoid, fields) {
    const counts = new Map();
    for (const paper of papers) {
        const here = paper.places.filter(([id, name]) => id === geoid && name);
        for (const [key, name] of new Map(here.map(([, label, , site]) => [site ?? label, label]))) {
            counts.set(key, { name, papers: (counts.get(key)?.papers ?? 0) + 1 });
        }
    }
    const institutions = [...counts.values()]
        .sort((a, b) => b.papers - a.papers || a.name.localeCompare(b.name, 'en'))
        .slice(0, TOP_INSTITUTIONS);

    const listed = [];
    for (const { paper, weight } of rankByField(papers, fields)) {
        if (listed.length === TOP_PAPERS) break;
        const here = paper.places.filter(([id]) => id === geoid);
        const known = here.filter(([, , authors]) => authors?.length);
        const unknown = here.some(([, , authors]) => authors === null);
        // Nobody can be confirmed here, so the paper is left out of the list
        if (known.length === 0 && !unknown) continue;
        listed.push({ ...packagePaper(paper, weight), ...packageAuthors(known, here) });
    }
    return { institutions, papers: listed };
}

/** The part of a listed paper that does not depend on the district */
export function packagePaper({ bibcode, title, year, citations, authorCount }, weight) {
    return { bibcode, title, year, citations, weight: Number(weight.toFixed(2)), authorCount };
}

/** Authors grouped by host institution, most first; someone with two is in both */
function packageAuthors(known, here) {
    if (known.length === 0) {
        return { local: null, localInstitutions: here.map(([, name]) => name).filter(Boolean) };
    }
    return {
        local: known
            .map(([, institution, authors]) => ({ institution, authors: authors.map(a => Array.isArray(a) ? a[1] : a) }))
            .sort((a, b) => b.authors.length - a.authors.length),
        localCount: new Set(known.flatMap(([, , authors]) => authors.map(a => Array.isArray(a) ? a[0] : a))).size
    };
}

// --- One mission ------------------------------------------------------------

/**
 * Join a mission's papers, as Science Mission Impact publishes them, to where
 * their authors worked
 * @param {Object} mission - Entry of metadata.json's `missions`
 * @param {Object} published - science-mission-impact/data/papers/<id>.json
 * @param {Object} located - knowledge-map/missions/<id>.json
 * @returns {Array<Object>} Paper records, including those with no place
 */
export function missionPapers(mission, published, located) {
    const { bibcode, title, year, citations, pubdate, first_author: firstAuthor, doi } = published.columns;
    const { institutions, papers, otherDivisions } = located;
    return bibcode.map((code, i) => {
        const [authorCount, places] = papers[code] ?? [null, []];
        return {
            bibcode: code,
            title: title[i],
            year: year[i],
            pubdate: pubdate?.[i] ?? null,
            firstAuthor: firstAuthor?.[i] ?? null,
            doi: doi?.[i] ?? null,
            citations: citations[i] ?? 0,
            divisions: [mission.division, ...(otherDivisions[code] ?? [])],
            authorCount,
            places: places.map(([geoid, index, names]) => [
                geoid,
                institutions[index] ?? null,
                typeof names === 'string' ? names.split('; ').filter(Boolean) : names,
                index
            ])
        };
    });
}

/**
 * The map's rows with only some papers counted
 * @param {Array<Object>} districts - processDistrictRows() output, for the places
 * @param {Map<string, Array<Object>>} byDistrict - papersByDistrict() output
 */
export function measureDistricts(districts, byDistrict, fields, division = null) {
    return districts.map(({ geoid, state, district }) => ({
        geoid,
        state,
        district,
        ...measurePapers(byDistrict.get(geoid) ?? [], fields, division)
    }));
}

// --- One district, every mission --------------------------------------------

/**
 * A district's paper records, from the build's district file and citations
 * @param {Object} file - knowledge-map/districts/<GEOID>.json
 * @param {Object} citations - knowledge-map/citations.json: bibcode → citations
 * @returns {Array<Object>} Paper records with `missions` and the district's places
 */
export function districtFilePapers({ geoid, institutions, papers }, citations) {
    return papers.map(([bibcode, title, pubdate, firstAuthor, doi, authorCount, missions, places]) => ({
        bibcode,
        title,
        year: Number((pubdate ?? bibcode).slice(0, 4)),
        pubdate,
        firstAuthor,
        doi,
        citations: citations[bibcode] ?? 0,
        authorCount,
        missions,
        places: places.map(([index, names]) => [
            geoid,
            institutions[index] ?? null,
            typeof names === 'string' ? names.split('; ').filter(Boolean) : names
        ])
    }));
}

/** How many of the papers each mission has: mission id → count */
export function missionCounts(papers) {
    const counts = new Map();
    for (const { missions } of papers) {
        for (const id of missions ?? []) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
}

// --- One mission in one district -------------------------------------------

/** The bibliography's orders: value → menu label, the first the default */
export const PAPER_ORDERS = { newest: 'Newest first', oldest: 'Oldest first', cited: 'Most cited' };

/**
 * Every paper with an author in a district, as the bibliography lists it. Unlike
 * the panel's short list, it keeps the papers whose local authors could not be
 * named, so that it holds as many papers as the district counts.
 * @param {Array<Object>} papers - A mission's paper records (missionPapers())
 * @param {string} geoid
 * @returns {Array<Object>} In no particular order; see sortPapers()
 */
export function districtPapers(papers, geoid) {
    return papers.flatMap(paper => {
        const here = paper.places.filter(([id]) => id === geoid);
        if (here.length === 0) return [];
        const known = here.filter(([, , authors]) => authors?.length);
        const { bibcode, title, year, pubdate, firstAuthor, doi, citations, authorCount, missions } = paper;
        return [{
            bibcode, title, year, pubdate, firstAuthor, doi, citations, authorCount, missions: missions ?? null,
            ...packageAuthors(known, here)
        }];
    });
}

/**
 * Papers in one of PAPER_ORDERS; the bibcode breaks ties, so the order is stable
 * @param {Array<Object>} papers - districtPapers() output
 * @param {string} order - A key of PAPER_ORDERS
 */
export function sortPapers(papers, order) {
    const date = paper => paper.pubdate ?? String(paper.year);
    const oldest = (a, b) => date(a).localeCompare(date(b)) || (a.bibcode < b.bibcode ? -1 : 1);
    const compare = {
        newest: (a, b) => oldest(b, a),
        oldest,
        cited: (a, b) => b.citations - a.citations || oldest(b, a)
    }[order] ?? oldest;
    return [...papers].sort(compare);
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
    'August', 'September', 'October', 'November', 'December'];

/** "December 2004" from ADS's "2004-12-00"; the year alone where no month is given */
export function formatPubdate({ pubdate, year }) {
    const [y, month] = (pubdate ?? '').split('-').map(Number);
    return MONTHS[month - 1] && y ? `${MONTHS[month - 1]} ${y}` : String(year);
}

/** "Squyres, S. W., et al." for a paper of several authors */
export function citeAuthors({ firstAuthor, authorCount }) {
    if (!firstAuthor) return '';
    return authorCount > 1 ? `${firstAuthor}, et al.` : firstAuthor;
}

/** A DOI's address, with its slashes left readable */
export function doiUrl(doi) {
    return `https://doi.org/${encodeURIComponent(doi).replaceAll('%2F', '/')}`;
}

// --- Colors and labels ------------------------------------------------------

/**
 * Color breaks for one mission, whose numbers can be a thousandth of the total:
 * up to five round values (1, 2, 5, 10, ...) spread over the range present
 * @param {number[]} values
 * @returns {number[]|null} Ascending lower bounds, none if all values are alike;
 *   null if there are no values to color
 */
export function roundBreaks(values) {
    const present = values.filter(value => value > 0);
    if (present.length === 0) return null;
    const [min, max] = [Math.min(...present), Math.max(...present)];
    const round = [];
    for (let power = -3; power <= 7; power++) {
        for (const digit of [1, 2, 5]) {
            const value = Number(`${digit}e${power}`);
            if (value > min && value <= max) round.push(value);
        }
    }
    const most = STEP_COLORS.length - 1;
    if (round.length <= most) return round;
    return Array.from({ length: most }, (_, i) => round[Math.round(i * (round.length - 1) / (most - 1))]);
}

/**
 * The map component's color steps ({threshold, color, label}) for a measure
 * @param {Object} metric - Entry of METRICS
 * @param {number[]|null} [breaks] - Lower bounds of the second and later steps
 * @returns {Array<Object>} Lightest first
 */
export function colorSteps(metric, breaks = metric.breaks) {
    if (!breaks) return [];
    const short = value => (value >= 1000 ? `${value / 1000}K` : String(value));
    // A count below 50 is at most 49; "1K to 5K" is close enough past a thousand.
    const upper = value => short(isCount(metric) && value < 1000 ? value - 1 : value);
    const count = breaks.length + 1;

    return Array.from({ length: count }, (_, i) => {
        const low = breaks[i - 1];
        const high = breaks[i];
        let label;
        if (high === undefined) label = low === undefined ? 'Any' : `${short(low)}+`;
        else if (low === undefined) label = isCount(metric) && high === 2 ? '1' : `< ${short(high)}`;
        else label = short(low) === upper(high) ? short(low) : `${short(low)} to ${upper(high)}`;
        // Fewer steps still run from light to dark
        const color = count === 1 ? 3 : Math.round(i * (STEP_COLORS.length - 1) / (count - 1));
        return { threshold: high ?? Infinity, color: STEP_COLORS[color], label };
    });
}

/** A measure's value as the map, list and table print it */
export function formatMetric(metric, value) {
    return formatCount(Math.round(value));
}

/** "440× field median"; one decimal below ten */
export function formatWeight(weight) {
    const times = weight >= 10 ? formatCount(Math.round(weight)) : weight.toFixed(1);
    return `${times}× field median`;
}

/** "MD-04", "WY At-Large" or "DC", for a code such as MD-04, WY-00 or DC-98 */
export function districtLabel(code) {
    const [state, number] = code.split('-');
    if (number === '00') return `${state} At-Large`;
    return number === '98' ? state : code;
}

/** "Maryland’s 4th Congressional District", the line under a panel's heading */
export function districtName(code) {
    const [state, number] = code.split('-');
    const name = STATE_NAMES[state] ?? state;
    if (number === '98') return name;
    const owner = name.endsWith('s') ? `${name}’` : `${name}’s`;
    return number === '00'
        ? `${owner} at-large congressional district`
        : `${owner} ${ordinal(Number(number))} Congressional District`;
}

function ordinal(n) {
    const teen = n % 100 >= 11 && n % 100 <= 13;
    return `${n}${(!teen && { 1: 'st', 2: 'nd', 3: 'rd' }[n % 10]) || 'th'}`;
}

// --- Districts --------------------------------------------------------------

/**
 * Parsed metrics CSV → one record per district, and one for D.C., with numeric measures
 * @param {Array<Object>} rows - parseCSV() output
 * @returns {Array<Object>} `{ geoid, state, district, n50, papers, ... }`
 */
export function processDistrictRows(rows) {
    return rows
        .filter(row => isMappedArea(row.geoid))
        .map(row => {
            const state = FIPS_STATE_MAP[row.geoid.slice(0, 2)];
            return {
                geoid: row.geoid,
                state,
                // Keep at-large seats as 00.
                district: `${state}-${row.geoid.slice(2)}`,
                ...Object.fromEntries(METRICS.map(({ id }) => [id, Number(row[id]) || 0]))
            };
        });
}

/**
 * The district table as CSV text, for the published file and a mission's
 * download: alphabetical by district code, as the page lists them
 */
export function districtsToCsv(districts) {
    const columns = METRICS.map(({ id }) => id);
    return [
        ['geoid', 'district', 'state', ...columns],
        ...[...districts].sort((a, b) => (a.district < b.district ? -1 : 1)).map(row => [
            row.geoid,
            districtLabel(row.district).replace(' At-Large', '-AL'),
            STATE_NAMES[row.state],
            ...columns.map(id => row[id])
        ])
    ].map(line => line.join(',')).join('\n') + '\n';
}

/** The highest districts on a measure, leaving out any with none */
export function topDistricts(districts, metric, count = 10) {
    return districts
        .filter(row => row[metric.id] > 0)
        .sort((a, b) => b[metric.id] - a[metric.id] || a.district.localeCompare(b.district))
        .slice(0, count);
}

/** Voting districts with a paper, and their share of all 435 */
export function districtReach(districts) {
    const reached = districts.filter(row => row.papers > 0 && !NON_STATE_CODES.includes(row.state)).length;
    return { reached, percent: Math.round((reached / VOTING_DISTRICTS) * 100) };
}

/**
 * Value box configurations for ValueBox.render()
 * @param {Array<Object>} districts - Rows being mapped
 * @param {Object} counts
 * @param {Object} counts.first - The first box, the view's scope: { title, value }
 * @param {number} counts.usPapers - Papers with a mapped affiliation in the 50 states or D.C.
 * @param {number} counts.usCitations - Those papers' citations
 */
export function createKnowledgeValueBoxes(districts, { first, usPapers, usCitations }) {
    const { reached, percent } = districtReach(districts);
    return [
        { icon: 'rocket-takeoff', ...first, type: 'value' },
        { title: 'papers mapped to districts', value: formatCount(usPapers), icon: 'journal-text', type: 'recipients' },
        { title: 'citations of papers mapped to districts', value: formatCount(usCitations), icon: 'chat-quote', type: 'districts' },
        {
            title: 'House districts represented',
            value: `${formatCount(reached)} of ${VOTING_DISTRICTS} (${percent}%)`,
            icon: 'geo-alt',
            type: 'contracts'
        }
    ];
}

/**
 * Why a mission has no papers to map, as Science Mission Impact records it
 * @param {Object} mission - Entry of metadata.json's `missions`
 * @returns {string} A sentence, or '' for a mission with papers
 */
export function noPapersText({ name, papers, failed }) {
    if (papers > 0) return '';
    return failed
        ? `${name} was lost before it returned science and produced no publications.`
        : `Science Mission Impact found no peer-reviewed publications from ${name}.`;
}

// --- Addresses --------------------------------------------------------------

const DISTRICT_CODE_RE = /^[A-Z]{2}-\d{2}$/;

/**
 * Read a hash: `maps`, `data`, `about`, `MD-04`, `mission/kepler`,
 * `mission/kepler/MD-04`, or a district's bibliography (tab `papers`):
 * `districts/MD-04` for every mission, `mission/kepler/districts/MD-04` for
 * one. Anything else is the plain map.
 * @returns {{tab: string, mission: string|null, district: string|null}}
 */
export function parseRoute(route) {
    if (route === 'data' || route === 'about') return { tab: route, mission: null, district: null };
    const parts = route.split('/');
    if (parts.length === 2 && parts[0] === 'districts' && DISTRICT_CODE_RE.test(parts[1])) {
        return { tab: 'papers', mission: null, district: parts[1] };
    }
    if (parts.length === 4 && parts[0] === 'mission' && parts[1] && parts[2] === 'districts'
        && DISTRICT_CODE_RE.test(parts[3])) {
        return { tab: 'papers', mission: parts[1], district: parts[3] };
    }
    const mission = parts[0] === 'mission' && parts[1] ? parts[1] : null;
    const district = parts.at(-1);
    return { tab: 'maps', mission, district: DISTRICT_CODE_RE.test(district) ? district : null };
}

/** The hash for a mission, a district, both or neither */
export function buildRoute(mission, district) {
    return [...(mission ? ['mission', mission] : []), ...(district ? [district] : [])].join('/') || 'maps';
}

/** The hash of a district's bibliography, of one mission or (null) every one */
export function papersRoute(mission, district) {
    return mission ? `mission/${mission}/districts/${district}` : `districts/${district}`;
}

/** "December 14, 2026"; local midnight keeps the date from shifting west of UTC */
export function formatAsOf(isoDate) {
    return formatDate(`${isoDate}T00:00:00`, 'long');
}

/** A paper's page in NASA's Science Explorer */
export function paperUrl(bibcode) {
    return `https://scixplorer.org/abs/${encodeURIComponent(bibcode)}/abstract`;
}
