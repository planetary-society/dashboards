import test from 'node:test';
import assert from 'node:assert/strict';
import {
    IMPACT_REPORT_BASE_URL,
    IMPACT_REPORT_MIN_SPENDING,
    impactReportUrl,
    hasImpactReport
} from '../docs/shared/js/utils.js';

const BASE = 'https://planetary.s3.amazonaws.com/assets/impact-reports';

test('impact report constants match the published reports', () => {
    assert.equal(IMPACT_REPORT_BASE_URL, BASE);
    assert.equal(IMPACT_REPORT_MIN_SPENDING, 50000);
});

test('impactReportUrl builds the statewide URL', () => {
    assert.equal(impactReportUrl('CA'), `${BASE}/CA/CA-NASA-Science.pdf`);
});

test('impactReportUrl builds district URLs, zero-padding the number', () => {
    assert.equal(impactReportUrl('CA', '37'), `${BASE}/CA/37/CA-37-NASA-Science.pdf`);
    assert.equal(impactReportUrl('CA', '7'), `${BASE}/CA/07/CA-07-NASA-Science.pdf`);
    assert.equal(impactReportUrl('CA', 7), `${BASE}/CA/07/CA-07-NASA-Science.pdf`);
    assert.equal(impactReportUrl('CA', '07'), `${BASE}/CA/07/CA-07-NASA-Science.pdf`);
});

test("impactReportUrl gives the state URL for '', undefined and '00' (at-large)", () => {
    const state = `${BASE}/WY/WY-NASA-Science.pdf`;
    assert.equal(impactReportUrl('WY', ''), state);
    assert.equal(impactReportUrl('WY', undefined), state);
    assert.equal(impactReportUrl('WY', '00'), state);
});

test('impactReportUrl honours a custom base URL', () => {
    const base = 'https://example.test/r';
    assert.equal(impactReportUrl('TX', '', base), `${base}/TX/TX-NASA-Science.pdf`);
    assert.equal(impactReportUrl('TX', '9', base), `${base}/TX/09/TX-09-NASA-Science.pdf`);
});

test('hasImpactReport reads processed fyYYYY keys', () => {
    assert.equal(hasImpactReport({ district: 'CA-37', fy2023: 0, fy2024: 900000 }), true);
    assert.equal(hasImpactReport({ district: 'CA-08', fy2023: 10, fy2024: 49999 }), false);
});

test('hasImpactReport reads raw fy_YYYY_obligations CSV keys', () => {
    assert.equal(hasImpactReport({ state: 'CA', fy_2024_obligations: 900000 }), true);
    assert.equal(hasImpactReport({ state: 'CA', fy_2024_obligations: 10 }), false);
});

test('hasImpactReport accepts numeric strings', () => {
    assert.equal(hasImpactReport({ fy_2024_obligations: '70000.50' }), true);
    assert.equal(hasImpactReport({ fy_2024_obligations: '49999' }), false);
});

test('hasImpactReport threshold is inclusive', () => {
    assert.equal(hasImpactReport({ fy2024: 50000 }), true);
    assert.equal(hasImpactReport({ fy2024: 49999.99 }), false);
});

test('hasImpactReport is false for a row with no fiscal-year keys', () => {
    // `average` and other numeric fields must not count
    assert.equal(hasImpactReport({ district: 'CA-10', average: 1e9 }), false);
});

test('hasImpactReport honours a custom threshold', () => {
    assert.equal(hasImpactReport({ fy2024: 100 }, 100), true);
    assert.equal(hasImpactReport({ fy2024: 99 }, 100), false);
});
