import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    PROBLEMS,
    STOP,
    StopBuild,
    TABS,
    WANTED_TABS,
    checkShrink,
    shapeSheet
} from '../scripts/day-of-action/shape.mjs';

const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/day-of-action-sheet.json', import.meta.url), 'utf8'));
const NOW = new Date('2026-12-01T17:00:00Z');
const TZ = 'America/New_York';

// The fixture's stand-in for event.json settings; never the real event.json.
const SETTINGS = FIXTURE._settings;

const sheet = () => structuredClone(FIXTURE);
const shape = (tabs = sheet(), now = NOW, settings = SETTINGS) => shapeSheet(tabs, { now, timeZone: TZ, settings });
const entry = (shaped, email) => shaped.roster.find((e) => e.email === email);
const person = (shaped, email, firstName) => entry(shaped, email)?.people.find((p) => p.firstName === firstName);
// Event Info data rows by sheet row (array index = row - 1) and columns by header.
const DC = 'Event Info';
const C = Object.fromEntries(FIXTURE[DC][0].map((h, i) => [h, i]));
const warningKeys = (shaped) => shaped.warnings.map(({ tab, column, problem }) => `${tab} | ${column} | ${problem}`);
const has = (shaped, tab, row, column, problem) =>
    shaped.warnings.some((w) => w.tab === tab && w.row === row && w.column === column && w.problem === problem);

/** Set a header cell (row 1) by its current text. */
function renameHeader(tabs, tab, from, to) {
    const i = tabs[tab][0].indexOf(from);
    assert.ok(i >= 0, `${tab} has ${from}`);
    tabs[tab][0][i] = to;
}

/** Deterministic shuffle of a tab's data rows; the header stays put. */
function shuffleRows(tabs, tab, seed) {
    const [header, ...rows] = tabs[tab];
    let s = seed;
    const rand = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let i = rows.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [rows[i], rows[j]] = [rows[j], rows[i]];
    }
    tabs[tab] = [header, ...rows];
}

function assertStops(tabs, label, now = NOW, settings = SETTINGS) {
    let caught;
    assert.throws(
        () => shape(tabs, now, settings),
        (err) => {
            caught = err;
            return err instanceof StopBuild && err.label === label && err.message === label;
        }
    );
    return caught;
}

// The contract's own words (tab and column names, labels, fixed phrases),
// which warnings and stop labels may legitimately contain.
const VOCABULARY = [
    ...Object.values(TABS).flatMap((t) => [
        t.name,
        ...Object.values(t.columns ?? {}).map((c) => c.header),
        ...Object.values(t.labels ?? {})
    ]),
    ...Object.values(PROBLEMS),
    ...Object.values(STOP)
].map((s) => s.toLowerCase());
// Every string cell below the header row of every tab.
const CELL_TEXT = Object.entries(FIXTURE)
    .filter(([tab]) => !tab.startsWith('_'))
    .flatMap(([, rows]) => rows.slice(1).flat())
    .filter((v) => typeof v === 'string' && v.trim().length >= 4)
    .map((v) => v.trim().toLowerCase());

/** After removing the contract's vocabulary, no fixture cell text may remain. */
function assertNoCellText(text) {
    let rest = text.toLowerCase();
    for (const word of VOCABULARY) rest = rest.split(word).join(' ');
    for (const cell of CELL_TEXT) assert.ok(!rest.includes(cell), `public text contains cell value "${cell}"`);
}

// ---------------------------------------------------------------------------
// The fixture as given
// ---------------------------------------------------------------------------

test('fixture: 13 emails, 14 people, sorted by email', () => {
    const s = shape();
    assert.equal(s.count, 13);
    assert.equal(s.roster.length, 13);
    assert.equal(s.roster.flatMap((e) => e.people).length, 14);
    const emails = s.roster.map((e) => e.email);
    assert.deepEqual(emails, [...emails].sort());
    assert.equal(s.closed, false);
});

test('fixture: named person records', () => {
    const s = shape();
    assert.deepEqual(entry(s, 'ada@example.org').people, [{ firstName: 'Ada', state: 'CA', district: 'CA-12' }]);
    assert.deepEqual(entry(s, 'grace@example.org').people, [{ firstName: 'Grace', state: 'VA', district: 'VA-08' }]);
    assert.deepEqual(entry(s, 'sagan@example.org').people, [
        { firstName: 'Ann', state: 'NY', district: null },
        { firstName: 'Carl', state: 'NY', district: null }
    ]);
    assert.equal(person(s, 'bob@example.org', 'Bob').district, 'AK-00');
    assert.deepEqual(person(s, 'katherine@example.org', 'Katherine'), { firstName: 'Katherine', state: null, district: null });
    assert.equal(person(s, 'hal@example.org', 'Hal').district, 'WY-00');
    assert.deepEqual(person(s, 'kim@example.org', 'Kim'), { firstName: 'Kim', state: 'CA', district: 'CA-04' });
    assert.deepEqual(person(s, 'gus@example.org', 'Gus'), { firstName: 'Gus', state: 'DC', district: 'DC-00' });
    assert.deepEqual(entry(s, 'noname@example.org').people, [{ firstName: null, state: 'MD', district: 'MD-07' }]);
    // Unrecognised state, mismatched and junk districts.
    assert.deepEqual(
        [person(s, 'dana@example.org', 'Dana').state, person(s, 'dana@example.org', 'Dana').district],
        [null, null]
    );
    assert.deepEqual(
        [person(s, 'ivy@example.org', 'Ivy').state, person(s, 'ivy@example.org', 'Ivy').district],
        [null, null]
    );
    assert.deepEqual(
        [person(s, 'jo@example.org', 'Jo').state, person(s, 'jo@example.org', 'Jo').district],
        ['MA', null]
    );
});

test('never read: Status, Sent to AA and the Virtual Training Attendance tab change nothing', () => {
    const base = shape();
    const tabs = sheet();
    const header = tabs.Registrations[0];
    // Rewrite every unread cell, and the training tab, with text that would show if it were read.
    for (const row of tabs.Registrations.slice(1)) {
        if (!Array.isArray(row)) continue;
        row[header.indexOf('Status')] = 'CANARY-status';
        row[header.indexOf('Sent to AA')] = true;
    }
    tabs['Virtual Training Attendance'].push([46402.9, 'Canary', 'Bird', 'CANARY-training@example.org']);
    const s = shape(tabs);
    assert.deepEqual(s.roster, base.roster);
    assert.deepEqual(s.content, base.content);
    assert.deepEqual(s.warnings, base.warnings);
    assert.ok(!JSON.stringify(s).includes('CANARY'), 'no unread value reaches the output');
    // Gone entirely: no warning when the columns or tab are missing.
    const without = sheet();
    renameHeader(without, 'Registrations', 'Status', 'x1');
    renameHeader(without, 'Registrations', 'Sent to AA', 'x2');
    delete without['Virtual Training Attendance'];
    assert.deepEqual(shape(without).warnings, base.warnings);
    assert.ok(!WANTED_TABS.includes('Virtual Training Attendance'), 'the tab is not even fetched');
});

test('fixture: cancelled and email-less rows are dropped', () => {
    const s = shape();
    for (const email of ['mae@example.org', 'fay@example.org', 'not-registered@example.org']) {
        assert.equal(entry(s, email), undefined);
    }
    const names = s.roster.flatMap((e) => e.people.map((p) => p.firstName));
    for (const name of ['Mae', 'Fay', 'Nobody']) assert.ok(!names.includes(name));
});

test('fixture: dates, settings and agenda times', () => {
    const { content } = shape();
    assert.deepEqual(content.dates, { dayOfAction: '2027-02-01', trainingDay: '2027-01-31' });
    assert.deepEqual(content.settings, {
        dayOfMessage: '**Today is the day.** Check in at the registration table first.',
        afterEventMessage: 'Thank you! Please file your meeting reports.',
        dashboardCloses: '2027-02-15',
        scheduleReleaseDate: '2027-01-25',
        dayOfPhone: '+1 202-555-0199'
    });
    const checkIn = content.agenda.find((a) => a.title === 'Check-in and breakfast');
    assert.deepEqual([checkIn.start, checkIn.end], ['08:30', '09:00']);
    const training = content.agenda.find((a) => a.title === 'In-person training');
    assert.deepEqual([training.date, training.start, training.end], ['2027-01-31', '12:00', '17:00']);
});

test('fixture: exact warnings, ordered by tab then row', () => {
    const s = shape();
    assert.deepEqual(
        s.warnings.map(({ tab, row, column, problem }) => `${tab} | ${row} | ${column} | ${problem}`),
        [
            `Event Agenda | 9 | Date | ${PROBLEMS.notDate}`,
            `Event Info | 5 | Date | ${PROBLEMS.notDate}`,
            `Event Info | 6 | Title | ${PROBLEMS.blank}`,
            `Event Info | 19 | Title | ${PROBLEMS.blank}`,
            `Registrations | 5 | District | ${PROBLEMS.conflict}`,
            `Registrations | 7 | Email | ${PROBLEMS.blank}`,
            `Registrations | 10 | District | ${PROBLEMS.badDistrict}`,
            `Registrations | 10 | State | ${PROBLEMS.badState}`,
            `Registrations | 16 | District | ${PROBLEMS.districtState}`,
            `Registrations | 17 | District | ${PROBLEMS.badDistrict}`
        ]
    );
    assertNoCellText(JSON.stringify(s.warnings));
});

test('whole-tab warnings come before row warnings', () => {
    const tabs = sheet();
    renameHeader(tabs, 'Registrations', 'District', 'Old District');
    const reg = shape(tabs).warnings.filter((w) => w.tab === 'Registrations');
    assert.deepEqual([reg[0].row, reg[0].column], [null, 'District']);
    assert.deepEqual(
        reg.slice(1).map((w) => w.row),
        [7, 10]
    );
});

test('fixture: output holds only contract fields and no canaries', () => {
    const s = shape();
    assert.deepEqual(Object.keys(s).sort(), ['closed', 'content', 'count', 'roster', 'warnings']);
    assert.deepEqual(Object.keys(s.content).sort(), ['agenda', 'dates', 'info', 'settings', 'updates']);
    for (const e of s.roster) {
        assert.deepEqual(Object.keys(e).sort(), ['email', 'people']);
        for (const p of e.people) {
            assert.deepEqual(Object.keys(p).sort(), ['district', 'firstName', 'state']);
        }
    }
    const json = JSON.stringify(s);
    const header = FIXTURE.Registrations[0];
    const column = (name) => FIXTURE.Registrations.slice(1).map((r) => r[header.indexOf(name)]).filter(Boolean);
    const canaries = [
        'Example St',
        'secret-internal-note',
        'DRAFT-NOT-PUBLISHED',
        'Unpublished agenda row',
        'Unpublished info row',
        'not-registered@example.org',
        'Bought both tickets',
        'Lovelace',
        'Hopper',
        ...column('Last Name'),
        // Registrant phones; the event line 202-555-0199 is published content by design.
        ...column('Phone')
    ];
    for (const c of canaries) assert.ok(!json.includes(c), `output must not contain ${c}`);
});

test('WANTED_TABS lists every contract tab', () => {
    assert.deepEqual(WANTED_TABS, [
        'Registrations',
        'Cancellations',
        'Overview',
        'Event Info',
        'Event Agenda'
    ]);
});

// ---------------------------------------------------------------------------
// Sorting and determinism
// ---------------------------------------------------------------------------

test('updates: pinned first, then newest first, ids from date and title', () => {
    const { updates } = shape().content;
    assert.deepEqual(
        updates.map((u) => [u.date, u.title, u.pin]),
        [
            ['2026-12-01', 'Welcome to the 2027 Day of Action', true],
            ['2027-01-15', 'Formatting check', false],
            ['2026-12-15', 'Hotel block closes Friday', false]
        ]
    );
    for (const u of updates) assert.match(u.id, /^[0-9a-f]{12}$/);
    assert.equal(new Set(updates.map((u) => u.id)).size, updates.length);
});

test('agenda: by date, then start with all-day first, then title', () => {
    const tabs = sheet();
    tabs['Event Agenda'].push([true, 46419, '', '', 'Bring photo ID'], ['TRUE', 46419, 0.375, '', 'A second 9am item']);
    const { agenda } = shape(tabs).content;
    assert.deepEqual(
        agenda.map((a) => [a.date, a.start, a.title]),
        [
            ['2027-01-15', null, 'Virtual training'],
            ['2027-01-25', null, 'Meeting schedules released'],
            ['2027-01-31', '12:00', 'In-person training'],
            ['2027-02-01', null, 'Bring photo ID'],
            ['2027-02-01', '08:30', 'Check-in and breakfast'],
            ['2027-02-01', '09:00', 'A second 9am item'],
            ['2027-02-01', '09:00', 'Congressional meetings'],
            ['2027-02-01', '17:00', 'Reception']
        ]
    );
});

test('info: by order with blanks last, ties in sheet order', () => {
    const s = shape();
    assert.deepEqual(
        s.content.info.map((i) => [i.order, i.section, i.title]),
        [
            [1, 'The Ask', 'Our request'],
            [2, 'Training', 'Before you arrive'],
            [2, 'Training', 'New to this?'],
            [2, 'Training', 'Welcome back'],
            [3, 'Locations & check-in', 'Check-in'],
            [4, 'Day-of contacts', 'Event line'],
            [5, 'After the event', 'Meeting reports'],
            [null, 'Travel', 'Getting there'],
            [null, 'Travel', 'Hotel booking'],
            [null, 'Schedules', 'Your meeting schedule']
        ]
    );
    // Body is optional for info: a title and a link are enough.
    assert.deepEqual(s.content.info.find((i) => i.title === 'Hotel booking'), {
        section: 'Travel', title: 'Hotel booking', body: null, linkLabel: 'Book a room', linkUrl: 'https://hotel.example.org/block', order: null
    });
    const tabs = sheet();
    const rows = tabs[DC];
    [rows[9], rows[11]] = [rows[11], rows[9]];
    assert.deepEqual(
        shape(tabs).content.info.filter((i) => i.order === 2).map((i) => i.title),
        ['Welcome back', 'New to this?', 'Before you arrive']
    );
});

test('shuffling data rows leaves roster and content unchanged', () => {
    const base = shape();
    const stripRows = (s) => warningKeys(s).sort();
    for (const seed of [1, 7, 42, 2027]) {
        const tabs = sheet();
        for (const tab of ['Registrations', DC, 'Event Agenda']) {
            shuffleRows(tabs, tab, seed);
        }
        const s = shape(tabs);
        assert.deepEqual(s.roster, base.roster);
        // Info rows with equal Order keep sheet order by design, so compare info as a set.
        const bag = (xs) => xs.map((x) => JSON.stringify(x)).sort();
        assert.deepEqual({ ...s.content, info: null }, { ...base.content, info: null });
        assert.deepEqual(bag(s.content.info), bag(base.content.info));
        assert.deepEqual(stripRows(s), stripRows(base));
    }
});

test('Overview Last Updated never influences the output', () => {
    const tabs = sheet();
    const row = tabs.Overview.find((r) => r.includes('Last Updated'));
    row[row.indexOf('Last Updated') + 1] = 46999.123;
    assert.deepEqual(shape(tabs), shape());
});

// ---------------------------------------------------------------------------
// Value parsing
// ---------------------------------------------------------------------------

test('times round to the nearest minute; dates drop the fraction', () => {
    const tabs = sheet();
    const sec = 1 / 86400;
    tabs['Event Agenda'].push(
        [true, 46419.9, 0.5 + 29 * sec, 0.5 + 31 * sec, 'Rounding'],
        [true, 46419, 'noon', '', 'Bad start']
    );
    const s = shape(tabs);
    const r = s.content.agenda.find((a) => a.title === 'Rounding');
    assert.deepEqual([r.date, r.start, r.end], ['2027-02-01', '12:00', '12:01']);
    assert.equal(s.content.agenda.find((a) => a.title === 'Bad start'), undefined);
    assert.ok(has(s, 'Event Agenda', 11, 'Start', PROBLEMS.notTime));
});

test('checkbox accepts boolean true and "TRUE" in any case; anything else is false', () => {
    const tabs = sheet();
    tabs[DC].push(
        [' true ', 'Updates', 46402, 'String publish', 'Body', '', '', '', 'True'],
        ['yes', 'Updates', 46402, 'Not published', 'Body']
    );
    const s = shape(tabs);
    assert.equal(s.content.updates.find((u) => u.title === 'String publish').pin, true);
    assert.equal(s.content.updates.find((u) => u.title === 'Not published'), undefined);
});

/** Append a Registrations row with the given cells by header name, unticked `Canceled` unless given. → its sheet row */
function addRow(tabs, cells) {
    const header = tabs.Registrations[0];
    const row = Array(header.length).fill('');
    row[header.indexOf('Canceled')] = false;
    for (const [column, value] of Object.entries(cells)) row[header.indexOf(column)] = value;
    return tabs.Registrations.push(row);
}

/** The same, plus a valid ticket. */
function addRegistrant(tabs, cells) {
    tabs._tickets.push({ email: cells.Email, firstName: cells['First Name'], eligible: true });
    return addRow(tabs, cells);
}

test('state accepts codes and full names in any case, including DC and territories', () => {
    const tabs = sheet();
    const add = (email, State, District) => addRegistrant(tabs, { Email: email, 'First Name': 'X', State, District });
    add('a1@example.org', 'district of columbia', '');
    add('a2@example.org', 'PUERTO RICO', 'At Large');
    add('a3@example.org', 'u.s. virgin islands', 0);
    add('a4@example.org', 'tx', '07');
    add('a5@example.org', 'new york', 'ny12');
    add('a6@example.org', 'California', 'CA-AL');
    add('a7@example.org', '', 'TX-07');
    add('a8@example.org', 'Guam', 1);
    const s = shape(tabs);
    const got = (email) => [person(s, email, 'X').state, person(s, email, 'X').district];
    assert.deepEqual(got('a1@example.org'), ['DC', null]);
    assert.deepEqual(got('a2@example.org'), ['PR', 'PR-00']);
    assert.deepEqual(got('a3@example.org'), ['VI', 'VI-00']);
    assert.deepEqual(got('a4@example.org'), ['TX', 'TX-07']);
    assert.deepEqual(got('a5@example.org'), ['NY', 'NY-12']);
    assert.deepEqual(got('a6@example.org'), ['CA', 'CA-00']);
    assert.deepEqual(got('a7@example.org'), ['TX', 'TX-07']);
    assert.deepEqual(got('a8@example.org'), ['GU', 'GU-00']);
});

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

const ALL_NULL = {
    dayOfMessage: null, afterEventMessage: null, dashboardCloses: null,
    scheduleReleaseDate: null, dayOfPhone: null
};

test('settings: trainingRecordingUrl is gone, so it is now an unknown key', () => {
    assertStops(sheet(), STOP.settings, NOW, { trainingRecordingUrl: null });
});

test('settings: absent or all-null gives five null keys; missing keys are null; text is trimmed', () => {
    assert.deepEqual(shapeSheet(sheet(), { now: NOW, timeZone: TZ }).content.settings, ALL_NULL);
    assert.deepEqual(shape(sheet(), NOW, {}).content.settings, ALL_NULL);
    const nulls = { ...ALL_NULL };
    assert.deepEqual(shape(sheet(), NOW, nulls).content.settings, ALL_NULL);
    assert.deepEqual(shape(sheet(), NOW, { dayOfPhone: ' 555 ' }).content.settings, { ...ALL_NULL, dayOfPhone: '555' });
    for (const d of ['2015-01-01', '2100-01-01', '2028-02-29']) {
        assert.equal(shape(sheet(), NOW, { scheduleReleaseDate: d }).content.settings.scheduleReleaseDate, d);
    }
});

test('settings: unknown key, wrong type or bad date stops the build with a fixed label and no where', () => {
    const bad = [
        null,
        'x',
        [],
        { contactEmail: 'a@example.org' }, // top-level key only
        { 'Dashboard closes': '2027-02-15' },
        { dashboardcloses: '2027-02-15' },
        JSON.parse('{"__proto__": "x"}'),
        { dayOfMessage: 5 },
        { dayOfMessage: true },
        { dayOfMessage: '' },
        { dayOfMessage: '   ' },
        { dayOfMessage: { text: 'x' } },
        { dashboardCloses: '2027-2-15' },
        { dashboardCloses: '2027-02-15T00:00' },
        { dashboardCloses: ' 2027-02-15' },
        { dashboardCloses: '2027-02-30' },
        { dashboardCloses: '2027-13-01' },
        { dashboardCloses: '1900-01-15' },
        { dashboardCloses: '2100-01-02' },
        { scheduleReleaseDate: 'late January' },
        { scheduleReleaseDate: 46412 }
    ];
    for (const settings of bad) {
        const err = assertStops(sheet(), STOP.settings, NOW, settings);
        assert.equal(err.where, undefined, JSON.stringify(settings));
        assertNoCellText(`${err.message} ${String(err)}`);
    }
});

test('Event Info: Section "Updates" in any case is an update; other columns are ignored for each kind', () => {
    const tabs = sheet();
    tabs[DC].push(
        // An update with junk in info-only columns.
        [true, ' uPdAtEs ', 46402, 'Lower-case section', 'Body', 'label', 'url', 'not a number'],
        // An info row with junk in Date and a ticked Pin.
        [true, 'Updates later', 'next week', 'Info despite the name', 'Body', '', '', 6, true]
    );
    const s = shape(tabs);
    const u = s.content.updates.find((x) => x.title === 'Lower-case section');
    assert.deepEqual(Object.keys(u).sort(), ['body', 'date', 'id', 'pin', 'title']);
    assert.equal(s.content.info.find((x) => x.title === 'Lower-case section'), undefined);
    const i = s.content.info.find((x) => x.title === 'Info despite the name');
    assert.deepEqual(i, {
        section: 'Updates later', title: 'Info despite the name', body: 'Body', linkLabel: null, linkUrl: null, order: 6
    });
    assert.equal(s.content.updates.find((x) => x.title === 'Info despite the name'), undefined);
    assert.deepEqual(s.warnings, shape().warnings);
});

test('Event Info: without a Date or Body column updates cannot be read; info still publishes', () => {
    const base = shape();
    for (const column of ['Date', 'Body']) {
        const tabs = sheet();
        renameHeader(tabs, DC, column, `Old ${column}`);
        const s = shape(tabs);
        assert.deepEqual(s.content.updates, []);
        assert.equal(s.content.info.length, base.content.info.length);
        const dc = s.warnings.filter((w) => w.tab === DC);
        assert.deepEqual(dc, [
            { tab: DC, row: null, column, problem: PROBLEMS.columnMissing },
            // Info rows are still checked; only the update rows' own warnings go.
            { tab: DC, row: 19, column: 'Title', problem: PROBLEMS.blank }
        ]);
    }
    // Info never reads Date, so without it info is unchanged.
    const noDate = sheet();
    renameHeader(noDate, DC, 'Date', 'Old Date');
    assert.deepEqual(shape(noDate).content.info, base.content.info);
    // Without Body, info publishes with no bodies.
    const noBody = sheet();
    renameHeader(noBody, DC, 'Body', 'Old Body');
    assert.ok(shape(noBody).content.info.every((i) => i.body === null));

    // Publish, Section and Title are needed by both kinds: one warning, both lists empty.
    for (const column of ['Publish', 'Section', 'Title']) {
        const tabs = sheet();
        renameHeader(tabs, DC, column, `Old ${column}`);
        const s = shape(tabs);
        assert.deepEqual([s.content.updates, s.content.info], [[], []], column);
        assert.deepEqual(s.warnings.filter((w) => w.tab === DC), [{ tab: DC, row: null, column, problem: PROBLEMS.columnMissing }]);
    }
});

// ---------------------------------------------------------------------------
// closed
// ---------------------------------------------------------------------------

test('closed follows Dashboard closes by Eastern calendar day, not UTC', () => {
    const at = (iso) => shape(sheet(), new Date(iso)).closed;
    // 2027-02-14 22:00 and 23:59 Eastern: UTC already says the 15th.
    assert.equal(at('2027-02-15T03:00:00Z'), false);
    assert.equal(at('2027-02-15T04:59:00Z'), false);
    // 2027-02-15 00:00 and 21:00 Eastern: UTC says the 15th and the 16th.
    assert.equal(at('2027-02-15T05:00:00Z'), true);
    assert.equal(at('2027-02-16T02:00:00Z'), true);
    // The day after.
    assert.equal(at('2027-02-16T12:00:00Z'), true);
});

test('dates outside 2015..2100 are not dates', () => {
    // (Settings dates outside the range stop the build: see the settings tests.)
    const small = sheet();
    const r = small.Overview.findIndex((row) => row.includes('Day of Action'));
    small.Overview[r][small.Overview[r].indexOf('Day of Action') + 1] = 62;
    const o = shape(small);
    assert.equal(o.content.dates.dayOfAction, null);
    assert.ok(has(o, 'Overview', r + 1, 'Day of Action', PROBLEMS.labelNoDate));

    const agenda = sheet();
    agenda['Event Agenda'].push([true, 80000, '', '', 'Far future'], [true, 46419.5, '', '', 'Normal 2027']);
    const a = shape(agenda);
    assert.equal(a.content.agenda.find((x) => x.title === 'Far future'), undefined);
    assert.ok(has(a, 'Event Agenda', 10, 'Date', PROBLEMS.notDate));
    assert.equal(a.content.agenda.find((x) => x.title === 'Normal 2027').date, '2027-02-01');
});

test('closed stays false without a dashboardCloses date', () => {
    const later = new Date('2030-01-01T00:00:00Z');
    assert.equal(shape(sheet(), later, { ...SETTINGS, dashboardCloses: null }).closed, false);
    assert.equal(shapeSheet(sheet(), { now: later, timeZone: TZ }).closed, false);
});

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

test('Overview labels are found wherever the block sits', () => {
    const tabs = sheet();
    tabs.Overview = [
        ['Notes'],
        [],
        [],
        ['', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '  day of action ', 46419],
        ['2027 D of A', 46400],
        ['Days until next D of A', 3],
        ['TRAINING DAY', 46418]
    ];
    const s = shape(tabs);
    assert.deepEqual(s.content.dates, { dayOfAction: '2027-02-01', trainingDay: '2027-01-31' });
    assert.ok(!s.warnings.some((w) => w.tab === 'Overview'));
});

test('Overview label missing, repeated or not followed by a date: warning and null', () => {
    const find = (tabs, label) => {
        const r = tabs.Overview.findIndex((row) => row.includes(label));
        return [r, tabs.Overview[r].indexOf(label)];
    };

    const missing = sheet();
    const [mr, mc] = find(missing, 'Day of Action');
    missing.Overview[mr][mc] = 'Day of Action (old)';
    const m = shape(missing);
    assert.equal(m.content.dates.dayOfAction, null);
    assert.equal(m.content.dates.trainingDay, '2027-01-31');
    assert.ok(has(m, 'Overview', null, 'Day of Action', PROBLEMS.labelMissing));

    const repeated = sheet();
    repeated.Overview.push(['day of action', 46420]);
    const r = shape(repeated);
    assert.equal(r.content.dates.dayOfAction, null);
    assert.ok(has(r, 'Overview', null, 'Day of Action', PROBLEMS.labelRepeated));

    const text = sheet();
    const [tr, tc] = find(text, 'Training Day');
    text.Overview[tr][tc + 1] = 'Jan 31';
    const t = shape(text);
    assert.equal(t.content.dates.trainingDay, null);
    assert.ok(has(t, 'Overview', tr + 1, 'Training Day', PROBLEMS.labelNoDate));
    assertNoCellText(JSON.stringify([m.warnings, r.warnings, t.warnings]));
});

// ---------------------------------------------------------------------------
// Stop conditions
// ---------------------------------------------------------------------------

test('stop conditions throw StopBuild with fixed labels and no cell text', () => {
    const errors = [];

    for (const values of [undefined, [], [['Email']], [['Cancelled']], [['Email','EMAIL','Cancelled']], [['Email','Cancelled',' cancelled ']]]) {
        errors.push(assertStops({ ...sheet(), Cancellations: values }, STOP.cancellations));
    }
    for (const values of [undefined, [], [['Email']], [['Canceled']], [['Email','Cancelled']], [['Email','EMAIL','Canceled']], [['Email','Canceled',' canceled ']]]) {
        errors.push(assertStops({ ...sheet(), Registrations: values }, STOP.registrations));
    }
    for (const row of [null, ['ada@example.org', 'yes'], ['ada@example.org', ''], ['ada@example.org', 0]]) {
        errors.push(assertStops({ ...sheet(), Cancellations: [['Email','Cancelled'], row] }, STOP.flag));
    }
    for (const email of ['', 'secret-internal-note', 'x@', 'a@example.org,b@example.org']) {
        errors.push(assertStops({ ...sheet(), Cancellations: [['Email','Cancelled'], [email, true]] }, STOP.address));
    }
    const empty = { ...sheet(), _tickets: [], Registrations: [['Email','Canceled']] };
    errors.push(assertStops(empty, STOP.emptyRoster));

    const leak = sheet();
    leak[DC][8][C.Body] += ' Questions? Ask ADA@example.org.';
    errors.push(assertStops(leak, STOP.emailInContent));

    errors.push(assertStops(sheet(), STOP.emailInContent, NOW, { ...SETTINGS, dayOfMessage: 'Ask ada@example.org' }));
    errors.push(assertStops(sheet(), STOP.settings, NOW, { ...SETTINGS, dashboardCloses: 'mid-February' }));

    for (const err of errors) {
        assert.ok(Object.values(STOP).includes(err.label));
        assertNoCellText(`${err.message} ${err.label} ${String(err)} ${JSON.stringify(err.where ?? null)}`);
    }
});

test('a closed dashboard reads neither tickets nor sheet', () => {
    const s = shape({}, new Date('2027-02-15T12:00:00Z'));
    assert.equal(s.closed, true);
    assert.equal(s.count, 0);
    assert.deepEqual(s.roster, []);
});

test('leak guard: published cells only, cancelled registrants included, with where', () => {
    const where = (tabs) => assertStops(tabs, STOP.emailInContent).where;

    const info = sheet();
    info[DC][8][C.Body] += ' Questions? Ask ADA@example.org.';
    assert.deepEqual(where(info), { tab: DC, row: 9, column: 'Body' });

    const update = sheet();
    update[DC][2][C.Title] = 'Note from sagan@example.org';
    assert.deepEqual(where(update), { tab: DC, row: 3, column: 'Title' });

    // A setting has no sheet row: event.json and the key name only.
    const noteWhere = assertStops(sheet(), STOP.emailInContent, NOW, {
        ...SETTINGS,
        afterEventMessage: 'Ask Grace@Example.org for the login'
    }).where;
    assert.deepEqual(noteWhere, { tab: 'event.json', row: null, column: 'afterEventMessage' });
    assert.ok(!JSON.stringify(noteWhere).includes('@'));

    const cancelled = sheet();
    cancelled['Event Agenda'][1][7] = 'Contact mae@example.org';
    assert.deepEqual(where(cancelled), { tab: 'Event Agenda', row: 2, column: 'Details' });

    const unpublished = sheet();
    unpublished[DC][16][C.Body] += ' ada@example.org';
    unpublished[DC][3][C.Body] += ' ada@example.org';
    // Columns a row's kind ignores are not published, so not guarded either.
    unpublished[DC][1][C['Link URL']] = 'ada@example.org';
    unpublished[DC][8][C.Date] = 'ada@example.org';
    assert.doesNotThrow(() => shape(unpublished));
});

test('leak guard: registrants at staffDomain are exempt, others are not', () => {
    const withStaff = () => {
        const tabs = sheet();
        addRegistrant(tabs, { Email: 'Helper@Planetary.org' });
        tabs[DC][13][C.Body] += ' Or email helper@planetary.org.';
        return tabs;
    };
    const run = (tabs, staffDomain) => shapeSheet(tabs, { now: NOW, timeZone: TZ, staffDomain, settings: SETTINGS });

    assert.match(run(withStaff(), 'planetary.org').content.info.find((i) => i.section === 'Day-of contacts').body, /helper@planetary\.org/);
    assert.equal(run(withStaff(), 'PLANETARY.ORG').count, 14);
    assert.throws(() => run(withStaff()), (e) => e.label === STOP.emailInContent);
    assert.throws(() => run(withStaff(), 'other.org'), (e) => e.label === STOP.emailInContent);

    const outsider = withStaff();
    outsider[DC][9][C.Body] += ' or ada@example.org';
    assert.throws(
        () => run(outsider, 'planetary.org'),
        (e) => e.label === STOP.emailInContent && e.where.tab === DC && e.where.row === 10
    );
});

test('a duplicated unread header does not stop the build', () => {
    const tabs = sheet();
    renameHeader(tabs, 'Registrations', 'Phone', 'Address Line 1');
    renameHeader(tabs, DC, 'Internal notes', 'Title ');
    assert.equal(shape(tabs).count, 13);
    // But a duplicated Title in Event Info is a read column: the tab is unusable, said once.
    const s = shape(tabs);
    assert.deepEqual([s.content.updates, s.content.info], [[], []]);
    assert.deepEqual(s.warnings.filter((w) => w.tab === DC), [{ tab: DC, row: null, column: 'Title', problem: PROBLEMS.columnDuplicated }]);
});

test('headers match trimmed and case-insensitively', () => {
    const tabs = sheet();
    renameHeader(tabs, 'Registrations', 'Email', '  EMAIL ');
    renameHeader(tabs, 'Registrations', 'First Name', 'first name');
    renameHeader(tabs, 'Registrations', 'Canceled', ' CANCELED ');
    tabs['Event Agenda'][0] = tabs['Event Agenda'][0].map((h) => ` ${h.toUpperCase()}  `);
    tabs[DC][0] = tabs[DC][0].map((h) => ` ${h.toLowerCase()} `);
    const s = shape(tabs);
    const base = shape();
    assert.deepEqual(s.roster, base.roster);
    assert.deepEqual(s.content, base.content);
    assert.deepEqual(s.warnings, base.warnings);
});

// ---------------------------------------------------------------------------
// Missing tabs and columns
// ---------------------------------------------------------------------------

test('missing Event tabs degrade to empty content with a warning', () => {
    const empty = {
        'Event Info': (s) => assert.deepEqual([s.content.updates, s.content.info], [[], []]),
        'Event Agenda': (s) => assert.deepEqual(s.content.agenda, [])
    };
    for (const [tab, check] of Object.entries(empty)) {
        const tabs = sheet();
        delete tabs[tab];
        const s = shape(tabs);
        check(s);
        assert.equal(s.count, 13);
        assert.deepEqual(s.warnings.filter((w) => w.tab === tab), [{ tab, row: null, column: null, problem: PROBLEMS.tabMissing }]);
    }
});

test('missing Overview: no dates, one warning', () => {
    const tabs = sheet();
    delete tabs.Overview;
    const s = shape(tabs);
    assert.deepEqual(s.content.dates, { dayOfAction: null, trainingDay: null });
    assert.ok(has(s, 'Overview', null, null, PROBLEMS.tabMissing));
    assert.equal(s.warnings.filter((w) => w.tab === 'Overview').length, 1);
});

test('missing optional Registrations columns degrade to null', () => {
    const without = (column) => {
        const tabs = sheet();
        renameHeader(tabs, 'Registrations', column, `Old ${column}`);
        const s = shape(tabs);
        assert.ok(has(s, 'Registrations', null, column, PROBLEMS.columnMissing), column);
        assert.equal(s.count, 13);
        return s;
    };
    const people = (s) => s.roster.flatMap((e) => e.people);

    assert.ok(people(without('District')).every((p) => p.district === null));
    assert.equal(person(without('District'), 'ada@example.org', 'Ada').state, 'CA');

    // Without State, only districts that name their own state survive.
    const noState = without('State');
    assert.deepEqual(
        [person(noState, 'grace@example.org', 'Grace').state, person(noState, 'grace@example.org', 'Grace').district],
        ['VA', 'VA-08']
    );
    assert.deepEqual(
        [person(noState, 'ada@example.org', 'Ada').state, person(noState, 'ada@example.org', 'Ada').district],
        [null, null]
    );
});

test('rows of unticked checkboxes are treated as blank', () => {
    const tabs = sheet();
    const width = tabs.Registrations[0].length;
    tabs.Registrations.push(Array(width).fill(false), ['', false, 'FALSE']);
    tabs[DC].push([false, '', '', '', '', '', '', '', false]);
    assert.deepEqual(shape(tabs).warnings, shape().warnings);
});

test('blankness is judged on read columns only', () => {
    const tabs = sheet();
    const header = tabs.Registrations[0];
    const filled = Array(header.length).fill('');
    filled[header.indexOf('Prev. D of As')] = '-';
    filled[header.indexOf('Notes')] = 'formula';
    tabs.Registrations.push(filled);
    tabs[DC].push(
        [false, '', '', '', '', '', '', '', false, 'filled-down note'],
        ['', '', '', '', '', '', '', '', '', 'x'],
        ['', '', '', '', '', '', '', '', '', '', 'extra column']
    );
    assert.deepEqual(shape(tabs).warnings, shape().warnings);

    const named = sheet();
    const row = Array(header.length).fill('');
    row[header.indexOf('State')] = 'NY';
    named.Registrations.push(row);
    assert.ok(has(shape(named), 'Registrations', named.Registrations.length, 'Email', PROBLEMS.blank));
});

// ---------------------------------------------------------------------------
// checkShrink
// ---------------------------------------------------------------------------

test('checkShrink stops below 80% of the previous count', () => {
    const opts = { allowShrink: false, closed: false };
    assert.doesNotThrow(() => checkShrink(100, 80, opts));
    assert.doesNotThrow(() => checkShrink(100, 120, opts));
    assert.doesNotThrow(() => checkShrink(5, 4, opts));
    assert.throws(() => checkShrink(100, 79, opts), (e) => e instanceof StopBuild && e.label === STOP.shrink);
    assert.throws(() => checkShrink(5, 3, opts), StopBuild);
    assert.throws(() => checkShrink(1, 0, opts), StopBuild);
});

test('checkShrink allows any drop when overridden, closed or first build', () => {
    assert.doesNotThrow(() => checkShrink(100, 0, { allowShrink: true, closed: false }));
    assert.doesNotThrow(() => checkShrink(100, 0, { allowShrink: false, closed: true }));
    for (const prev of [null, undefined, 0]) {
        assert.doesNotThrow(() => checkShrink(prev, 0, { allowShrink: false, closed: false }));
    }
});

// ---------------------------------------------------------------------------
// Hostile and oversized cells
// ---------------------------------------------------------------------------

for (const word of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
    test(`"${word}" in sheet text is ordinary text, never an inherited property`, () => {
        const base = shape();

        // A computed key is an own property even for "__proto__": an unknown setting.
        assertStops(sheet(), STOP.settings, NOW, { ...SETTINGS, [word]: 'x' });

        const state = sheet();
        const row = addRegistrant(state, { Email: 'proto@example.org', 'First Name': 'P', State: word });
        const st = shape(state);
        assert.equal(person(st, 'proto@example.org', 'P').state, null);
        assert.ok(has(st, 'Registrations', row, 'State', PROBLEMS.badState));

        const info = sheet();
        info[DC][10][C.Section] = word;
        const i = shape(info);
        assert.equal(i.content.info.find((x) => x.title === 'New to this?').section, word);

        const headers = sheet();
        headers.Registrations[0].push(word);
        headers[DC][0].push(word);
        const h = shape(headers);
        assert.deepEqual([h.roster, h.content, h.warnings], [base.roster, base.content, base.warnings]);
    });
}

test('first names over 100 characters are dropped; the person stays', () => {
    const tabs = sheet();
    addRegistrant(tabs, { Email: 'long@example.org', 'First Name': 'x'.repeat(101), State: 'CA' });
    addRegistrant(tabs, { Email: 'ok@example.org', 'First Name': 'y'.repeat(100), State: 'CA' });
    const s = shape(tabs);
    assert.deepEqual(entry(s, 'long@example.org').people.map((p) => [p.firstName, p.state]), [[null, 'CA']]);
    assert.equal(entry(s, 'ok@example.org').people[0].firstName.length, 100);
});

test('text cells over 20,000 characters are bad cells', () => {
    const huge = 'z'.repeat(20001);
    const tabs = sheet();
    tabs[DC][8][C.Body] = huge;
    tabs[DC][9][C.Body] = 'w'.repeat(20000);
    const at = (column) => tabs.Registrations[0].indexOf(column);
    tabs.Registrations[1][at('State')] = huge; // Ada
    tabs._tickets[1].firstName = huge; // Grace
    tabs.Registrations[3][at('Email')] = huge; // Carl
    tabs.Registrations[7][at('District')] = huge; // Bob
    const s = shape(tabs);
    assert.equal(s.content.info.find((x) => x.section === 'The Ask'), undefined);
    assert.ok(has(s, DC, 9, 'Body', PROBLEMS.tooLong));
    assert.equal(s.content.info.find((x) => x.title === 'Before you arrive').body.length, 20000);
    // Registrations: an over-long field is nulled and the person stays; only an over-long Email drops the row.
    assert.equal(person(s, 'ada@example.org', 'Ada').state, null);
    assert.ok(has(s, 'Registrations', 2, 'State', PROBLEMS.tooLong));
    assert.deepEqual(entry(s, 'grace@example.org').people, [{ firstName: null, state: 'VA', district: 'VA-08' }]);
    assert.equal(person(s, 'bob@example.org', 'Bob').district, null);
    assert.ok(has(s, 'Registrations', 8, 'District', PROBLEMS.tooLong));
    assert.deepEqual(entry(s, 'sagan@example.org').people.map((p) => p.firstName), ['Ann', 'Carl']);
    assert.ok(has(s, 'Registrations', 4, 'Email', PROBLEMS.tooLong));
    assert.equal(s.count, 13);
    assert.ok(!JSON.stringify(s).includes('zzzz'));
});

// ---------------------------------------------------------------------------
// Mutation guards
// ---------------------------------------------------------------------------

test('staffDomain exempts exactly that domain, not look-alikes', () => {
    for (const email of ['someone@planetary.org.example.com', 'someone@notplanetary.org']) {
        const tabs = sheet();
        addRegistrant(tabs, { Email: email, 'First Name': 'S' });
        const settings = { ...SETTINGS, afterEventMessage: `Questions: ${email}` };
        assert.throws(
            () => shapeSheet(tabs, { now: NOW, timeZone: TZ, staffDomain: 'planetary.org', settings }),
            (e) => e.label === STOP.emailInContent,
            email
        );
    }
});

test('every single-seat place normalises a numeric district to ST-00; MT does not', () => {
    const singles = ['AK', 'DE', 'ND', 'SD', 'VT', 'WY', 'DC', 'AS', 'GU', 'MP', 'PR', 'VI'];
    const tabs = sheet();
    for (const st of [...singles, 'MT']) addRegistrant(tabs, { Email: `${st}@seat.example.org`, 'First Name': st, State: st, District: 3 });
    const s = shape(tabs);
    for (const st of singles) assert.equal(person(s, `${st.toLowerCase()}@seat.example.org`, st).district, `${st}-00`);
    assert.equal(person(s, 'mt@seat.example.org', 'MT').district, 'MT-03');
});

test('ticket email alone grants access, even while Registrations is empty or stale', () => {
    const tabs = sheet();
    tabs.Registrations[1][2] = true;
    tabs.Registrations[1][3] = 'wrong name';
    tabs._tickets.push({ email: '  NEW@example.org ', firstName: 'Ada', eligible: true });
    tabs._tickets.push({ email: 'unusable', firstName: 'X', eligible: true });
    const result = shape(tabs);
    assert.equal(result.count, 14);
    assert.equal(person(result, 'ada@example.org', 'Ada').district, 'CA-12');
    assert.equal(person(result, 'new@example.org', 'Ada').state, null);
    tabs.Registrations.length = 1;
    assert.deepEqual(shape(tabs).roster.map(r => r.email), result.roster.map(r => r.email));
    tabs.Cancellations = [[' CANCELLED ', ' email '], [true, ' Sagan@EXAMPLE.org '], [false, 'sagan@example.org'], [], [false]];
    assert.equal(entry(shape(tabs), 'sagan@example.org'), undefined);
    tabs.Cancellations[1][0] = false;
    assert.equal(entry(shape(tabs), 'sagan@example.org').people.length, 2);
});

test('guard includes voided tickets, sheet-only and cancellation-only addresses', () => {
    const tabs = sheet();
    tabs._tickets.push({ eligible: false, email: 'voided@example.org' });
    tabs._tickets = tabs._tickets.filter(t => t.firstName !== 'Ada');
    tabs.Cancellations.push(['former@example.org', false]);
    for (const email of ['former@example.org', 'ada@example.org', 'voided@example.org']) {
        tabs[DC][8][C.Body] = email;
        assertStops(tabs, STOP.emailInContent);
    }
});

test('sheet-only household members each keep their own location; same-name rows that disagree do not', () => {
    const tabs = sheet();
    for (const [name, State, District] of [['Pat', 'CA', 12], ['Sam', 'NY', 19], ['Lee', 'WA', 2], ['Lee', 'WA', 7]]) {
        addRow(tabs, { Email: 'home@example.org', 'First Name': name, State, District });
    }
    assert.deepEqual(entry(shape(tabs), 'home@example.org').people, [
        { firstName: 'Lee', state: 'WA', district: null },
        { firstName: 'Pat', state: 'CA', district: 'CA-12' },
        { firstName: 'Sam', state: 'NY', district: 'NY-19' }
    ]);
});

test('a cancelled row does not blank the location of the same email’s active row', () => {
    const tabs = sheet();
    const row = addRow(tabs, { Email: 'ada@example.org', 'First Name': 'Ada', Canceled: true, State: 'NY', District: 19 }); // now CA-12
    const s = shape(tabs);
    assert.deepEqual(entry(s, 'ada@example.org').people, [{ firstName: 'Ada', state: 'CA', district: 'CA-12' }]);
    assert.ok(!has(s, 'Registrations', row, 'District', PROBLEMS.conflict));
});

test('a Cancellations row with nothing in the read columns is ignored', () => {
    const tabs = sheet();
    tabs.Cancellations[0].push('Notes');
    tabs.Cancellations.push(['', '', 'secret-internal-note']);
    assert.equal(shape(tabs).count, shape(sheet()).count);
});
