/**
 * Panel Common Module
 *
 * Shared plumbing for the cancellations dashboard's panel modules. No DOM, no
 * fetch, no state beyond a warn-once registry, so this module is safe to import
 * from both the browser dashboard and Node test runners.
 *
 * Every panel reads a different upstream CSV, but they share these problems:
 *   - a column the code wants may be missing from the file entirely, which must
 *     degrade to a single warning rather than a thrown error or a wall of noise
 *   - each Congress has separate work site and recipient district assignments
 *   - both carry a USAspending `generated_award_id` that links to the award page
 */

import { escapeAttr, escapeHtml } from '../../shared/js/utils.js';

/** Base URL for a USAspending award page */
const USASPENDING_AWARD_BASE = 'https://www.usaspending.gov/award/';

/**
 * Placeholder for a value that is absent
 *
 * Deliberately not 'N/A': `formatCurrency` returns 'N/A' for unparseable input,
 * so reusing it here would make "no data" and "bad data" indistinguishable.
 *
 * @type {string}
 */
export const MISSING = '—';

/**
 * Warn keys already emitted this session
 * @type {Set<string>}
 */
const warnedKeys = new Set();

/**
 * Log a console warning at most once per key per session
 *
 * Data problems here are per-column or per-value-shape, so a row-level loop
 * would otherwise emit the same message hundreds of times.
 *
 * @param {string} key - Dedupe key (column name, unknown value, etc.)
 * @param {string} message - Message to log the first time `key` is seen
 * @returns {void}
 */
export function warnOnce(key, message) {
    if (warnedKeys.has(key)) {
        return;
    }

    warnedKeys.add(key);
    console.warn(message);
}

/**
 * Clear the warn-once registry
 *
 * Exported for tests, which need each case to observe its own warnings.
 *
 * @returns {void}
 */
export function resetWarnings() {
    warnedKeys.clear();
}

/**
 * Read a CSV field as a trimmed string, tolerating missing columns
 *
 * The accessor every derived field goes through — one definition, so both
 * datasets treat absent columns and stray whitespace identically.
 *
 * @param {Object} row - Parsed CSV row
 * @param {string} key - Column name
 * @returns {string} Trimmed value, or '' when absent
 */
export function field(row, key) {
    return String(row?.[key] ?? '').trim();
}

/**
 * Link to an award's USAspending page
 *
 * Both datasets carry `generated_award_id` (the USAspending key), so the URL
 * shape lives here rather than per-dataset.
 *
 * @param {Object} row - Row carrying generated_award_id
 * @returns {string|null} Award page URL, or null when the key is blank
 */
export function usaspendingUrl(row) {
    const id = field(row, 'generated_award_id');
    return id ? USASPENDING_AWARD_BASE + encodeURIComponent(id) : null;
}

/**
 * Render an award ID as a USAspending link when one exists
 *
 * Lives here rather than in app.js because the baked static district pages
 * emit the same security-sensitive markup (escaping plus `noopener`) and two
 * copies of it could silently drift.
 *
 * @param {string} label - Text to show (award id)
 * @param {string|null} url - usaspendingUrl() result
 * @returns {string} HTML string
 */
export function renderAwardLink(label, url) {
    if (!label) return MISSING;
    if (!url) return escapeHtml(label);
    return `<a href="${escapeAttr(url)}" target="_blank" rel="noopener">${escapeHtml(label)}</a>`;
}

/**
 * A row's location line: 'CITY, ST' in caps ('' when unknown)
 *
 * Place of performance first, the recipient's own address as the fallback —
 * the same order `districtOf` uses, so the line under a recipient names the
 * place whose district put the award on the map.
 *
 * The fallback is per-pair, not per-field: a row with a pop state but no pop
 * city keeps 'ST' rather than borrowing a city from the recipient's address,
 * which could pair a city with a state it does not sit in.
 *
 * Lives here rather than in app.js because the baked static district pages
 * build the same subline without loading the dashboard's DOM module.
 *
 * @param {Object} row - Normalized row (either dataset)
 * @returns {string} Location line
 */
export function placeLine(row) {
    return placeFromPair(row, 'pop_city', 'pop_state')
        || placeFromPair(row, 'recipient_city', 'recipient_state');
}

/**
 * Assemble a location line from one city/state column pair
 * @param {Object} row - Parsed CSV row
 * @param {string} cityKey - City column name
 * @param {string} stateKey - State column name
 * @returns {string} 'CITY, ST', either half alone, or '' when both are empty
 */
function placeFromPair(row, cityKey, stateKey) {
    return [field(row, cityKey), field(row, stateKey)]
        .map((part) => part.toUpperCase())
        .filter(Boolean)
        .join(', ');
}

/**
 * Check whether a parsed CSV carries a column
 *
 * Tests header presence, not value presence: `parseCSV` gives every row a key
 * for every header, so a column that exists but is empty everywhere still
 * counts as present — and one dropped upstream is absent from every row.
 *
 * @param {Array<Object>} rows - Parsed CSV rows
 * @param {string} name - Column name to look for
 * @returns {boolean} True when the rows carry that header
 */
export function hasColumn(rows, name) {
    return Array.isArray(rows) && rows.length > 0 && name in rows[0];
}

/**
 * Assemble a congressional district code from a state/district column pair
 * @param {Object} row - Parsed CSV row
 * @param {string} stateKey - State column name
 * @param {string} districtKey - District-number column name
 * @returns {string} District code, or '' when either half is missing
 */
function districtFromPair(row, stateKey, districtKey) {
    const state = field(row, stateKey).toUpperCase();
    const number = field(row, districtKey);

    if (!state || !number) {
        return '';
    }

    // Upstream already zero-pads; the pad is defensive against a future source
    // that emits bare integers ("7" rather than "07").
    return `${state}-${number.padStart(2, '0')}`;
}

export function hasNumberedDistricts(headers) {
    return headers.some(key => /^\d+(st|nd|rd|th)_(pop|recipient)_district$/.test(key));
}

// Only legacy files lack Congress-specific columns. Never substitute a different
// map's assignments when a selected pair is incomplete or a location is blank.
export function districtColumns(headers, congress) {
    if (!hasNumberedDistricts(headers)) return null;
    if (!Number.isSafeInteger(congress) || congress < 1) throw new Error('Missing or invalid Congress');
    const suffix = new Intl.PluralRules('en', { type: 'ordinal' }).select(congress);
    const prefix = congress + ({ one: 'st', two: 'nd', few: 'rd', other: 'th' })[suffix];
    const pop = `${prefix}_pop_district`;
    const recipient = `${prefix}_recipient_district`;
    if (!headers.includes(pop) || !headers.includes(recipient)) {
        throw new Error(`Missing district columns for Congress ${congress}`);
    }
    return { pop, recipient };
}

/** Prefer the work site, then the recipient. Both numbered fields contain full codes. */
export function districtOf(row, columns) {
    if (!row) {
        return '';
    }

    if (columns) return field(row, columns.pop) || field(row, columns.recipient);
    return (
        districtFromPair(row, 'pop_state', 'pop_district') ||
        districtFromPair(row, 'recipient_state', 'recipient_district')
    );
}

/**
 * Sort grouped table rows by count descending, then label ascending
 *
 * @param {Array<[string, number]>} rows - Label/count pairs
 * @returns {Array<[string, number]>} A sorted copy
 */
export function sortGroupedCounts(rows) {
    return [...rows].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

/**
 * Sort award rows newest-first without separating their statuses
 *
 * Action dates are normalized ISO calendar dates, so their lexical order is
 * chronological. Blank dates naturally fall after every populated date.
 *
 * @param {Array<Object>} rows - Terminated and descoped award rows
 * @returns {Array<Object>} A sorted copy
 */
export function sortAwardsByActionDateDesc(rows) {
    return [...rows].sort(
        (a, b) => field(b, 'action_date').localeCompare(field(a, 'action_date'))
    );
}
