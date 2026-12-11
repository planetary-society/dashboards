import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syncCancellations } from '../scripts/ci/sync-cancellations.mjs';
import { parseCSV } from '../docs/shared/js/utils.js';
import { normalizeAwards } from '../docs/cancellations/js/terminations.js';
import { renderDistrictPage } from '../scripts/bake/templates.mjs';

const read = path => readFileSync(path, 'utf8');
const header = 'award_id,pop_state,pop_district,recipient_state,recipient_district\n';
const beforeTransition = new Date('2026-12-11T18:00:00Z');
const dataFiles = ['terminations', 'descoped', 'doge_claims', 'cancellations_for_convenience_awards_by_fiscal_year'];

function fixture(t) {
    const data = mkdtempSync(join(tmpdir(), 'cancellations-geography-'));
    t.after(() => rmSync(data, { recursive: true, force: true }));
    const dest = join(data, 'cancellations');
    const incoming = join(data, 'incoming');
    mkdirSync(dest);
    mkdirSync(incoming);
    const metadata = join(dest, 'metadata.json');
    writeFileSync(metadata, '{"congress":119,"lastUpdated":"2026-12-10"}');
    for (const congress of [119, 120]) {
        const features = ['0601', '0602', '1198', '0200'].map(GEOID => ({
            properties: { GEOID, CDSESSN: String(congress) }
        }));
        writeFileSync(join(data, congress + '-us_congressional_districts.geojson'), JSON.stringify({ features }));
    }
    for (const name of dataFiles) writeFileSync(join(incoming, name + '.csv'), header);
    writeFileSync(join(incoming, 'dates.tsv'), dataFiles.map(name => name + '\t2026-12-10').join('\n'));
    const awards = join(incoming, 'terminations.csv');
    writeFileSync(awards, header + 'RELOCATED,CA,01,,\nAT-LARGE,AK,00,,\nDELEGATE,,,DC,98\nUNLOCATED,,,,\n');
    const marker = join(incoming, 'congress.json');
    const sync = (requestedCongress, now = new Date('2027-01-03T17:00:00Z')) =>
        syncCancellations({ data, incoming, requestedCongress, now });
    return { data, incoming, dest, metadata, marker, awards, sync };
}

test('release selection moves an award only with a matching bundle and persists for the daily sync', t => {
    const { dest, metadata, marker, awards, sync } = fixture(t);
    sync(undefined, beforeTransition);
    const deployed = join(dest, 'terminations.csv');
    const previous = read(deployed);
    const before = read(metadata);
    assert.equal(JSON.parse(before).congress, 119);
    const reassigned = previous.replace('RELOCATED,CA,01', 'RELOCATED,CA,02');
    writeFileSync(awards, reassigned);
    assert.throws(() => sync(), /requires upstream/);
    assert.throws(() => sync(120), /unmarked/);
    writeFileSync(marker, '{"congress":120}');
    assert.throws(() => sync(), /Requested Congress 119/);
    assert.throws(() => sync(120, new Date('2027-01-03T16:59:59Z')), /starts January 3/);
    assert.equal(read(metadata), before);
    assert.equal(read(deployed), previous);
    sync(120);
    const after = read(metadata);
    assert.equal(JSON.parse(after).congress, 120);
    assert.equal(read(join(dest, '119-terminations.csv')), previous);
    assert.equal(read(join(dest, '120-terminations.csv')), reassigned);
    assert.equal(read(deployed), reassigned);
    for (const name of ['descoped', 'doge_claims']) {
        assert.equal(read(join(dest, '119-' + name + '.csv')), header);
        assert.equal(read(join(dest, '120-' + name + '.csv')), header);
    }
    const rows = normalizeAwards(parseCSV(read(deployed)), []).rows;
    assert.deepEqual(rows.map(r => r._geoid), ['0602', '0200', '1198', null]);
    const districtRows = rows.filter(row => row._district === 'CA-02');
    assert.match(renderDistrictPage({ code: 'CA-02', awardRows: districtRows }), /RELOCATED/);
    sync();
    assert.equal(read(metadata), after);
});

test('metadata selects both district fields independently of the upstream aliases', t => {
    const { sync, incoming, marker, metadata, dest, awards } = fixture(t);
    writeFileSync(marker, '{"congress":119}');
    const csv = 'award_id,total_obligated,total_potential_value,pop_state,pop_district,' +
        '119th_pop_district,119th_recipient_district,120th_pop_district,120th_recipient_district\n' +
        'MOVED,1,2,AK,00,CA-01,AK-00,CA-02,AK-00\n' +
        'FALLBACK,1,2,AK,00,,CA-02,,DC-98\n' +
        'UNKNOWN,1,2,AK,00,,,AK-00,\n';
    for (const name of dataFiles.slice(0, 3)) writeFileSync(join(incoming, name + '.csv'), csv);
    function assignments() {
        const { congress } = JSON.parse(read(metadata));
        const rows = parseCSV(read(join(dest, congress + '-descoped.csv')));
        return normalizeAwards([], rows, congress).descoped.map(row => row._geoid);
    }
    sync();
    assert.deepEqual(assignments(), ['0601', '0602', null]);
    sync(120);
    assert.deepEqual(assignments(), ['0602', '1198', '0200']);
    writeFileSync(awards, csv.replace('120th_recipient_district', 'other'));
    assert.throws(() => sync(), /district columns for Congress 120/);
    writeFileSync(awards, csv.replace('CA-02,AK-00', 'CA-02,CA-99'));
    assert.throws(() => sync(), /CA-99/);
    assert.equal(read(join(dest, '120-terminations.csv')), csv);
});

test('a selection-only release updates metadata even for byte-identical CSVs', t => {
    const { sync, marker, metadata } = fixture(t);
    sync(undefined, beforeTransition);
    sync(); // An unchanged unmarked 119 feed is still usable after January 3.
    writeFileSync(marker, '{"congress":120}');
    sync(120);
    assert.equal(JSON.parse(read(metadata)).congress, 120);
});

test('a marked 119th feed can continue refreshing awards after January 3', t => {
    const { sync, marker, awards, dest, metadata } = fixture(t);
    sync(undefined, beforeTransition);
    writeFileSync(marker, '{"congress":119}');
    const updated = read(awards) + 'NEW,AK,00,,\n';
    writeFileSync(awards, updated.replaceAll('\n', '\r\n'));
    sync();
    assert.equal(read(join(dest, 'terminations.csv')), updated);
    assert.equal(JSON.parse(read(metadata)).congress, 119);
});

test('a fiscal-year refresh keeps the old series paired with its source date', t => {
    const { dest, incoming, metadata, sync } = fixture(t);
    const name = 'cancellations_for_convenience_awards_by_fiscal_year';
    const csv = 'fiscal_year,terminated_awards\n2026,26\n';
    writeFileSync(join(incoming, name + '.csv'), csv);
    sync(undefined, beforeTransition);
    const dates = join(incoming, 'dates.tsv');
    writeFileSync(dates, read(dates).replace(name + '\t2026-12-10', name + '\t2027-01-05'));
    const next = csv + '2027,2\n';
    writeFileSync(join(incoming, name + '.csv'), next);
    sync();
    assert.equal(read(join(dest, '2026-12-10-' + name + '.csv')), csv);
    assert.equal(read(join(dest, '2027-01-05-' + name + '.csv')), next);
    assert.equal(read(join(dest, name + '.csv')), next);
    assert.equal(JSON.parse(read(metadata)).files[name].lastUpdated, '2027-01-05');
    assert.equal(JSON.parse(read(metadata)).lastUpdated, '2026-12-10');
});

test('missing boundaries, malformed markers, missing district columns and unmatched IDs fail before copying', t => {
    const { data, incoming, dest, marker, metadata, awards, sync } = fixture(t);
    sync(undefined, beforeTransition);
    const before = read(metadata);
    const original = read(awards);
    writeFileSync(marker, '{}');
    assert.throws(() => sync(), /upstream/);
    writeFileSync(marker, '{"congress":120}');
    writeFileSync(awards, header + 'UNKNOWN,CA,99,,\n');
    assert.throws(() => sync(120), /CA-99/);
    writeFileSync(awards, original);
    writeFileSync(join(incoming, 'doge_claims.csv'), 'claim_type,recipient\n');
    assert.throws(() => sync(120), /district columns/);
    rmSync(join(data, '120-us_congressional_districts.geojson'));
    assert.throws(() => sync(120), /ENOENT/);
    assert.equal(read(join(dest, 'terminations.csv')), original);
    assert.equal(read(metadata), before);
});

test('both numbered boundary assets use consistent Census GEOIDs and geographic coverage', () => {
    const ids = [119, 120].map(congress => {
        const url = new URL(`../docs/data/${congress}-us_congressional_districts.geojson`, import.meta.url);
        const { features } = JSON.parse(read(url));
        const geoids = new Set();
        for (const { properties: p, geometry } of features) {
            assert.equal(p.CDSESSN, String(congress));
            assert.equal(p.GEOID, p.STATEFP + p[`CD${congress}FP`]);
            assert.ok(geometry.coordinates.length);
            geoids.add(p.GEOID);
        }
        assert.equal(geoids.size, features.length);
        for (const id of ['0200', '0601', '1198', '7298']) assert.ok(geoids.has(id));
        return geoids;
    });
    assert.deepEqual(ids[0], ids[1]);
});

test('the active release files match the public download aliases', () => {
    const dir = new URL('../docs/data/cancellations/', import.meta.url);
    const { congress, files } = JSON.parse(read(new URL('metadata.json', dir)));
    for (const name of ['terminations', 'descoped', 'doge_claims']) {
        assert.equal(read(new URL(`${congress}-${name}.csv`, dir)), read(new URL(name + '.csv', dir)));
    }
    const fy = 'cancellations_for_convenience_awards_by_fiscal_year';
    assert.equal(read(new URL(`${files[fy].lastUpdated}-${fy}.csv`, dir)), read(new URL(fy + '.csv', dir)));
});
