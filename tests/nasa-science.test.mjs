import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { formatCurrency, parseCurrency } from '../docs/shared/js/utils.js';
import {
    extractFiscalYears,
    processScienceRows,
    fillMissingDistricts,
    computeScienceStats
} from '../docs/nasa-science/js/science-data.js';
import { DataTable } from '../docs/shared/js/components/data-table.js';

test('formatCurrency formats positive, zero, negative de-obligations, and invalid values', () => {
    assert.equal(formatCurrency(0, false), '$0');
    assert.equal(formatCurrency(1234567, false), '$1,234,567');
    assert.equal(formatCurrency(1500000, true), '$1.5M');
    assert.equal(formatCurrency(-19174, false), '-$19,174');
    assert.equal(formatCurrency(-541, true), '-$541');
    assert.equal(formatCurrency(-1250000, true), '-$1.3M');
    assert.equal(formatCurrency(null), 'N/A');
    assert.equal(formatCurrency(NaN), 'N/A');
});

test('parseCurrency round-trips negative formatted currency for sorting', () => {
    assert.equal(parseCurrency('-$19,174'), -19174);
    assert.equal(parseCurrency('$0'), 0);
    assert.equal(parseCurrency('$1,234,567'), 1234567);
});

test('extractFiscalYears returns descending years from fy_XXXX_obligations headers', () => {
    const row = {
        state: 'CA',
        district: 'CA-37',
        fy_2024_obligations: '100',
        fy_2026_obligations: '300',
        fy_2025_obligations: '200',
        notes: 'ignored'
    };
    assert.deepEqual(extractFiscalYears(row), [2026, 2025, 2024]);
    assert.deepEqual(extractFiscalYears({}), []);
    assert.deepEqual(extractFiscalYears(null), []);
});

test('processScienceRows preserves negative de-obligations and filters invalid districts', () => {
    const fiscalYears = [2026, 2025, 2024];
    const districtRaw = [
        { state: 'CA', district: 'CA-08', fy_2024_obligations: '-18422.87', fy_2025_obligations: '16800.00', fy_2026_obligations: '0.00' },
        { state: 'CA', district: 'CA-37', fy_2024_obligations: '100000', fy_2025_obligations: '200000', fy_2026_obligations: '300000' },
        { state: 'DC', district: 'DC-00', fy_2024_obligations: '90000000', fy_2025_obligations: '90000000', fy_2026_obligations: '90000000' },
        { state: 'XX', district: 'INVALID', fy_2024_obligations: '100', fy_2025_obligations: '100', fy_2026_obligations: '100' }
    ];
    const stateRaw = [
        { state: 'CA', fy_2024_obligations: '100000', fy_2025_obligations: '200000', fy_2026_obligations: '300000' },
        { state: '', fy_2024_obligations: '0', fy_2025_obligations: '0', fy_2026_obligations: '0' }
    ];

    const { districtData, stateData } = processScienceRows(districtRaw, stateRaw, fiscalYears);

    assert.equal(districtData.length, 3);
    assert.equal(districtData[0].geoid, '0608');
    assert.equal(districtData[0].fy2024, -18422.87);
    assert.ok(districtData[0].average < 0);
    assert.equal(districtData[1].average, 200000);
    assert.equal(districtData[2].geoid, '1198');

    assert.equal(stateData.length, 1);
    assert.equal(stateData[0].average, 200000);
});

test('fillMissingDistricts adds $0 rows for absent districts and avoids duplicating DC/PR (98 -> 00)', () => {
    const fiscalYears = [2026, 2025, 2024];
    const districtData = [
        { state: 'WI', district: 'WI-01', fy2026: 100, fy2025: 200, fy2024: 300, average: 200, geoid: '5501' },
        { state: 'DC', district: 'DC-00', fy2026: 1000, fy2025: 1000, fy2024: 1000, average: 1000, geoid: '1100' }
    ];
    const features = [
        { properties: { STATEFP: '55', GEOID: '5501' } },
        { properties: { STATEFP: '55', GEOID: '5503' } },
        { properties: { STATEFP: '11', GEOID: '1198' } }
    ];

    const filled = fillMissingDistricts(districtData, features, fiscalYears);
    assert.equal(filled.length, 3);
    const wi03 = filled.find(d => d.district === 'WI-03');
    assert.deepEqual(wi03, {
        state: 'WI',
        district: 'WI-03',
        fy2026: 0,
        fy2025: 0,
        fy2024: 0,
        average: 0,
        geoid: '5503'
    });
    assert.equal(filled.filter(d => d.state === 'DC').length, 1);
});

test('computeScienceStats counts any state (of 50) and district+DC (of 436) with >$0 net obligations', () => {
    const fiscalYears = [2026, 2025];
    const districtData = [
        { state: 'CA', district: 'CA-37', fy2026: 1000000, fy2025: 500000 },
        { state: 'DC', district: 'DC-00', fy2026: 200000, fy2025: 100000 },
        { state: 'CA', district: 'CA-08', fy2026: -5000, fy2025: 10000 }, // net +$5,000 (> $0, even though < $300K report threshold)
        { state: 'IN', district: 'IN-03', fy2026: 2000, fy2025: -10000 }, // net -$8,000 (excluded)
        { state: 'WY', district: 'WY-00', fy2026: 0, fy2025: 0 }, // $0 (excluded)
        { state: 'PR', district: 'PR-00', fy2026: 250000, fy2025: 250000 } // territory (excluded)
    ];
    const stateData = [
        { state: 'CA', fy2026: 995000, fy2025: 510000 },
        { state: 'DC', fy2026: 200000, fy2025: 100000 },
        { state: 'PR', fy2026: 250000, fy2025: 250000 },
        { state: 'INTL', fy2026: 5000000, fy2025: 5000000 }
    ];

    const stats = computeScienceStats(districtData, stateData, fiscalYears);
    assert.equal(stats.recentFY, 2026);
    assert.equal(stats.recentFYSpending, '$1.4M');
    assert.equal(stats.districtsReached, 3); // CA-37 + DC-00 + CA-08 (excludes negative IN-03, $0 WY-00, territory PR-00)
    assert.equal(stats.totalDistrictGeographies, 436);
    assert.equal(stats.percentDistricts, Math.round((3 / 436) * 100));
    assert.equal(stats.statesCount, 1); // CA only (excludes DC, PR, and INTL)
    assert.equal(stats.totalStateGeographies, 50);
});

test('DataTable.processColumns emits data-label for mobile card headers', () => {
    const dt = Object.create(DataTable.prototype);
    const cols = dt.processColumns([
        'District',
        { name: 'FY 2026 ($)', id: 'fy2026', currency: true }
    ]);

    assert.deepEqual(cols[0].attributes(), {
        'data-column-id': 'district',
        'data-label': 'District'
    });
    assert.deepEqual(cols[1].attributes(), {
        'data-column-id': 'fy2026',
        'data-label': 'FY 2026 ($)'
    });
});

test('simplified state boundaries GeoJSON is valid, compact, and preserves long parallels', () => {
    const raw = readFileSync(new URL('../docs/data/us_states_simple.geojson', import.meta.url), 'utf8');
    const geo = JSON.parse(raw);

    assert.equal(geo.type, 'FeatureCollection');
    assert.equal(geo.features.length, 52);
    assert.ok(raw.length < 600_000, `expected <600KB, got ${raw.length} bytes`);

    // Ensure long east-west parallels (e.g., Montana's 49th parallel) were not
    // collapsed into a single chord that bows away under Albers conic projection
    const mt = geo.features.find(f => f.properties.NAME === 'Montana');
    assert.ok(mt, 'Montana feature present');
    const ring = mt.geometry.type === 'Polygon' ? mt.geometry.coordinates[0] : mt.geometry.coordinates[0][0];
    let maxSeg = 0;
    for (let i = 0; i < ring.length - 1; i++) {
        maxSeg = Math.max(maxSeg, Math.hypot(ring[i + 1][0] - ring[i][0], ring[i + 1][1] - ring[i][1]));
    }
    assert.ok(maxSeg < 1.0, `Montana border segment too long (${maxSeg.toFixed(2)} deg); would bow under Albers`);
});
