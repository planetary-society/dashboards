/**
 * NASA Science dashboard data shaping
 *
 * Pure, DOM-free functions over the parsed science summary CSVs, kept apart
 * from app.js so the root test suite can import them.
 */

import { FIPS_STATE_MAP, NON_STATE_CODES, STATE_FIPS_MAP } from '../../shared/js/constants.js';
import {
    formatCurrency,
    getGeoidFromDistrict,
    sumBy
} from '../../shared/js/utils.js';

const NON_STATE_SET = new Set(NON_STATE_CODES); // DC + 5 territories
const TERRITORY_CODES = new Set(NON_STATE_CODES.filter(code => code !== 'DC'));
const TOTAL_STATE_GEOGRAPHIES = 50; // 50 states only
const TOTAL_DISTRICT_GEOGRAPHIES = 436; // 435 House districts + DC

function isState(code) {
    return Boolean(code) && code in STATE_FIPS_MAP && !NON_STATE_SET.has(code);
}

function isStateOrDC(code) {
    return Boolean(code) && code in STATE_FIPS_MAP && !TERRITORY_CODES.has(code);
}

/**
 * Extract fiscal years from CSV headers.
 * Looks for columns matching pattern: fy_XXXX_obligations
 * @param {Object} row - First row of parsed CSV data
 * @returns {number[]} Array of fiscal years, sorted descending (newest first)
 */
export function extractFiscalYears(row) {
    if (!row || typeof row !== 'object') return [];
    return Object.keys(row)
        .filter(key => /^fy_\d{4}_obligations$/.test(key))
        .map(key => parseInt(key.match(/fy_(\d{4})_obligations/)[1], 10))
        .sort((a, b) => b - a);
}

/**
 * Numeric `fyYYYY` values and their arithmetic `average` from a raw CSV row
 * @param {Object} row - Raw CSV row
 * @param {number[]} fiscalYears - Descending fiscal years
 * @returns {Object} `{ fy2026, fy2025, ..., average }`
 */
function parseFiscalYearValues(row, fiscalYears) {
    const values = {};
    let sum = 0;
    for (const year of fiscalYears) {
        const val = parseFloat(row[`fy_${year}_obligations`]);
        const num = Number.isFinite(val) ? val : 0;
        values[`fy${year}`] = num;
        sum += num;
    }
    values.average = fiscalYears.length > 0 ? sum / fiscalYears.length : 0;
    return values;
}

/**
 * Process raw district and state CSV rows into structured records
 * @param {Array<Object>} districtRaw - Parsed district CSV rows
 * @param {Array<Object>} stateRaw - Parsed state CSV rows
 * @param {number[]} fiscalYears - Fiscal years (descending)
 * @returns {{ districtData: Array<Object>, stateData: Array<Object> }}
 */
export function processScienceRows(districtRaw, stateRaw, fiscalYears) {
    const districtData = districtRaw.map(row => {
        let geoid = getGeoidFromDistrict(row.district);
        // Census GeoJSON uses delegate code '98' for DC (1198) and PR (7298)
        if (geoid === '1100') geoid = '1198';
        else if (geoid === '7200') geoid = '7298';
        return {
            state: row.state,
            district: row.district,
            ...parseFiscalYearValues(row, fiscalYears),
            geoid
        };
    }).filter(row => row.geoid);

    const stateData = stateRaw.map(row => ({
        state: row.state,
        ...parseFiscalYearValues(row, fiscalYears)
    })).filter(row => row.state);

    return { districtData, stateData };
}

/**
 * Fill in any congressional districts present in the GeoJSON boundaries but
 * absent from the spending CSV, assigning $0 across every fiscal year.
 * Census non-voting delegate code `98` (DC, PR) is normalized to `00` so it
 * matches the CSV's `DC-00` / `PR-00` rows without duplicating them.
 *
 * @param {Array<Object>} districtData - Processed district rows from the CSV
 * @param {Array<Object>} features - GeoJSON features from us_congressional_districts.geojson
 * @param {number[]} fiscalYears - Descending fiscal years
 * @returns {Array<Object>} Complete district list (existing rows + $0 rows for absent districts)
 */
export function fillMissingDistricts(districtData, features, fiscalYears) {
    if (!Array.isArray(features) || features.length === 0) return districtData;

    const existing = new Set(districtData.map(row => row.district));
    const zeroFY = {};
    for (const year of fiscalYears) {
        zeroFY[`fy${year}`] = 0;
    }

    const filled = [...districtData];
    for (const feature of features) {
        const geoid = feature.properties?.GEOID || feature.id;
        if (!geoid || geoid.length < 4) continue;

        const state = FIPS_STATE_MAP[geoid.slice(0, 2)];
        if (!state) continue;

        const rawNum = geoid.slice(2);
        const num = rawNum === '98' ? '00' : rawNum;
        const district = `${state}-${num}`;
        if (existing.has(district)) continue;

        existing.add(district);
        filled.push({
            state,
            district,
            ...zeroFY,
            average: 0,
            geoid
        });
    }

    return filled;
}

/**
 * Compute headline summary statistics for the value boxes.
 *
 * Counts every state (of 50) and district (of 436, including DC) with positive
 * net obligations (> $0) across the dataset's fiscal years. Download link
 * eligibility is governed separately by hasImpactReport() ($300K 3-year net).
 *
 * @param {Array<Object>} districtData
 * @param {Array<Object>} stateData
 * @param {number[]} fiscalYears - Descending fiscal years
 * @returns {Object}
 */
export function computeScienceStats(districtData, stateData, fiscalYears) {
    const recentFY = fiscalYears[0];
    const hasPositiveNet = row =>
        fiscalYears.reduce((sum, year) => sum + (row[`fy${year}`] || 0), 0) > 0;

    const statesOnly = stateData.filter(row => isState(row.state));
    const districtsAndDC = districtData.filter(row =>
        isStateOrDC(row.state || row.district?.split('-')[0])
    );

    const districtCount = districtsAndDC.filter(hasPositiveNet).length;

    return {
        districtsReached: districtCount,
        percentDistricts: Math.round((districtCount / TOTAL_DISTRICT_GEOGRAPHIES) * 100),
        statesCount: statesOnly.filter(hasPositiveNet).length,
        totalDistrictGeographies: TOTAL_DISTRICT_GEOGRAPHIES,
        totalStateGeographies: TOTAL_STATE_GEOGRAPHIES,
        recentFYSpending: formatCurrency(sumBy(districtData, `fy${recentFY}`), true),
        recentFY
    };
}
