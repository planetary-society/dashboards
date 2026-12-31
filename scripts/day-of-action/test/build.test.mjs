import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deriveCredentials, fromBase64, open, randomBytes, unlock } from '../../../docs/day-of-action/js/vault.js';
import { STOP } from '../shape.mjs';
import { LABELS, buildData, main } from '../build.mjs';

const FIXTURE_PATH = new URL('../../../tests/fixtures/day-of-action-sheet.json', import.meta.url);
const FIXTURE = JSON.parse(readFileSync(FIXTURE_PATH, 'utf8'));
// A literal, not event.json: that file is edited for each event. Settings are the fixture's stand-in.
const EVENT = {
    event: '2027-02',
    ticketTailorEventId: 'ev_123',
    title: '2027 Day of Action',
    congress: 120,
    salt: 'tps-doa-2027-02',
    iterations: 1000,
    timeZone: 'America/New_York',
    contactEmail: 'advocacy@staff.example.net',
    closedMessage: 'This dashboard is closed.',
    settings: FIXTURE._settings
};
const SECRET = randomBytes(32);
const NOW = new Date('2026-12-01T17:00:00Z');

const REGISTRANTS = [
    'ada@example.org', 'grace@example.org', 'sagan@example.org', 'bob@example.org', 'katherine@example.org',
    'dana@example.org', 'eli@example.org', 'gus@example.org', 'noname@example.org', 'hal@example.org',
    'ivy@example.org', 'jo@example.org', 'kim@example.org'
];
const CANCELLED = ['mae@example.org', 'fay@example.org'];
const FIRST_NAMES = ['Ada', 'Grace', 'Carl', 'Ann', 'Mae', 'Bob', 'Katherine', 'Dana', 'Eli', 'Fay', 'Gus', 'Hal', 'Ivy', 'Jo', 'Kim'];
const CANARIES = [
    'Example St', '555-01', 'secret-internal-note', 'DRAFT-NOT-PUBLISHED', 'Unpublished agenda row', 'Unpublished info row',
    'Lovelace', 'Hopper', 'Sagan', 'Nobody'
];

// Registrations columns (0-based) in the fixture.
const COL = { firstName: 3, district: 32, email: 34 };

const sheet = () => structuredClone(FIXTURE);
const build = (tabs = sheet(), previousText = null, opts = {}) =>
    buildData({ tabs, event: EVENT, previousText, secret: SECRET, now: NOW, ...opts });
const creds = (email, event = EVENT) => deriveCredentials(email, { salt: event.salt, iterations: event.iterations });
const unlockAs = async (fileText, email, event) => unlock(JSON.parse(fileText), await creds(email, event));

/** Rows 2+ of a tab in reverse, header kept. */
function shuffle(tabs, name) {
    const [header, ...rows] = tabs[name];
    tabs[name] = [header, ...rows.reverse()];
}

let first; // the first build from the fixture, shared by the tests that compare against it
const firstBuild = async () => (first ??= await build());

test('first build is recompiled and every registrant unlocks their own record and the content', async () => {
    const { status, fileText } = await firstBuild();
    assert.equal(status, 'recompiled');
    assert.ok(fileText.endsWith('}\n') && !fileText.includes('\n{'));
    const data = JSON.parse(fileText);
    assert.deepEqual(Object.keys(data), ['v', 'buildSalt', 'state', 'content', 'people']);
    const entries = Object.values(data.people);
    assert.equal(entries.length, 25);
    assert.equal(new Set(entries.map((e) => e.length)).size, 1, 'all entries the same length');

    for (const email of REGISTRANTS) {
        const got = await unlockAs(fileText, email);
        assert.ok(got, email);
        assert.ok(got.record.people.length >= 1);
        assert.equal(got.content.builtAt, NOW.toISOString());
        assert.ok(got.content.updates.length > 0);
    }
    const ada = await unlockAs(fileText, '  ADA@example.org ');
    // A person record is first name, state and district: nothing else.
    assert.deepEqual(ada.record.people, [{ firstName: 'Ada', state: 'CA', district: 'CA-12' }]);
    const sagan = await unlockAs(fileText, 'sagan@example.org');
    assert.deepEqual(sagan.record.people.map((p) => p.firstName), ['Ann', 'Carl']);

    for (const email of [...CANCELLED, 'not-registered@example.org', 'stranger@example.com']) {
        assert.equal(await unlockAs(fileText, email), null, email);
    }
});

test('the same input, re-sorted rows or a new Last Updated change nothing', async () => {
    const { fileText } = await firstBuild();
    const same = await build(sheet(), fileText);
    assert.deepEqual([same.status, same.fileText], ['no change', null]);

    const tabs = sheet();
    for (const name of ['Registrations', 'Virtual Training Attendance', 'Event Agenda']) shuffle(tabs, name);
    // Updates reversed and moved below the info rows; info keeps its order (equal Order sorts by sheet order).
    const [header, ...rows] = tabs['Event Info'];
    const isUpdate = (r) => r[1] === 'Updates';
    tabs['Event Info'] = [header, ...rows.filter((r) => !isUpdate(r)), ...rows.filter(isUpdate).reverse()];
    tabs._tickets.reverse();
    const lastUpdated = tabs.Overview.find((r) => r.includes('Last Updated'));
    lastUpdated[lastUpdated.indexOf('Last Updated') + 1] += 1.25;
    const shuffled = await build(tabs, fileText);
    assert.deepEqual([shuffled.status, shuffled.fileText], ['no change', null]);
});

test('a content-only edit re-seals the content and leaves every person entry byte-identical', async () => {
    const { fileText } = await firstBuild();
    const tabs = sheet();
    tabs['Event Info'].push([true, 'Updates', 46410, 'Parking update', 'Use the north garage.']);
    const later = new Date('2026-12-02T09:00:00Z');
    const { status, fileText: next } = await build(tabs, fileText, { now: later });
    assert.equal(status, 'content updated');

    const before = JSON.parse(fileText);
    const after = JSON.parse(next);
    assert.equal(after.buildSalt, before.buildSalt);
    assert.equal(JSON.stringify(after.people), JSON.stringify(before.people));
    assert.notEqual(after.content, before.content);

    const grace = await unlockAs(next, 'grace@example.org');
    assert.ok(grace.content.updates.some((u) => u.title === 'Parking update'));
    assert.equal(grace.content.builtAt, later.toISOString());

    const again = await build(tabs, next, { now: later });
    assert.equal(again.status, 'no change');
});

test('an event.json settings change is a content update; a past close date closes', async () => {
    const { fileText } = await firstBuild();
    const withSettings = (change) => ({ ...EVENT, settings: { ...EVENT.settings, ...change } });
    const run = (event, previousText) => buildData({ tabs: sheet(), event, previousText, secret: SECRET, now: NOW });

    const changed = await run(withSettings({ dayOfMessage: 'Doors open at 8.' }), fileText);
    assert.equal(changed.status, 'content updated');
    assert.equal(JSON.stringify(JSON.parse(changed.fileText).people), JSON.stringify(JSON.parse(fileText).people));
    assert.equal((await unlockAs(changed.fileText, 'ada@example.org')).content.settings.dayOfMessage, 'Doors open at 8.');
    assert.equal((await run(withSettings({ dayOfMessage: 'Doors open at 8.' }), changed.fileText)).status, 'no change');

    const closed = await run(withSettings({ dashboardCloses: '2026-11-30' }), fileText);
    assert.equal(closed.status, 'closed');
    assert.deepEqual(Object.keys(JSON.parse(closed.fileText)), ['v', 'closed', 'state']);
});

const LISTING_CHANGES = {
    'a new registrant': (tabs) => {
        tabs._tickets.push({ email: 'zed@example.org', firstName: 'Zed', eligible: true });
    },
    'a cancellation': (tabs) => {
        tabs.Cancellations.push(['ada@example.org', true]);
    },
    'a district filled in': (tabs) => {
        tabs.Registrations.find((r) => r[COL.firstName] === 'Ann')[COL.district] = 19;
    }
};

test('a change only in columns or tabs the build does not read is no change', async () => {
    const { fileText } = await firstBuild();
    const tabs = sheet();
    const header = tabs.Registrations[0];
    for (const row of tabs.Registrations.slice(1)) {
        if (!Array.isArray(row)) continue;
        row[header.indexOf('Status')] = 'Returning';
        row[header.indexOf('Sent to AA')] = !row[header.indexOf('Sent to AA')];
    }
    tabs['Virtual Training Attendance'].push([46402.8, 'Grace', 'Hopper', 'grace@example.org']);
    const { status, fileText: next } = await build(tabs, fileText);
    assert.deepEqual([status, next], ['no change', null]);
});

for (const [name, change] of Object.entries(LISTING_CHANGES)) {
    test(`${name} recompiles with a new salt, new ids and a new content key`, async () => {
        const { fileText } = await firstBuild();
        const tabs = sheet();
        change(tabs);
        const { status, fileText: next } = await build(tabs, fileText);
        assert.equal(status, 'recompiled');
        const before = JSON.parse(fileText);
        const after = JSON.parse(next);
        assert.notEqual(after.buildSalt, before.buildSalt);
        const oldIds = new Set(Object.keys(before.people));
        assert.ok(Object.keys(after.people).every((id) => !oldIds.has(id)));
        const oldKey = (await unlockAs(fileText, 'kim@example.org')).record.k;
        const newKey = (await unlockAs(next, 'kim@example.org')).record.k;
        assert.notEqual(newKey, oldKey);
    });
}

test('a cancelled registrant is cut off, including with their old content key', async () => {
    const { fileText } = await firstBuild();
    const oldRecord = (await unlockAs(fileText, 'ada@example.org')).record;
    const tabs = sheet();
    LISTING_CHANGES['a cancellation'](tabs);
    const { fileText: next } = await build(tabs, fileText);
    assert.equal(await unlockAs(next, 'ada@example.org'), null);
    await assert.rejects(open(fromBase64(oldRecord.k), JSON.parse(next).content));
});

test('changing salt or iterations in event.json forces a recompile', async () => {
    const { fileText } = await firstBuild();
    for (const event of [{ ...EVENT, salt: 'tps-doa-2027-b' }, { ...EVENT, iterations: 1001 }]) {
        const { status, fileText: next } = await buildData({ tabs: sheet(), event, previousText: fileText, secret: SECRET, now: NOW });
        assert.equal(status, 'recompiled');
        assert.ok(await unlockAs(next, 'eli@example.org', event));
    }
});

test('closing publishes a bare closed file, and moving the clock back reopens it', async () => {
    const { fileText } = await firstBuild();
    const closesDay = new Date('2027-02-15T15:00:00Z'); // Dashboard closes = 2027-02-15
    // Half the roster gone at the same time: the shrink guard does not apply once closed.
    const tabs = sheet();
    tabs._tickets = tabs._tickets.filter((_, i) => i % 2 === 0);
    const closed = await build(tabs, fileText, { now: closesDay });
    assert.equal(closed.status, 'closed');
    const data = JSON.parse(closed.fileText);
    assert.deepEqual(Object.keys(data), ['v', 'closed', 'state']);
    assert.equal(data.closed, true);

    const again = await build(tabs, closed.fileText, { now: new Date('2027-03-01T15:00:00Z') });
    assert.deepEqual([again.status, again.fileText], ['no change', null]);

    const reopened = await build(sheet(), closed.fileText, { now: new Date('2027-02-14T15:00:00Z') });
    assert.equal(reopened.status, 'recompiled');
    assert.ok(await unlockAs(reopened.fileText, 'hal@example.org'));
});

test('the shrink guard stops a large drop unless allowShrink is set', async () => {
    const { fileText } = await firstBuild();
    const tabs = sheet();
    const gone = new Set(['bob@example.org', 'dana@example.org', 'eli@example.org']); // 13 → 10
    tabs._tickets = tabs._tickets.filter(t => !gone.has(t.email));
    tabs.Registrations = tabs.Registrations.filter(r => !gone.has(r[COL.email]));
    await assert.rejects(build(tabs, fileText), (err) => err.label === STOP.shrink);
    const allowed = await build(tabs, fileText, { allowShrink: true });
    assert.equal(allowed.status, 'recompiled');
});

test('a corrupt, foreign-version or foreign-secret previous file means a fresh recompile', async () => {
    const { fileText } = await firstBuild();
    const otherSecret = await buildData({ tabs: sheet(), event: EVENT, previousText: null, secret: randomBytes(32), now: NOW });
    const previous = [
        '{not json',
        '',
        'null',
        JSON.stringify({ ...JSON.parse(fileText), v: 2 }),
        JSON.stringify({ ...JSON.parse(fileText), state: 'AAAA' }),
        otherSecret.fileText
    ];
    for (const text of previous) assert.equal((await build(sheet(), text)).status, 'recompiled');
});

test('a previous file whose state and closed flag disagree counts as no previous build', async () => {
    const live = JSON.parse((await firstBuild()).fileText);
    const closesDay = new Date('2027-02-15T15:00:00Z');
    const closed = JSON.parse((await build(sheet(), JSON.stringify(live), { now: closesDay })).fileText);
    // A closed state inside a file not marked closed: while closed, rewrite the closed file rather than trust it.
    const closedStateOpenFile = JSON.stringify({ ...live, state: closed.state });
    assert.equal((await build(sheet(), closedStateOpenFile, { now: closesDay })).status, 'closed');
    assert.equal((await build(sheet(), closedStateOpenFile)).status, 'recompiled');
    // An open state in a file marked closed (with or without the open fields).
    for (const file of [{ ...live, closed: true }, { v: live.v, closed: true, state: live.state }]) {
        assert.equal((await build(sheet(), JSON.stringify(file))).status, 'recompiled');
    }
});

test('the sealed state is the same length whatever the registrant count', async () => {
    const tabs = sheet();
    for (let i = 0; i < 117; i++) tabs._tickets.push({ email: `extra${i}@example.org`, eligible: true });
    const big = JSON.parse((await build(tabs)).fileText);
    const small = JSON.parse((await firstBuild()).fileText);
    assert.equal(Object.keys(big.people).length, 150); // 130 registrants, padded to a multiple of 25
    assert.equal(big.state.length, small.state.length);
    const closed = JSON.parse((await build(tabs, null, { now: new Date('2027-02-15T15:00:00Z') })).fileText);
    assert.equal(closed.state.length, small.state.length);
});

test('an email holding many tickets still gives entries all of one length', async () => {
    const tabs = sheet();
    for (let i = 0; i < 8; i++) {
        tabs._tickets.push({ email: 'ada@example.org', firstName: `Ticketholder-with-a-long-name-${i}`, eligible: true });
    }
    const { fileText } = await build(tabs);
    const entries = Object.values(JSON.parse(fileText).people);
    assert.equal(entries.length, 25);
    assert.equal(new Set(entries.map((e) => e.length)).size, 1);
    assert.ok(entries[0].length > 720, 'padded past one 512-byte block');
    assert.equal((await unlockAs(fileText, 'ada@example.org')).record.people.length, 9);
});

test('the file holds only ciphertext: no canary, no @, no name', async () => {
    const { fileText } = await firstBuild();
    assert.ok(!fileText.includes('@'));
    for (const canary of CANARIES) assert.ok(!fileText.includes(canary), canary);
    // Short names can occur by chance inside base64, so check the longer ones verbatim...
    for (const name of FIRST_NAMES.filter((n) => n.length >= 5)) assert.ok(!fileText.includes(name), name);
    // ...and that every value is base64 or a hex id, which rules out any readable text.
    const data = JSON.parse(fileText);
    const b64 = /^[A-Za-z0-9+/]+={0,2}$/;
    for (const v of [data.buildSalt, data.state, data.content, ...Object.values(data.people)]) assert.match(v, b64);
    for (const id of Object.keys(data.people)) assert.match(id, /^[0-9a-f]{32}$/);
});

// ---- Outer layer -------------------------------------------------------------

const FAKE_KEY = '-----BEGIN PRIVATE KEY-----\nMIIfakeKEYmaterialDoNotPrint\n-----END PRIVATE KEY-----\n';
const ENV = {
    TICKET_TAILOR_API_KEY: 'fakeKEY',
    GOOGLE_SERVICE_ACCOUNT_B64: Buffer.from(JSON.stringify({ client_email: 'svc@proj.iam.gserviceaccount.com', private_key: FAKE_KEY })).toString('base64'),
    DOA_SHEET_ID: 'sheet-id-123',
    DOA_BUILD_SECRET: Buffer.from(SECRET).toString('base64')
};
const LEAKS = ['@', 'PRIVATE', 'fakeKEY', 'secret-internal-note', 'Lovelace', 'Ada', 'sheet-id-123', '{', 'Unexpected'];

const fetchTickets = async () => Response.json({
    links: { next: null },
    data: FIXTURE._tickets.map((t, i) => ({
        id: 'it_' + i, event_id: EVENT.ticketTailorEventId, ticket_type_id: 'tt_1',
        email: t.email, first_name: t.firstName, status: t.eligible ? 'valid' : 'voided'
    }))
});

/** Run main with stubbed Ticket Tailor and Google clients. */
async function runMain({ argv = [], env = ENV, client = {}, event = EVENT, fetch = fetchTickets } = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'doa-build-'));
    const lines = [];
    const requests = [];
    const stub = {
        authorize: async () => ({}),
        request: async ({ url }) => {
            requests.push(url);
            if (url.includes('fields=sheets.properties.title')) {
                const titles = Object.keys(FIXTURE).filter((t) => !t.startsWith('_'));
                return { data: { sheets: [...titles, 'Run of Show'].map((title) => ({ properties: { title } })) } };
            }
            const ranges = new URL(url).searchParams.getAll('ranges').map((r) => r.slice(1, -1).replaceAll("''", "'"));
            return { data: { valueRanges: ranges.map((t) => ({ range: t, values: FIXTURE[t] })) } };
        },
        ...client
    };
    const code = await main({
        argv: ['--out', join(dir, 'data.json'), ...argv],
        env,
        deps: { event, fetch, now: NOW, createClient: async () => stub, stdout: (l) => lines.push(l), stderr: (l) => lines.push(l) }
    });
    return { code, lines, requests, dir };
}

function assertClean(lines) {
    for (const line of lines) for (const leak of LEAKS) assert.ok(!line.includes(leak), `printed "${leak}": ${line}`);
}

test('a void vetoes every registration for the email in either order, even with an unchecked sheet row', async () => {
    const { data } = await (await fetchTickets()).json();
    const voided = { ...data[0], id: 'it_void', email: ' ADA@Example.org ', status: 'voided' };
    const addOn = { ...voided, id: 'it_extra', email: 'kim@example.org', add_on_id: 'ao_1' };
    for (const tickets of [[voided, ...data], [...data, voided]]) {
        const run = await runMain({ fetch: async () => Response.json({ links: { next: null }, data: [...tickets, addOn] }) });
        assert.equal(run.code, 0);
        const file = readFileSync(join(run.dir, 'data.json'), 'utf8');
        assert.equal(await unlockAs(file, 'ada@example.org'), null);
        assert.equal(await unlockAs(file, 'mae@example.org'), null);
        assert.ok(await unlockAs(file, 'kim@example.org'));
    }
});

test('real path with a stubbed Google: two reads, quoted ranges, one file written, status printed', async () => {
    const warnings = join(mkdtempSync(join(tmpdir(), 'doa-warn-')), 'warnings.md');
    const { code, lines, requests, dir } = await runMain({ env: { ...ENV, DOA_WARNINGS_FILE: warnings } });
    assert.equal(code, 0);
    assert.deepEqual(lines, ['recompiled']);
    assert.equal(requests.length, 2);
    const batch = new URL(requests[1]);
    assert.equal(batch.pathname, '/v4/spreadsheets/sheet-id-123/values:batchGet');
    assert.equal(batch.searchParams.get('valueRenderOption'), 'UNFORMATTED_VALUE');
    assert.equal(batch.searchParams.get('dateTimeRenderOption'), 'SERIAL_NUMBER');
    assert.equal(batch.searchParams.get('majorDimension'), 'ROWS');
    assert.ok(batch.searchParams.getAll('ranges').includes("'Event Info'"));
    // Tabs outside the contract are never requested, including the training tab the build no longer reads.
    assert.ok(!batch.searchParams.getAll('ranges').includes("'Virtual Training Attendance'"));
    assert.ok(!batch.searchParams.getAll('ranges').includes("'Run of Show'"));
    assert.deepEqual(readdirSync(dir), ['data.json']);
    assert.ok(await unlockAs(readFileSync(join(dir, 'data.json'), 'utf8'), 'jo@example.org'));
    assert.match(readFileSync(warnings, 'utf8'), /^- Event Agenda row 9: Date is not a date\n/);
});

test('a tab missing from the spreadsheet is not requested', async () => {
    const requests = [];
    const { code } = await runMain({
        client: {
            request: async ({ url }) => {
                requests.push(url);
                if (url.includes('fields=')) return { data: { sheets: [{ properties: { title: 'Cancellations' } }] } };
                return { data: { valueRanges: [{ values: FIXTURE.Cancellations }] } };
            }
        }
    });
    assert.equal(code, 0);
    assert.deepEqual(new URL(requests[1]).searchParams.getAll('ranges'), ["'Cancellations'"]);
});

test('sign-in and sheet failures print only a fixed label and a class name', async () => {
    class GaxiosError extends Error {}
    const secretText = `ada@example.org ${FAKE_KEY} secret-internal-note`;
    /** A Gaxios-like error: the message and body carry sheet text; only the status may be printed. */
    const httpError = (response, status) => {
        const err = new GaxiosError(`${response?.status} ${secretText}`);
        err.response = { ...response, data: { error: { message: secretText } }, statusText: secretText };
        if (status !== undefined) err.status = status;
        return err;
    };
    const failRequest = (...args) => ({ request: async () => { throw httpError(...args); } });
    const cases = [
        [{ authorize: async () => Promise.reject(new Error(secretText)) }, `${LABELS.signIn} (Error)`],
        [{ authorize: () => { throw new TypeError(secretText); } }, `${LABELS.signIn} (TypeError)`],
        [{ authorize: async () => { throw httpError({}, 400); } }, `${LABELS.signIn} (GaxiosError 400)`],
        [failRequest({ status: 403 }), `${LABELS.sheet} (GaxiosError 403)`],
        [failRequest({ status: 404 }, 404), `${LABELS.sheet} (GaxiosError 404)`],
        [failRequest({ status: '403' }), `${LABELS.sheet} (GaxiosError)`],
        [failRequest({ status: 999 }, 'ada@example.org'), `${LABELS.sheet} (GaxiosError)`],
        [failRequest({ status: 403.5 }, 42), `${LABELS.sheet} (GaxiosError)`],
        [{ request: async () => ({ data: `{"sheets": [ ${secretText}` }) }, `${LABELS.sheet} (TypeError)`],
        [{ request: async () => JSON.parse(`{${secretText}`) }, `${LABELS.sheet} (SyntaxError)`]
    ];
    for (const [client, expected] of cases) {
        const { code, lines, dir } = await runMain({ client });
        assert.equal(code, 1);
        assert.deepEqual(lines, [expected]);
        assertClean(lines);
        assert.deepEqual(readdirSync(dir), []);
    }
});

test('bad configuration prints a fixed label', async () => {
    const cases = [
        [{ env: { ...ENV, GOOGLE_SERVICE_ACCOUNT_B64: Buffer.from(`{"private_key": "${FAKE_KEY}`).toString('base64') } }, `${LABELS.config} (SyntaxError)`],
        [{ env: { ...ENV, DOA_BUILD_SECRET: 'c2hvcnQ=' } }, `${LABELS.config} (RangeError)`],
        [{ env: { ...ENV, TICKET_TAILOR_API_KEY: '' } }, `${LABELS.config} (TypeError)`],
        [{ event: { ...EVENT, ticketTailorEventId: '2027-02' } }, `${LABELS.config} (TypeError)`],
        [{ env: { ...ENV, DOA_SHEET_ID: '' } }, `${LABELS.config} (TypeError)`],
        [{ argv: ['--iterations', '10'] }, LABELS.fixtureOnly],
        [{ argv: ['--now', '2027-03-01T00:00:00Z'] }, LABELS.fixtureOnly],
        [{ argv: ['--fixture', '/nonexistent.json'], env: { DOA_BUILD_SECRET: ENV.DOA_BUILD_SECRET } }, `${LABELS.fixture} (Error)`]
    ];
    for (const [opts, expected] of cases) {
        const { code, lines } = await runMain(opts);
        assert.equal(code, 1);
        assert.deepEqual(lines, [expected]);
        assertClean(lines);
    }
});

test('a StopBuild prints its label and where, nothing else', async () => {
    const tabs = sheet();
    tabs['Event Info'][2][4] = 'Ask grace@example.org about it. secret-internal-note';
    const { code, lines } = await runMain({
        client: {
            request: async ({ url }) =>
                url.includes('fields=')
                    ? { data: { sheets: Object.keys(tabs).map((title) => ({ properties: { title } })) } }
                    : { data: { valueRanges: new URL(url).searchParams.getAll('ranges').map((r) => ({ values: tabs[r.slice(1, -1)] })) } }
        }
    });
    assert.equal(code, 1);
    assert.deepEqual(lines, [`Stopped: ${STOP.emailInContent} (Event Info, row 3, Body)`]);
});

test('bad event.json settings print the fixed label only; a leaking setting prints its key, no row', async () => {
    const bad = await runMain({ event: { ...EVENT, settings: { ...EVENT.settings, dashboardCloses: '2027-02-30' } } });
    assert.equal(bad.code, 1);
    assert.deepEqual(bad.lines, [`Stopped: ${STOP.settings}`]);
    assert.deepEqual(readdirSync(bad.dir), []);

    const leak = await runMain({ event: { ...EVENT, settings: { ...EVENT.settings, dayOfMessage: 'Ask grace@example.org' } } });
    assert.equal(leak.code, 1);
    assert.deepEqual(leak.lines, [`Stopped: ${STOP.emailInContent} (event.json, dayOfMessage)`]);
    assertClean(leak.lines);
});

test('fixture mode writes only --out, then sees no change; it needs --out', async () => {
    const argv = ['--fixture', FIXTURE_PATH.pathname, '--iterations', '1000', '--now', NOW.toISOString()];
    // No settings in the event: the fixture's _settings fill them in.
    const first = await runMain({ argv, env: {}, event: { ...EVENT, settings: undefined } });
    assert.equal(first.code, 0);
    assert.equal(first.lines.at(-1), 'recompiled');
    assert.ok(first.lines.some((l) => l.startsWith('Sheet warnings:')));
    assertClean(first.lines);
    assert.deepEqual(readdirSync(first.dir), ['data.json']);

    const out = join(first.dir, 'data.json');
    assert.equal((await unlockAs(readFileSync(out, 'utf8'), 'jo@example.org')).content.settings.dashboardCloses, '2027-02-15');
    const before = readFileSync(out, 'utf8');
    const lines = [];
    const code = await main({ argv: [...argv, '--out', out], env: {}, deps: { event: EVENT, stdout: (l) => lines.push(l), stderr: (l) => lines.push(l) } });
    assert.equal(code, 0);
    assert.equal(lines.at(-1), 'no change');
    assert.equal(readFileSync(out, 'utf8'), before);

    const noOut = [];
    assert.equal(await main({ argv, env: {}, deps: { stdout: (l) => noOut.push(l), stderr: (l) => noOut.push(l) } }), 1);
    assert.deepEqual(noOut, [LABELS.config]);
});

test('warnings file: the fixture list, and empty for a clean sheet', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'doa-warnings-'));
    const file = join(dir, 'warnings.md');
    const fixtureRun = await runMain({ argv: ['--fixture', FIXTURE_PATH.pathname, '--iterations', '1000'], env: { DOA_WARNINGS_FILE: file } });
    assert.equal(fixtureRun.code, 0);
    assert.equal(
        readFileSync(file, 'utf8'),
        [
            '- Event Agenda row 9: Date is not a date',
            '- Event Info row 5: Date is not a date',
            '- Event Info row 6: Title is blank',
            '- Event Info row 19: Title is blank',
            '- Registrations row 5: District has conflicting locations for the same email',
            '- Registrations row 7: Email is blank',
            '- Registrations row 10: District is not a recognised district',
            '- Registrations row 10: State is not a recognised state',
            '- Registrations row 16: District is in a different state from the State column',
            '- Registrations row 17: District is not a recognised district',
            ''
        ].join('\n')
    );
    assert.ok(!fixtureRun.lines.some((l) => l.startsWith('Sheet warnings')));

    const clean = {
        _tickets: FIXTURE._tickets,
        Cancellations: FIXTURE.Cancellations,
        Registrations: [
            ['Email', 'Canceled', 'First Name', 'State', 'District', 'Status', 'Sent to AA'],
            ['a@example.org', false, 'A', 'CA', 12, 'First Time', true]
        ],
        'Virtual Training Attendance': [['Email'], ['a@example.org']],
        Overview: [['Training Day', 46418], ['Day of Action', 46419]],
        'Event Info': [['Publish', 'Section', 'Date', 'Title', 'Body', 'Link label', 'Link URL', 'Order', 'Pin']],
        'Event Agenda': [['Publish', 'Date', 'Start', 'End', 'Title', 'Location', 'Link', 'Details']]
    };
    const cleanPath = join(dir, 'clean.json');
    writeFileSync(cleanPath, JSON.stringify(clean));
    const cleanRun = await runMain({ argv: ['--fixture', cleanPath, '--iterations', '1000'], env: { DOA_WARNINGS_FILE: file } });
    assert.equal(cleanRun.code, 0);
    assert.equal(readFileSync(file, 'utf8'), '');
    // Whole-tab problems have no row.
    const { warningLine } = await import('../build.mjs');
    assert.equal(warningLine({ tab: 'Event Info', row: null, column: null, problem: 'tab is missing' }), 'Event Info: tab is missing');
});

test('a closed event publishes without either provider', async () => {
    const event = { ...EVENT, settings: { dashboardCloses: '2026-11-30' } };
    const run = await runMain({ event, env: { DOA_BUILD_SECRET: ENV.DOA_BUILD_SECRET } });
    assert.deepEqual(run.lines, ['closed']);
    assert.deepEqual(run.requests, []);
});

test('Ticket Tailor failures stop before writing and never log response data', async () => {
    for (const response of [new Response('ada@example.org', { status: 401 }), Response.json({ data: [], links: {} })]) {
        const run = await runMain({ fetch: async () => response });
        assert.equal(run.code, 1);
        assertClean(run.lines);
        assert.match(run.lines[0], /^Stopped: Ticket Tailor/);
        assert.deepEqual(readdirSync(run.dir), []);
    }
});

test('new ticket unlocks before enrichment, then gets its district without changing login', async () => {
    const tabs = sheet();
    LISTING_CHANGES['a new registrant'](tabs);
    const first = await build(tabs);
    const people = async text => (await unlockAs(text, 'zed@example.org')).record.people;
    assert.deepEqual(await people(first.fileText), [{ firstName: 'Zed', state: null, district: null }]);
    tabs.Registrations = [['Email','State','District'], ['zed@example.org','WA',2]];
    const next = await build(tabs, first.fileText);
    assert.deepEqual(await people(next.fileText), [{ firstName: 'Zed', state: 'WA', district: 'WA-02' }]);
});

test('sheet guests unlock independently, without duplicating ticket holders or overriding either veto', async () => {
    const tabs = sheet();
    tabs.Registrations = [
        ['Email', 'Canceled', 'First Name', 'State', 'District'],
        [' Guest@Example.org ', false, 'Guest', '', ''],
        ['guest@example.org', 'FALSE', 'Guest', '', ''],
        ['unnamed@example.org', false, '', 'VA', 8],
        ['ada@example.org', false, 'Sheet name', 'CA', 12],
        ['fay@example.org', false, 'Voided ticket'],
        ['mae@example.org', false, 'Checked cancellation'],
        ['former@example.org', true, 'Cancelled row'],
        ['invalid@example.org', 'unknown', 'Malformed checkbox']
    ];
    const first = await build(tabs);
    const people = async email => (await unlockAs(first.fileText, email))?.record.people;
    assert.deepEqual(await people('guest@example.org'), [{ firstName: 'Guest', state: null, district: null }]);
    assert.deepEqual(await people('unnamed@example.org'), [{ firstName: null, state: 'VA', district: 'VA-08' }]);
    assert.deepEqual(await people('ada@example.org'), [{ firstName: 'Ada', state: 'CA', district: 'CA-12' }]);
    assert.ok(await people('grace@example.org'));
    for (const email of ['fay', 'mae', 'former', 'invalid']) assert.equal(await people(email + '@example.org'), undefined);
    tabs.Cancellations.push(['GUEST@example.org', true]);
    const next = await build(tabs, first.fileText);
    assert.equal(await unlockAs(next.fileText, 'guest@example.org'), null);
});
