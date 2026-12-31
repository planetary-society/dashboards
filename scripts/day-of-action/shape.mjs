/**
 * Day of Action: turn Ticket Tailor tickets and raw sheet values into the plain, sorted
 * data the build encrypts, plus a list of warnings for staff.
 *
 * Pure: no I/O, no clock (the caller passes `now`), Node built-ins only.
 * Input includes _tickets plus tab arrays as the Sheets API returns it with
 * UNFORMATTED_VALUE + SERIAL_NUMBER. `TABS` below is the sheet contract.
 *
 * Nothing thrown or warned here may contain a cell value: both end up in a
 * public Actions log or GitHub issue.
 */

import { createHash } from 'node:crypto';
import { NON_STATE_CODES, STATE_NAMES } from '../../docs/shared/js/constants.js';
import { normalizeEmail } from '../../docs/day-of-action/js/vault.js';
import { localParts } from '../../docs/day-of-action/js/views.js';

const col = (header, type, required = false) => ({ header, type, required });

/**
 * The sheet contract. Header row is row 1, matched trimmed and
 * case-insensitively. Column types: text, checkbox, date, time, number,
 * raw (parsed by the tab's own code). `required` means the column must
 * exist and, for non-checkbox columns, the cell must not be blank.
 * Columns not listed here are never read.
 * `stop` names the columns that decide access: when the tab or one of them
 * is missing or repeated the build stops, because guessing could admit or
 * lock out people.
 */
export const TABS = {
    registrations: {
        name: 'Registrations',
        stop: { label: 'registrations', columns: ['email', 'canceled'] },
        columns: {
            email: col('Email', 'text', true),
            canceled: col('Canceled', 'raw'),
            firstName: col('First Name', 'raw'),
            state: col('State', 'raw'),
            district: col('District', 'raw')
        }
    },
    cancellations: {
        name: 'Cancellations',
        stop: { label: 'cancellations', columns: ['email', 'cancelled'] },
        columns: {
            email: col('Email', 'raw'),
            cancelled: col('Cancelled', 'raw')
        }
    },
    overview: {
        name: 'Overview',
        // Free-form tab: each date is the cell right of the one cell with exactly this text.
        labels: { dayOfAction: 'Day of Action', trainingDay: 'Training Day' }
    },
    // Event Info holds two kinds of row, read as two tables: Section "Updates" rows are
    // updates, every other row is info. Each read skips the other kind's rows before any warning.
    updates: {
        name: 'Event Info',
        columns: {
            publish: col('Publish', 'checkbox', true),
            section: col('Section', 'text', true),
            date: col('Date', 'date', true),
            title: col('Title', 'text', true),
            body: col('Body', 'text', true), // Markdown
            pin: col('Pin', 'checkbox')
        }
    },
    agenda: {
        name: 'Event Agenda',
        columns: {
            publish: col('Publish', 'checkbox', true),
            date: col('Date', 'date', true),
            start: col('Start', 'time'), // blank: all day or a deadline
            end: col('End', 'time'),
            title: col('Title', 'text', true),
            location: col('Location', 'text'),
            link: col('Link', 'text'),
            details: col('Details', 'text') // Markdown
        }
    },
    info: {
        name: 'Event Info',
        columns: {
            publish: col('Publish', 'checkbox', true),
            section: col('Section', 'text', true),
            title: col('Title', 'text', true),
            body: col('Body', 'text'), // Markdown
            linkLabel: col('Link label', 'text'),
            linkUrl: col('Link URL', 'text'),
            order: col('Order', 'number')
        }
    }
};

export const WANTED_TABS = [...new Set(Object.values(TABS).map((t) => t.name))];

/** event.json `settings`: each value null or a non-empty string; dates are 'YYYY-MM-DD'. */
export const SETTINGS = {
    dayOfMessage: 'text',
    afterEventMessage: 'text',
    dashboardCloses: 'date',
    scheduleReleaseDate: 'date',
    dayOfPhone: 'text'
};

/** Fixed warning phrases. A warning reads "<tab> row <row>: <column> <problem>". */
export const PROBLEMS = {
    tabMissing: 'tab is missing',
    columnMissing: 'column is missing',
    columnDuplicated: 'column appears more than once',
    blank: 'is blank',
    notDate: 'is not a date',
    notTime: 'is not a time',
    notNumber: 'is not a number',
    badFlag: 'must be a checked or unchecked box',
    conflict: 'has conflicting locations for the same email',
    badState: 'is not a recognised state',
    badDistrict: 'is not a recognised district',
    districtState: 'is in a different state from the State column',
    labelMissing: 'label not found',
    labelRepeated: 'label appears more than once',
    labelNoDate: 'label is not followed by a date',
    tooLong: 'is too long'
};

/** Fixed stop labels, safe to print publicly. */
export const STOP = {
    cancellations: 'Cancellations tab or required columns missing or duplicated',
    registrations: 'Registrations tab, Email column or Canceled column missing or duplicated',
    flag: 'Invalid cancellation checkbox',
    address: 'Checked cancellation needs a valid email',
    emptyRoster: 'No registrants left after filtering',
    emailInContent: 'A published Event-tab cell contains a registrant email',
    shrink: 'Registrant count fell by more than 20%',
    settings: 'event.json settings are invalid'
};

export class StopBuild extends Error {
    /** `where`, when given, is `{ tab, row, column }`: contract names and a sheet row (or null), never a cell value. */
    constructor(label, where) {
        super(label);
        this.name = 'StopBuild';
        this.label = label;
        if (where) this.where = where;
    }
}

// Seats apportioned one House member (plus DC and the territories' delegates) for the 120th Congress.
const SINGLE_SEAT = new Set(['AK', 'DE', 'ND', 'SD', 'VT', 'WY', ...NON_STATE_CODES]);

const nameKey = (s) => s.toLowerCase().replace(/[.,]/g, '').replace(/\s+/g, ' ').trim();
// Maps, not objects, wherever sheet text is the key: "__proto__" or "constructor" must just be unknown.
const STATE_CODES = new Set(Object.keys(STATE_NAMES));
const STATE_BY_NAME = new Map([
    ...Object.entries(STATE_NAMES).map(([code, name]) => [nameKey(name), code]),
    ['us virgin islands', 'VI'],
    ['virgin islands', 'VI'],
    ['washington dc', 'DC']
]);
const MAX_TEXT = 20000;
const MAX_FIRST_NAME = 100;

const isBlank = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
const isTrue = (v) => v === true || (typeof v === 'string' && v.trim().toUpperCase() === 'TRUE');
const isFalse = (v) => v === false || (typeof v === 'string' && v.trim().toUpperCase() === 'FALSE');
// Unticked checkboxes fill whole template rows, so they do not make a row non-blank.
const isEmptyCell = (v) => isBlank(v) || isFalse(v);
const headerOf = (values) => (values[0] ?? []).map((h) => String(h ?? '').trim().toLowerCase());
const pad2 = (n) => String(n).padStart(2, '0');

const DAY_MS = 86400000;
const SERIAL_EPOCH = Date.UTC(1899, 11, 30);
// A typo such as 15 in "Dashboard closes" would otherwise mean 1900 and close the dashboard.
const SERIAL_MIN = (Date.UTC(2015, 0, 1) - SERIAL_EPOCH) / DAY_MS;
const SERIAL_MAX = (Date.UTC(2100, 0, 1) - SERIAL_EPOCH) / DAY_MS;

/** Serial day number → 'YYYY-MM-DD', or null when not a plausible date. */
function serialDate(v) {
    if (typeof v !== 'number' || !(v >= SERIAL_MIN && v <= SERIAL_MAX)) return null;
    return new Date(SERIAL_EPOCH + Math.floor(v) * DAY_MS).toISOString().slice(0, 10);
}

/** Fraction of a day → 'HH:MM' to the nearest minute, or null when not a time. */
function serialTime(v) {
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    const minutes = Math.round((v - Math.floor(v)) * 1440) % 1440;
    return `${pad2(Math.floor(minutes / 60))}:${pad2(minutes % 60)}`;
}

/** → [value, problem]. Blank cells are null; checkboxes are never blank. */
function parseCell(type, v) {
    if (type === 'checkbox') return [isTrue(v), null];
    if (isBlank(v)) return [null, null];
    if (type === 'text') return String(v).trim().length > MAX_TEXT ? [null, PROBLEMS.tooLong] : [String(v).trim(), null];
    if (type === 'date') return serialDate(v) ? [serialDate(v), null] : [null, PROBLEMS.notDate];
    if (type === 'time') return serialTime(v) ? [serialTime(v), null] : [null, PROBLEMS.notTime];
    if (type === 'number') {
        const n = typeof v === 'number' ? v : Number(String(v).trim());
        return Number.isFinite(n) ? [n, null] : [null, PROBLEMS.notNumber];
    }
    return [v, null];
}

/**
 * Read a tab against its column spec. Returns null when the tab is absent
 * or a required column is missing or duplicated, else valid rows as
 * `{ row, ...values }` (a column that is missing reads as null). Rows that
 * `keep` rejects are dropped silently; rows with a bad cell are dropped
 * with a warning. A tab with `stop` throws instead of returning null.
 */
function readTable(tabs, spec, warn, keep = () => true) {
    const values = tabs[spec.name];
    if (!Array.isArray(values)) {
        if (spec.stop) throw new StopBuild(STOP[spec.stop.label]);
        warn(spec.name, null, null, PROBLEMS.tabMissing);
        return null;
    }
    const header = headerOf(values);
    const index = {};
    let usable = true;
    for (const [key, c] of Object.entries(spec.columns)) {
        const hits = header.flatMap((h, i) => (h === c.header.toLowerCase() ? [i] : []));
        if (hits.length === 1) index[key] = hits[0];
        else if (spec.stop?.columns.includes(key)) throw new StopBuild(STOP[spec.stop.label]);
        else {
            warn(spec.name, null, c.header, hits.length ? PROBLEMS.columnDuplicated : PROBLEMS.columnMissing);
            if (c.required) usable = false;
        }
    }
    if (!usable) return null;

    const out = [];
    values.slice(1).forEach((cells, i) => {
        // Only read columns count: template rows often carry filled-down formulas elsewhere.
        if (!Array.isArray(cells) || Object.values(index).every((at) => isEmptyCell(cells[at]))) return;
        const row = { row: i + 2 };
        const problems = [];
        for (const [key, c] of Object.entries(spec.columns)) {
            if (!(key in index)) {
                row[key] = null;
                continue;
            }
            const [value, problem] = parseCell(c.type, cells[index[key]]);
            row[key] = value;
            if (problem) problems.push([c.header, problem]);
            else if (c.required && value === null) problems.push([c.header, PROBLEMS.blank]);
        }
        if (!keep(row)) return;
        if (problems.length) problems.forEach(([column, problem]) => warn(spec.name, row.row, column, problem));
        else out.push(row);
    });
    return out;
}

function parseState(text) {
    if (text === null) return null;
    const code = text.toUpperCase();
    return STATE_CODES.has(code) ? code : (STATE_BY_NAME.get(nameKey(text)) ?? null);
}

/** District cell → { state, district } with district 'ST-NN', or null when unreadable. */
function parseDistrict(raw, state) {
    const s = String(raw).trim().toUpperCase();
    const m =
        s.match(/^([A-Z]{2})[- ]?(\d{1,2}|AT[- ]?LARGE|AL)$/) ??
        s.match(/^()(\d{1,2}|AT[- ]?LARGE|AL)$/);
    const st = m?.[1] || state;
    if (!m || !st || !STATE_CODES.has(st)) return null;
    const n = /^\d+$/.test(m[2]) && !SINGLE_SEAT.has(st) ? Number(m[2]) : 0;
    return { state: st, district: `${st}-${pad2(n)}` };
}

const usableEmail = (email) => email.length <= 254 && /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email);

function blockedEmails(tabs, remember) {
    const { name, columns } = TABS.cancellations;
    const rows = readTable(tabs, TABS.cancellations);
    // readTable skips a malformed row; here that could drop a cancellation.
    const bad = tabs[name].findIndex((cells) => !Array.isArray(cells));
    if (bad >= 0) throw new StopBuild(STOP.flag, { tab: name, row: bad + 1, column: columns.cancelled.header });
    const blocked = new Set();
    // Collect every veto before admitting anyone, regardless of ticket order or pagination.
    for (const ticket of tabs._tickets) {
        const email = remember(ticket.email);
        if (ticket.voided) blocked.add(email);
    }
    for (const { row, email: address, cancelled } of rows) {
        const where = { tab: name, row, column: columns.cancelled.header };
        const email = remember(address);
        if (isFalse(cancelled)) continue;
        if (!isTrue(cancelled)) throw new StopBuild(STOP.flag, where);
        if (!usableEmail(email)) throw new StopBuild(STOP.address, { ...where, column: columns.email.header });
        blocked.add(email);
    }
    return blocked;
}

function firstNameOf(value) {
    const name = typeof value === 'string' ? value.trim() : '';
    return name && name.length <= MAX_FIRST_NAME ? name : null;
}

/** → Map of email → its sheet rows as `{ row, active, firstName, state, district }`; `active` means Canceled is unchecked. */
function registrations(tabs, warn, remember) {
    const { name } = TABS.registrations;
    const rows = readTable(tabs, TABS.registrations, warn).map((r) => {
        const email = remember(r.email);
        const text = (value, column) => {
            const [parsed, problem] = parseCell('text', value);
            if (problem) warn(name, r.row, column, problem);
            return parsed;
        };
        const stateText = text(r.state, 'State');
        const districtText = text(r.district, 'District');
        let state = parseState(stateText);
        if (stateText !== null && !state) warn(name, r.row, 'State', PROBLEMS.badState);
        let district = null;
        if (districtText !== null) {
            const parsed = parseDistrict(districtText, state);
            if (!parsed) warn(name, r.row, 'District', PROBLEMS.badDistrict);
            else if (state && parsed.state !== state) {
                warn(name, r.row, 'District', PROBLEMS.districtState);
                state = null;
            } else ({ state, district } = parsed);
        }
        const active = isFalse(r.canceled);
        if (!active && !isTrue(r.canceled) && r.canceled !== null) warn(name, r.row, 'Canceled', PROBLEMS.badFlag);
        return { email, row: r.row, active, firstName: firstNameOf(r.firstName), state, district };
    });
    return Map.groupBy(rows, (r) => r.email);
}

/** The one location these rows agree on. Rows that disagree keep only a shared state, with a warning. */
function placeOf(rows, warn) {
    // Old cancelled rows must not cast doubt on a current one; alone, they still give a location.
    const active = rows.filter((r) => r.active);
    const [first, ...rest] = active.length ? active : rows;
    let { state = null, district = null } = first ?? {};
    for (const r of rest) {
        if (r.state === state && r.district === district) continue;
        warn(TABS.registrations.name, r.row, 'District', PROBLEMS.conflict);
        if (r.state !== state) state = null;
        district = null;
    }
    return { state, district };
}

function shapeRoster(tabs, warn) {
    const allEmails = new Set();
    const remember = (value) => {
        const email = typeof value === 'string' ? normalizeEmail(value) : '';
        if (email.includes('@')) allEmails.add(email);
        return email;
    };
    const blocked = blockedEmails(tabs, remember);
    const sheet = registrations(tabs, warn, remember);
    const holders = Map.groupBy(tabs._tickets.filter((t) => t.eligible), (t) => remember(t.email));
    const roster = [];
    for (const email of new Set([...holders.keys(), ...sheet.keys()])) {
        if (!usableEmail(email) || blocked.has(email)) continue;
        const rows = sheet.get(email) ?? [];
        const tickets = holders.get(email);
        let people;
        if (tickets) {
            // Ticket holders win over sheet names. A shared email cannot tell us which ticket
            // belongs to which district, so all its rows must agree.
            const place = placeOf(rows, warn);
            people = tickets.map((t) => ({ firstName: firstNameOf(t.firstName), ...place }));
        } else {
            // Here each row holds its own person's location; only rows with the same name are merged.
            const byName = Map.groupBy(rows.filter((r) => r.active), (r) => r.firstName);
            people = [...byName].map(([firstName, own]) => ({ firstName, ...placeOf(own, warn) }));
        }
        if (people.length) roster.push({ email, people: people.sort(personOrder) });
    }
    roster.sort((a, b) => compare(a.email, b.email));
    return { roster, allEmails: [...allEmails] };
}

const personOrder = (a, b) =>
    compare(a.firstName, b.firstName) || compare(a.state, b.state) || compare(JSON.stringify(a), JSON.stringify(b));

/** Ascending, nulls first, by code unit so the result never depends on locale. */
function compare(a, b) {
    if (a === b) return 0;
    if (a === null) return -1;
    if (b === null) return 1;
    return a < b ? -1 : 1;
}

function shapeDates(tabs, warn) {
    const { name, labels } = TABS.overview;
    const dates = { dayOfAction: null, trainingDay: null };
    const values = tabs[name];
    if (!Array.isArray(values)) {
        warn(name, null, null, PROBLEMS.tabMissing);
        return dates;
    }
    for (const [key, label] of Object.entries(labels)) {
        const hits = [];
        values.forEach((cells, r) =>
            (Array.isArray(cells) ? cells : []).forEach((v, c) => {
                if (typeof v === 'string' && v.trim().toLowerCase() === label.toLowerCase()) hits.push([r, c]);
            })
        );
        if (hits.length !== 1) {
            warn(name, null, label, hits.length ? PROBLEMS.labelRepeated : PROBLEMS.labelMissing);
            continue;
        }
        const [r, c] = hits[0];
        dates[key] = serialDate(values[r][c + 1]);
        if (!dates[key]) warn(name, r + 1, label, PROBLEMS.labelNoDate);
    }
    return dates;
}

/**
 * event.json's `settings` → content.settings. A typo here could silently never close the
 * dashboard, so any unknown key, wrong type or bad date stops the build (fixed label only).
 */
function shapeSettings(given = {}, published) {
    const bad = new StopBuild(STOP.settings);
    if (given === null || typeof given !== 'object' || Array.isArray(given)) throw bad;
    if (Object.keys(given).some((k) => !Object.hasOwn(SETTINGS, k))) throw bad;
    const settings = {};
    for (const [key, type] of Object.entries(SETTINGS)) {
        const v = Object.hasOwn(given, key) ? given[key] : null;
        if (v !== null && (typeof v !== 'string' || v.trim() === '')) throw bad;
        // Round-tripping through the serial range rejects 2027-02-30 and years outside 2015..2100.
        if (type === 'date' && v !== null && !(/^\d{4}-\d{2}-\d{2}$/.test(v) && serialDate((Date.parse(`${v}T00:00:00Z`) - SERIAL_EPOCH) / DAY_MS) === v)) {
            throw bad;
        }
        settings[key] = v === null ? null : v.trim();
        if (v !== null) published.push({ tab: 'event.json', row: null, column: key, text: settings[key] });
    }
    return settings;
}

/** Keep a published row's text cells, with their place in the sheet, for the leak guard. */
function track(published, spec, rows) {
    for (const r of rows ?? []) {
        for (const [key, c] of Object.entries(spec.columns)) {
            if (typeof r[key] === 'string') published.push({ tab: spec.name, row: r.row, column: c.header, text: r[key] });
        }
    }
    return rows ?? [];
}

const tieBreak = (a, b) => compare(JSON.stringify(a), JSON.stringify(b));
const updateId = (date, title) => createHash('sha256').update(`${date}\n${title}`).digest('hex').slice(0, 12);

const isUpdate = (r) => r.section?.toLowerCase() === 'updates';

function shapeUpdates(tabs, warn, published) {
    return track(published, TABS.updates, readTable(tabs, TABS.updates, warn, (r) => r.publish && isUpdate(r)))
        .map((r) => ({ id: updateId(r.date, r.title), date: r.date, title: r.title, body: r.body, pin: r.pin === true }))
        .sort((a, b) => b.pin - a.pin || compare(b.date, a.date) || compare(a.title, b.title) || tieBreak(a, b));
}

function shapeAgenda(tabs, warn, published) {
    return track(published, TABS.agenda, readTable(tabs, TABS.agenda, warn, (r) => r.publish))
        .map(({ date, start, end, title, location, link, details }) => ({ date, start, end, title, location, link, details }))
        .sort((a, b) => compare(a.date, b.date) || compare(a.start, b.start) || compare(a.title, b.title) || tieBreak(a, b));
}

function shapeInfo(tabs, warn, published) {
    return track(published, TABS.info, readTable(tabs, TABS.info, warn, (r) => r.publish && !isUpdate(r)))
        .map(({ section, title, body, linkLabel, linkUrl, order }) => ({ section, title, body, linkLabel, linkUrl, order }))
        .sort((a, b) => (a.order === null) - (b.order === null) || (a.order ?? 0) - (b.order ?? 0)); // stable: ties keep sheet order
}

export function dashboardClosed({ settings, timeZone }, now) {
    const closes = shapeSettings(settings, []).dashboardCloses;
    return closes !== null && closes <= localParts(now, timeZone).date;
}

export function shapeSheet(tabs, { now, timeZone, staffDomain, settings }) {
    const warnings = [];
    const seen = new Set();
    const warn = (tab, row, column, problem) => {
        // Event Info is read twice (updates, info), so its tab and column warnings would repeat.
        const key = JSON.stringify([tab, row, column, problem]);
        if (seen.has(key)) return;
        seen.add(key);
        warnings.push({ tab, row, column, problem });
    };

    if (dashboardClosed({ settings, timeZone }, now)) {
        return { closed: true, count: 0, roster: [], content: null, warnings };
    }
    const { roster, allEmails } = shapeRoster(tabs, warn);
    const published = [];
    const content = {
        dates: shapeDates(tabs, warn),
        settings: shapeSettings(settings, published),
        updates: shapeUpdates(tabs, warn, published),
        agenda: shapeAgenda(tabs, warn, published),
        info: shapeInfo(tabs, warn, published)
    };
    if (roster.length === 0) throw new StopBuild(STOP.emptyRoster);
    // Staff addresses (exactly staffDomain) may appear in content even when staff also register.
    const staff = staffDomain && `@${staffDomain.trim().toLowerCase()}`;
    const guarded = allEmails.filter((email) => !staff || !email.endsWith(staff));
    for (const { tab, row, column, text } of published) {
        const lower = normalizeEmail(text); // the same spelling rules as the addresses it is searched for
        if (guarded.some((email) => lower.includes(email))) throw new StopBuild(STOP.emailInContent, { tab, row, column });
    }

    warnings.sort(
        (a, b) =>
            compare(a.tab, b.tab) || compare(a.row, b.row) || compare(a.column, b.column) || compare(a.problem, b.problem)
    );
    return { closed: false, count: roster.length, roster, content, warnings };
}

export function checkShrink(previousCount, count, { allowShrink, closed }) {
    if (!previousCount || allowShrink || closed) return;
    if (count < previousCount * 0.8) throw new StopBuild(STOP.shrink);
}
