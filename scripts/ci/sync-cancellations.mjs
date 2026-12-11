import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { districtColumns, districtOf, field } from '../../docs/cancellations/js/panel-common.js';
import { getGeoidFromDistrict, parseCSVWithHeaders, prefixFileUrl } from '../../docs/shared/js/utils.js';

const districtFiles = ['terminations', 'descoped', 'doge_claims'];
const startOf120 = new Date('2027-01-03T17:00:00Z');
const read = (path) => readFileSync(path, 'utf8');

// Validate everything in the download directory before copying any part of
// the release. The workflow publishes the data and the SEO bake in one commit.
export function syncCancellations({ incoming, data, requestedCongress, now = new Date() }) {
    const destination = join(data, 'cancellations');
    const metadataPath = join(destination, 'metadata.json');
    const previous = JSON.parse(read(metadataPath));
    const congress = requestedCongress ? Number(requestedCongress) : previous.congress;
    if (!Number.isSafeInteger(congress) || congress < 1) throw new Error('Invalid Congress');
    if (congress === 120 && now < startOf120) throw new Error('The 120th Congress starts January 3, 2027');

    const marker = join(incoming, 'congress.json');
    const legacy = !existsSync(marker);
    const upstream = legacy ? 119 : JSON.parse(read(marker)).congress;
    if (!Number.isSafeInteger(upstream) || upstream < 1) {
        throw new Error('Invalid upstream Congress marker');
    }

    const boundaryFile = join(data, `${congress}-us_congressional_districts.geojson`);
    const { features } = JSON.parse(read(boundaryFile));
    const geoids = new Set();
    for (const { properties: { GEOID, CDSESSN } } of features) {
        if (String(congress) !== CDSESSN || !/^\d{4}$/.test(GEOID) || geoids.has(GEOID)) {
            throw new Error(`Invalid district boundary in Congress ${congress}: ${GEOID}`);
        }
        geoids.add(GEOID);
    }
    if (!geoids.size) throw new Error('Empty boundary file');

    const files = {};
    const changed = new Map();
    function stage(path, csv) {
        if (!existsSync(path) || csv !== read(path)) changed.set(path, csv);
    }
    for (const line of read(join(incoming, 'dates.tsv')).trim().split('\n')) {
        const [name, lastUpdated] = line.split('\t');
        if (!/^\w+$/.test(name) || !/^\d{4}-\d{2}-\d{2}$/.test(lastUpdated)) {
            throw new Error('Invalid file or date in download list');
        }
        // The repository checks out CSVs as LF. Upstream may publish CRLF.
        const csv = read(join(incoming, name + '.csv')).replace(/\r\n/g, '\n');
        const { headers, rows } = parseCSVWithHeaders(csv);
        const path = join(destination, name + '.csv');
        stage(path, csv);
        if (districtFiles.includes(name)) {
            const selected = districtColumns(headers, congress);
            if (!selected && upstream !== congress) {
                throw new Error(`Requested Congress ${congress}, upstream ${legacy ? 'unmarked (119)' : upstream}`);
            }
            if (!selected && legacy && now >= startOf120 && changed.has(path)) {
                throw new Error('A changed district feed now requires upstream output/congress.json');
            }
            if (!selected && !['pop', 'recipient'].some(p => headers.includes(p + '_state') && headers.includes(p + '_district'))) {
                throw new Error(`${name} is missing district columns`);
            }
            for (const row of rows) {
                const districts = selected ? [field(row, selected.pop), field(row, selected.recipient)] : [districtOf(row)];
                for (const district of districts) {
                    if (district && (!/^[A-Z]{2}-\d{2}$/.test(district) || !geoids.has(getGeoidFromDistrict(district)))) {
                        throw new Error(`${name}: district ${district} missing from Congress ${congress}`);
                    }
                }
            }
            // Browsers that cached older metadata must still get that Congress's
            // assignments. The unnumbered paths remain public download aliases.
            stage(prefixFileUrl(path, congress), csv);
        } else if (name === 'cancellations_for_convenience_awards_by_fiscal_year') {
            // Pair the historical series with its own as-of date even if a
            // browser first opens the chart after the next publication.
            stage(prefixFileUrl(path, lastUpdated), csv);
        }
        files[name] = { lastUpdated, rowCount: rows.length };
    }
    if (districtFiles.some(name => !files[name])) throw new Error('Incomplete district bundle');
    const lastUpdated = districtFiles.map(name => files[name].lastUpdated).sort().at(-1);
    const metadata = JSON.stringify({ congress, lastUpdated, files }, null, 2) + '\n';
    for (const [path, csv] of changed) writeFileSync(path, csv);
    if (metadata !== read(metadataPath)) writeFileSync(metadataPath, metadata);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    syncCancellations({ incoming: 'tmp_data', data: 'docs/data', requestedCongress: process.env.REQUESTED_CONGRESS });
}
