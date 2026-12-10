import test from 'node:test';
import assert from 'node:assert/strict';
import {
    IMPACT_REPORT_BASE_URL,
    IMPACT_REPORT_MIN_SPENDING,
    impactReportUrl,
    congressFileUrl,
    scienceCsvUrl,
    hasImpactReport
} from '../docs/shared/js/utils.js';

const BASE = 'https://planetary.s3.amazonaws.com/assets/impact-reports';

test('impact report constants match the published reports', () => {
    assert.equal(IMPACT_REPORT_BASE_URL, BASE);
    assert.equal(IMPACT_REPORT_MIN_SPENDING, 300000);
});

test('impactReportUrl builds the statewide URL', () => {
    assert.equal(impactReportUrl('CA'), `${BASE}/CA/CA-NASA-Science.pdf`);
    assert.equal(impactReportUrl('CA', undefined, undefined, 119), `${BASE}/CA/119-CA-NASA-Science.pdf`);
});

test('impactReportUrl builds district URLs, zero-padding the number', () => {
    assert.equal(impactReportUrl('CA', '37'), `${BASE}/CA/37/CA-37-NASA-Science.pdf`);
    assert.equal(impactReportUrl('CA', '7'), `${BASE}/CA/07/CA-07-NASA-Science.pdf`);
    assert.equal(impactReportUrl('CA', 7), `${BASE}/CA/07/CA-07-NASA-Science.pdf`);
    assert.equal(impactReportUrl('CA', '07'), `${BASE}/CA/07/CA-07-NASA-Science.pdf`);
    assert.equal(impactReportUrl('CA', '37', undefined, 119), `${BASE}/CA/37/119-CA-37-NASA-Science.pdf`);
    assert.equal(impactReportUrl('CA', 7, undefined, 119), `${BASE}/CA/07/119-CA-07-NASA-Science.pdf`);
});

test("impactReportUrl gives the state URL for '', undefined and '00' (at-large)", () => {
    const state = `${BASE}/WY/WY-NASA-Science.pdf`;
    assert.equal(impactReportUrl('WY', ''), state);
    assert.equal(impactReportUrl('WY', undefined), state);
    assert.equal(impactReportUrl('WY', '00'), state);
    assert.equal(impactReportUrl('WY', '00', undefined, 119), `${BASE}/WY/119-WY-NASA-Science.pdf`);
});

test('impactReportUrl honours a custom base URL and congress prefix', () => {
    const base = 'https://example.test/r';
    assert.equal(impactReportUrl('TX', '', base), `${base}/TX/TX-NASA-Science.pdf`);
    assert.equal(impactReportUrl('TX', '9', base), `${base}/TX/09/TX-09-NASA-Science.pdf`);
    assert.equal(impactReportUrl('TX', '', base, 120), `${base}/TX/120-TX-NASA-Science.pdf`);
    assert.equal(impactReportUrl('TX', '9', base, 120), `${base}/TX/09/120-TX-09-NASA-Science.pdf`);
});

test('congressFileUrl / scienceCsvUrl prefix filenames with the congress number when provided', () => {
    const csv = '../data/science/NASA-district-Science-summary.csv';
    const geo = '../data/us_congressional_districts.geojson';
    assert.equal(scienceCsvUrl(csv, 119), '../data/science/119-NASA-district-Science-summary.csv');
    assert.equal(congressFileUrl(geo, 120), '../data/120-us_congressional_districts.geojson');
    assert.equal(congressFileUrl(geo, null), geo);
    assert.equal(congressFileUrl(geo), geo);
    assert.equal(congressFileUrl('summary.csv', 119), '119-summary.csv');
});

test('hasImpactReport sums net obligations across processed fyYYYY keys', () => {
    assert.equal(hasImpactReport({ district: 'CA-37', fy2024: 100000, fy2025: 100000, fy2026: 100000 }), true);
    assert.equal(hasImpactReport({ district: 'CA-08', fy2024: 100000, fy2025: 100000, fy2026: 99999 }), false);
});

test('hasImpactReport reads raw fy_YYYY_obligations CSV keys', () => {
    assert.equal(hasImpactReport({ state: 'CA', fy_2024_obligations: 150000, fy_2025_obligations: 150000, fy_2026_obligations: 0 }), true);
    assert.equal(hasImpactReport({ state: 'CA', fy_2024_obligations: 100000, fy_2025_obligations: 50000, fy_2026_obligations: 10 }), false);
});

test('hasImpactReport accepts numeric strings', () => {
    assert.equal(hasImpactReport({ fy_2024_obligations: '100000', fy_2025_obligations: '100000', fy_2026_obligations: '100000.50' }), true);
    assert.equal(hasImpactReport({ fy_2024_obligations: '100000', fy_2025_obligations: '100000', fy_2026_obligations: '99999' }), false);
});

test('hasImpactReport subtracts negative deobligations from the net total', () => {
    assert.equal(hasImpactReport({ fy2024: 150000, fy2025: 200000, fy2026: -60000 }), false);
    assert.equal(hasImpactReport({ fy2024: 150000, fy2025: 200000, fy2026: -50000 }), true);
});

test('hasImpactReport only counts the three most recent fiscal years', () => {
    assert.equal(hasImpactReport({ fy2023: 500000, fy2024: 50000, fy2025: 50000, fy2026: 50000 }), false);
    assert.equal(hasImpactReport({ fy2023: -500000, fy2024: 100000, fy2025: 100000, fy2026: 100000 }), true);
});

test('hasImpactReport threshold is inclusive', () => {
    assert.equal(hasImpactReport({ fy2024: 300000 }), true);
    assert.equal(hasImpactReport({ fy2024: 299999.99 }), false);
});

test('hasImpactReport is false for a row with no fiscal-year keys', () => {
    // `average` and other numeric fields must not count
    assert.equal(hasImpactReport({ district: 'CA-10', average: 1e9 }), false);
});

test('hasImpactReport honours a custom threshold', () => {
    assert.equal(hasImpactReport({ fy2024: 60, fy2025: 40 }, 100), true);
    assert.equal(hasImpactReport({ fy2024: 60, fy2025: 39 }, 100), false);
});
