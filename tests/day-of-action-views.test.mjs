import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { shapeSheet } from '../scripts/day-of-action/shape.mjs';
import { parseCSV } from '../docs/shared/js/utils.js';
import { CONTACT } from '../docs/shared/js/constants.js';
import {
    BROWSE_ALL,
    COPY,
    agendaView,
    contactEmail,
    dateTrack,
    dayLabel,
    delegationView,
    greeting,
    headerContact,
    infoView,
    jumpNav,
    latestUpdate,
    monthDay,
    notFoundView,
    nowCard,
    shortDate,
    slug,
    staleNotice,
    timelinePhase,
    updateAnchor,
    updatesView,
    zones,
    zoneTitle
} from '../docs/day-of-action/js/views.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const TZ = 'America/New_York';
// A literal, not event.json: that file is edited for each new event and this suite gates the daily deploy.
const EVENT = {
    event: '2027',
    title: '2027 Day of Action',
    congress: 120,
    salt: 'tps-doa-2027',
    iterations: 600000,
    timeZone: TZ,
    contactEmail: 'staff@example.org',
    closedMessage: 'This dashboard is closed. Thank you to everyone who took part.'
};
const FIXTURE = JSON.parse(read('./fixtures/day-of-action-sheet.json'));
const SHAPED = shapeSheet(FIXTURE, {
    now: new Date('2026-12-01T17:00:00Z'),
    timeZone: TZ,
    settings: FIXTURE._settings
});
const content = (edit = () => {}) => {
    const c = structuredClone({ ...SHAPED.content, builtAt: '2026-12-01T17:00:00.000Z' });
    edit(c);
    return c;
};
const peopleOf = (email) => structuredClone(SHAPED.roster.find((e) => e.email === email).people);

// Every test date is in winter, when Eastern time is UTC-5.
// 00:30 ET is still the previous day in Pacific time; 23:30 ET is already the next day in UTC.
const et = (iso, hhmm) => {
    const [y, m, d] = iso.split('-').map(Number);
    const [h, mi] = hhmm.split(':').map(Number);
    return new Date(Date.UTC(y, m - 1, d, h + 5, mi));
};
const EDGES = ['00:30', '23:30'];

/** Every string anywhere in a value. */
const strings = (v) =>
    typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v).flatMap(strings) : [];
const OUTPUTS = [];
const keep = (v) => (OUTPUTS.push(v), v);

// ---- timeline ----

test('phase by calendar day in the event time zone, at both edges of each day', () => {
    const cases = [
        ['2027-01-02', 'before', '30 days until the Day of Action'],
        ['2027-01-30', 'before', '2 days until the Day of Action'],
        ['2027-01-31', 'training', 'In-person training is today. The Day of Action is tomorrow.'],
        ['2027-02-01', 'event', null],
        ['2027-02-02', 'after', null],
        ['2027-02-14', 'after', null],
        ['2027-02-15', 'closed', null]
    ];
    for (const [day, phase, line] of cases) {
        for (const at of EDGES) {
            const got = keep(timelinePhase(content(), et(day, at), TZ));
            assert.deepEqual(got, { phase, today: day, line }, `${day} ${at}`);
        }
    }
});

test('closed when Dashboard closes is today or earlier, open when it is blank', () => {
    assert.equal(timelinePhase(content(), et('2027-03-01', '12:00'), TZ).phase, 'closed');
    const open = content((c) => (c.settings.dashboardCloses = null));
    assert.equal(timelinePhase(open, et('2027-03-01', '12:00'), TZ).phase, 'after');
    const early = content((c) => (c.settings.dashboardCloses = '2026-12-01'));
    assert.equal(timelinePhase(early, et('2026-12-01', '00:30'), TZ).phase, 'closed');
    assert.equal(timelinePhase(early, et('2026-11-30', '23:30'), TZ).phase, 'before');
});

test('without a Training Day the countdown runs straight to the Day of Action', () => {
    const c = content((x) => (x.dates.trainingDay = null));
    for (const at of EDGES) {
        assert.deepEqual(timelinePhase(c, et('2027-01-31', at), TZ), {
            phase: 'before',
            today: '2027-01-31',
            line: 'The Day of Action is tomorrow.'
        });
        assert.equal(timelinePhase(c, et('2027-02-01', at), TZ).phase, 'event');
    }
});

test('Training Day more than a day early says how many days remain', () => {
    const c = content((x) => (x.dates.trainingDay = '2027-01-29'));
    assert.equal(timelinePhase(c, et('2027-01-29', '23:30'), TZ).line, 'In-person training is today. The Day of Action is in 3 days.');
});

test('without a Day of Action date: no countdown or phases, next agenda item only', () => {
    const c = content((x) => (x.dates.dayOfAction = null));
    for (const at of EDGES) {
        assert.deepEqual(timelinePhase(c, et('2027-01-31', at), TZ), { phase: 'undated', today: '2027-01-31', line: null });
    }
    const card = keep(nowCard(c, et('2027-02-01', '08:45'), TZ));
    assert.equal(card.line, null);
    assert.equal(card.bannerMarkdown, null);
    assert.equal(card.item.title, 'Check-in and breakfast');
});

// ---- "Now" card ----

test('Now card before the event: phase line, next item, deadlines, portal not yet open', () => {
    const card = keep(nowCard(content(), et('2027-01-02', '23:30'), TZ));
    assert.equal(card.phase, 'before');
    assert.equal(card.line, '30 days until the Day of Action');
    assert.equal(card.bannerMarkdown, null);
    assert.equal(card.item.title, 'Virtual training');
    assert.equal(card.itemHeading, 'Next');
    assert.equal(card.itemWhen, 'Friday, January 15');
    assert.equal(card.item.location, 'Online');
    assert.equal(card.todayRows, null, 'rows only on the Day of Action');
    assert.equal(card.todayEmptyText, null);
    assert.equal('nextStep' in card, false, 'no per-person next step');
    assert.equal(card.scheduleLine, null);
    assert.deepEqual(card.portal, {
        title: 'Your meeting schedule',
        link: null,
        explain: null,
        opensText: 'Opens January 25.',
        noteMarkdown: 'Sign in with the email you registered with.'
    });
    assert.equal(card.bar, null, 'no bottom bar before the schedule opens');
    assert.equal(card.primaryAction, null);
    assert.equal(card.phone, null);
    assert.equal(card.emptyText, null);
});

test('Now card: the Next item carries its date, time range and place', () => {
    const card = keep(nowCard(content(), et('2027-01-31', '09:00'), TZ));
    assert.equal(card.itemHeading, 'Next');
    assert.equal(card.item.title, 'In-person training');
    assert.equal(card.itemWhen, 'Today, 12:00 PM – 5:00 PM ET');
    assert.equal(card.item.location, 'Example Hotel, Ballroom A');
    const later = nowCard(content(), et('2027-01-26', '09:00'), TZ);
    assert.equal(later.itemWhen, 'Sunday, January 31, 12:00 PM – 5:00 PM ET');
});

const schedules = (c) => c.info.find((r) => r.section === 'Schedules');
const PORTAL = {
    title: 'Your meeting schedule',
    link: { label: 'Open your meeting schedule', href: 'https://schedule.example.org/tps' },
    explain: "Opens Advocacy Associates' site, which has its own sign-in.",
    opensText: null,
    noteMarkdown: 'Sign in with the email you registered with.'
};

test('portal: the Schedules row, in every open phase; plain text until the release date', () => {
    const portal = (edit, day) => nowCard(content(edit), et(day, '00:30'), TZ).portal;
    assert.deepEqual(portal(undefined, '2027-01-24'), {
        ...PORTAL, link: null, explain: null, opensText: 'Opens January 25.'
    });
    assert.deepEqual(portal(undefined, '2027-01-25'), PORTAL);
    assert.equal(portal((c) => (c.settings.scheduleReleaseDate = null), '2027-01-02').link.label, 'Open your meeting schedule');
    assert.equal(portal((c) => (schedules(c).linkLabel = 'See my meetings'), '2027-01-25').link.label, 'See my meetings');
    assert.equal(portal((c) => (schedules(c).linkLabel = 'See my meetings'), '2027-01-02').link, null, 'a custom label still waits');
    assert.equal(portal((c) => (schedules(c).body = null), '2027-01-25').noteMarkdown, null);
    // Every open phase, even for someone with no meetings booked.
    for (const [day, phase] of [['2027-01-26', 'before'], ['2027-01-31', 'training'], ['2027-02-01', 'event'], ['2027-02-02', 'after']]) {
        const card = keep(nowCard(content(), et(day, '10:00'), TZ));
        assert.equal(card.phase, phase);
        assert.deepEqual(card.portal, PORTAL, phase);
    }
    // Section matched trimmed and in any case; the first in sort order wins.
    const first = portal((c) => c.info.unshift({ ...schedules(c), section: ' SCHEDULES ', title: 'First', linkUrl: 'https://first.example.org' }), '2027-01-25');
    assert.deepEqual([first.title, first.link.href], ['First', 'https://first.example.org']);
});

test('bottom bar: the schedule button whenever it is open; the call button on the two event days', () => {
    const bar = (day, edit, at = '10:00') => keep(nowCard(content(edit), et(day, at), TZ)).bar;
    const SCHEDULE = PORTAL.link;
    const CALL = { label: 'Call event line', href: 'tel:+12025550199' };
    assert.equal(bar('2027-01-24'), null, 'before the release date');
    assert.deepEqual(bar('2027-01-25'), { schedule: SCHEDULE, call: null });
    assert.deepEqual(bar('2027-01-31'), { schedule: SCHEDULE, call: CALL });
    assert.deepEqual(bar('2027-02-01'), { schedule: SCHEDULE, call: CALL });
    assert.deepEqual(bar('2027-02-02'), { schedule: SCHEDULE, call: null }, 'after the event');
    assert.deepEqual(bar('2027-02-01', (c) => (c.settings.dayOfPhone = null)), { schedule: SCHEDULE, call: null });
    assert.equal(bar('2027-02-01', (c) => (schedules(c).linkUrl = null)), null, 'no portal link, no bar');
    assert.equal(bar('2027-02-01', (c) => (c.info = c.info.filter((r) => r.section !== 'Schedules'))), null);
    assert.equal(bar('2027-02-15'), null, 'closed');
});

test('header contact: call link on the two event days when there is a phone, else email', () => {
    const contact = (day, edit) => headerContact(nowCard(content(edit), et(day, '10:00'), TZ), 'advocacy@example.org');
    const MAILTO = { label: 'Contact', href: 'mailto:advocacy@example.org' };
    assert.deepEqual(contact('2027-01-02'), MAILTO);
    assert.deepEqual(contact('2027-01-31'), { label: 'Call event line', href: 'tel:+12025550199' });
    assert.deepEqual(contact('2027-02-01'), { label: 'Call event line', href: 'tel:+12025550199' });
    assert.deepEqual(contact('2027-02-01', (c) => (c.settings.dayOfPhone = null)), MAILTO);
    assert.deepEqual(contact('2027-02-02'), MAILTO);
    assert.deepEqual(headerContact(null, 'advocacy@example.org'), MAILTO, 'locked page');
    assert.match(headerContact(null, contactEmail(null)).href, /^mailto:.+@/);
});

test('portal: no URL shows only the note; no row, nothing; drives the schedule copy', () => {
    const at = et('2027-01-02', '10:00');
    const noUrl = content((c) => (schedules(c).linkUrl = null));
    assert.deepEqual(nowCard(noUrl, at, TZ).portal, {
        title: 'Your meeting schedule', link: null, explain: null, opensText: null, noteMarkdown: PORTAL.noteMarkdown
    });
    const unsafe = content((c) => (schedules(c).linkUrl = 'javascript:alert(1)'));
    assert.equal(nowCard(unsafe, at, TZ).portal.link, null);
    const noRow = content((c) => (c.info = c.info.filter((r) => r.section !== 'Schedules')));
    const noBody = content((c) => Object.assign(schedules(c), { linkUrl: null, body: null }));
    for (const c of [noUrl, unsafe, noRow]) {
        assert.deepEqual(nowCard(c, at, TZ).scheduleLine, { text: 'Arrives by email around January 25.', link: null });
    }
    const SENT = { text: COPY.scheduleByEmail, link: null };
    assert.deepEqual(nowCard(noUrl, et('2027-01-25', '10:00'), TZ).scheduleLine, SENT, 'released');
    assert.deepEqual(nowCard(noUrl, et('2027-02-02', '10:00'), TZ).scheduleLine, SENT, 'after the event');
    assert.equal(nowCard(content(), at, TZ).scheduleLine, null, 'the portal says when');
    assert.equal(nowCard(noRow, at, TZ).portal, null);
    assert.equal(nowCard(noBody, at, TZ).portal, null);
});

test('portal: the Schedules row is never an info section or jump-nav entry', () => {
    for (const phase of ['before', 'training', 'event', 'after', 'undated']) {
        const sections = infoView(SHAPED.content.info, phase);
        assert.ok(sections.every((s) => s.id !== 'schedules' && s.rows.every((r) => r.title !== 'Your meeting schedule')), phase);
        assert.ok(jumpNav(phase).every((x) => x.id !== 'schedules'), phase);
    }
});

test('Now card on the Day of Action: headline, what is on now and next, staff note, phone', () => {
    const card = keep(nowCard(content(), et('2027-02-01', '10:00'), TZ));
    assert.equal(card.line, 'Today is the day.');
    // The staff message is a small note under the rows now, not the headline.
    assert.equal(card.bannerMarkdown, '**Today is the day.** Check in at the registration table first.');
    assert.equal(card.bannerSmall, true);
    assert.equal(card.item, null, 'the rows replace the Next card');
    assert.deepEqual(card.todayRows, [
        { status: 'now', heading: 'Happening now', title: 'Congressional meetings', when: '9:00 AM – 5:00 PM ET', location: 'Capitol Hill', link: null },
        { status: 'next', heading: 'Next', title: 'Reception', when: '5:00 PM ET', location: 'Example Hotel, Rooftop', link: null }
    ]);
    assert.deepEqual(card.phone, { label: 'Call the event line', href: 'tel:+12025550199', number: '+1 202-555-0199' });
    assert.equal('tips' in card, false, 'no band tips');
    assert.deepEqual(card.portal, PORTAL);
    assert.equal(card.beforeYouGo, null);
    assert.equal(card.emptyText, null);

    const early = nowCard(content(), et('2027-02-01', '07:00'), TZ);
    assert.deepEqual(early.todayRows.map((r) => `${r.heading}: ${r.title}`), ['Next: Check-in and breakfast']);
    assert.deepEqual(early.todayRows[0].link, { label: 'Check-in and breakfast', href: 'https://maps.example.org/hotel' }, 'the title is the link');
    const late = nowCard(content(), et('2027-02-01', '23:30'), TZ);
    assert.deepEqual(late.todayRows.map((r) => `${r.heading}: ${r.title}`), ['Happening now: Reception']);
    assert.equal(card.todayEmptyText, null);
    const none = nowCard(content((c) => (c.agenda = c.agenda.filter((a) => a.date !== '2027-02-01'))), et('2027-02-01', '10:00'), TZ);
    assert.deepEqual(none.todayRows, []);
    assert.equal(none.todayEmptyText, COPY.agendaDone, 'nothing on now or next today');
});

test('Day of Action note: only the staff message, as staff wrote it; none when unset', () => {
    const note = (msg) => nowCard(content((c) => (c.settings.dayOfMessage = msg)), et('2027-02-01', '10:00'), TZ);
    for (const msg of [null, '']) {
        const card = note(msg);
        assert.equal(card.line, 'Today is the day.', 'the headline is fixed copy');
        assert.equal(card.bannerMarkdown, null, 'no fallback sentence under the headline');
    }
    // Staff wording that starts like the headline is left as written.
    assert.equal(note('Today is the day. Doors open at 8.').bannerMarkdown, 'Today is the day. Doors open at 8.');
    assert.equal(note('Doors open at 8.').bannerMarkdown, 'Doors open at 8.');
});

test('Now card: an untimed deadline today does not hide the next session', () => {
    const agenda = (day) => [
        { date: day, start: null, end: null, title: 'Submit meeting reports', location: null, link: null, details: null },
        { date: day, start: '08:00', end: '09:00', title: 'Breakfast', location: null, link: null, details: null },
        { date: day, start: '10:00', end: '16:00', title: 'Meetings', location: null, link: null, details: null }
    ];
    // Training Day: one Next card.
    const t = content((x) => (x.agenda = agenda('2027-01-31')));
    const at = (time) => {
        const card = nowCard(t, et('2027-01-31', time), TZ);
        return `${card.itemHeading}: ${card.item.title}`;
    };
    assert.equal(at('07:30'), 'Next: Breakfast');
    assert.equal(at('08:30'), 'Happening now: Breakfast');
    assert.equal(at('09:30'), 'Next: Meetings');
    assert.equal(at('16:30'), 'Next: Submit meeting reports', 'only the deadline is left');
    // Day of Action: the rows.
    const d = content((x) => (x.agenda = agenda('2027-02-01')));
    const rows = (time) => nowCard(d, et('2027-02-01', time), TZ).todayRows.map((r) => `${r.heading}: ${r.title}`);
    assert.deepEqual(rows('07:30'), ['Next: Breakfast']);
    assert.deepEqual(rows('08:30'), ['Happening now: Breakfast', 'Next: Meetings']);
    assert.deepEqual(rows('16:30'), [], 'nothing timed is left');
});

test('before you go: future untimed agenda rows, earliest first, at most four, before the event only', () => {
    const row = (date, title, link = null) => ({ date, start: null, end: null, title, location: null, link, details: null });
    const c = content((x) => {
        x.agenda.push(
            row('2026-12-20', 'Book your hotel', 'https://hotel.example.org/block'),
            row('2026-12-10', 'Register a guest', 'javascript:alert(1)'),
            row('2027-01-20', 'Send your photo'),
            row('2027-01-28', 'Read the leave-behind'),
            row('2026-12-01', 'Already past')
        );
        // The build sorts the agenda by date and time.
        x.agenda.sort((a, b) => a.date.localeCompare(b.date) || String(a.start ?? '').localeCompare(String(b.start ?? '')));
    });
    const card = keep(nowCard(c, et('2026-12-02', '10:00'), TZ));
    assert.equal(card.item.title, 'Register a guest', 'the Next card');
    assert.deepEqual(card.beforeYouGo, {
        heading: 'Before you go',
        items: [
            // Register a guest is the Next card and Book your hotel is a date-track stop: neither repeats here.
            { date: '2027-01-15', dateLabel: 'Jan. 15', title: 'Virtual training', link: { label: 'Virtual training', href: 'https://video.example.org/live' } },
            { date: '2027-01-20', dateLabel: 'Jan. 20', title: 'Send your photo', link: null },
            { date: '2027-01-25', dateLabel: 'Jan. 25', title: 'Meeting schedules released', link: null },
            { date: '2027-01-28', dateLabel: 'Jan. 28', title: 'Read the leave-behind', link: null }
        ]
    });
    // The next deadline is the Next card when nothing timed comes first, so it is not listed twice.
    assert.equal(nowCard(c, et('2027-01-28', '10:00'), TZ).beforeYouGo, null);
    assert.equal(nowCard(c, et('2027-01-29', '10:00'), TZ).beforeYouGo, null, 'none left');
    // A deadline today still counts when a session is the Next card; timed rows never do.
    const t = content((x) => x.agenda.push(row('2027-01-31', 'Sign the code of conduct')));
    const training = nowCard(t, et('2027-01-31', '10:00'), TZ);
    assert.equal(training.item.title, 'In-person training');
    assert.deepEqual(training.beforeYouGo.items.map((i) => i.title), ['Sign the code of conduct']);
    for (const day of ['2027-02-01', '2027-02-02']) assert.equal(nowCard(c, et(day, '10:00'), TZ).beforeYouGo, null, day);
    assert.equal(nowCard(content((x) => (x.agenda = [])), et('2026-12-02', '10:00'), TZ).beforeYouGo, null);
});

test('before you go: never repeats a stop on the date track', () => {
    const row = (date, title) => ({ date, start: null, end: null, title, location: null, link: null, details: null });
    const at = (c, day) => nowCard(c, et(day, '10:00'), TZ);
    // Fixture: Jan. 25 "Meeting schedules released" is a track stop, so it is not listed again.
    const now = et('2027-01-20', '10:00');
    assert.ok(dateTrack(content(), now, TZ).stops.some((s) => s.date === '2027-01-25' && s.title === 'Meeting schedules released'));
    assert.equal(at(content(), '2027-01-20').beforeYouGo, null);
    // A second deadline on a stop's date is not on the track (the stop shows the first title), so it stays.
    const two = content((x) => {
        x.agenda.push(row('2027-01-25', 'Send your photo'));
        x.agenda.sort((a, b) => a.date.localeCompare(b.date) || String(a.start ?? '').localeCompare(String(b.start ?? '')));
    });
    assert.deepEqual(at(two, '2027-01-20').beforeYouGo.items.map((i) => `${i.dateLabel} ${i.title}`), ['Jan. 25 Send your photo']);
    // Beyond the track's four stops a deadline is listed.
    const many = content((x) => {
        x.agenda.push(row('2027-01-22', 'Book your hotel'), row('2027-01-23', 'Read the leave-behind'));
        x.agenda.sort((a, b) => a.date.localeCompare(b.date) || String(a.start ?? '').localeCompare(String(b.start ?? '')));
    });
    const stops = dateTrack(many, now, TZ).stops.map((s) => s.title);
    const listed = at(many, '2027-01-20').beforeYouGo.items.map((i) => i.title);
    assert.ok(listed.length > 0);
    assert.ok(listed.every((t) => !stops.includes(t)), `${listed} vs ${stops}`);
});

test('Now card on Training Day: phone, and no band tips', () => {
    const card = keep(nowCard(content(), et('2027-01-31', '10:00'), TZ));
    assert.equal(card.phone.label, 'Call the event line');
    assert.equal('tips' in card, false);
    const noPhone = nowCard(content((c) => (c.settings.dayOfPhone = null)), et('2027-01-31', '10:00'), TZ);
    assert.equal(noPhone.phone, null);
});

test('Now card with nothing to say shows the empty text', () => {
    const c = content((x) => {
        x.dates.dayOfAction = null;
        x.agenda = [];
    });
    assert.equal(keep(nowCard(c, et('2027-01-02', '10:00'), TZ)).emptyText, 'Nothing scheduled right now.');
});

test('Now card after the event and when closed', () => {
    const after = keep(nowCard(content(), et('2027-02-02', '00:30'), TZ));
    // The banner asks for meeting reports, so their link is a main button too.
    assert.deepEqual(after.primaryAction, { label: 'Meeting report form', href: 'https://forms.example.org/report' });
    assert.deepEqual(after.portal, PORTAL);
    assert.equal(after.phone, null);
    const noLink = content((c) => c.info.forEach((r) => r.section === 'After the event' && (r.linkUrl = null)));
    assert.equal(nowCard(noLink, et('2027-02-02', '00:30'), TZ).primaryAction, null);
    assert.equal(nowCard(content(), et('2027-01-02', '00:30'), TZ).primaryAction, null, 'only after the event');
    assert.equal(after.bannerMarkdown, 'Thank you! Please file your meeting reports.');
    assert.equal(after.item, null);
    assert.equal(after.line, null);
    const closed = keep(nowCard(content(), et('2027-02-15', '00:30'), TZ));
    assert.equal(closed.phase, 'closed');
    assert.equal(closed.bannerMarkdown, null);
    assert.equal(closed.portal, null);
});

test('settings fallbacks (and no Schedules row)', () => {
    const blank = content((c) => {
        Object.keys(c.settings).forEach((k) => (c.settings[k] = null));
        c.info = c.info.filter((r) => r.section !== 'Schedules');
    });
    const day = keep(nowCard(blank, et('2027-02-01', '10:00'), TZ));
    assert.equal(day.line, COPY.dayOfHeadline);
    assert.equal(day.bannerMarkdown, null, 'no staff note, no fallback: the headline and rows say it');
    assert.equal(day.portal, null);
    assert.equal(day.bar, null);
    assert.equal(day.phone, null);
    const after = keep(nowCard(blank, et('2027-03-30', '10:00'), TZ));
    assert.equal(after.phase, 'after', 'no close date keeps it open');
    assert.equal(after.bannerMarkdown, 'Thank you for speaking up for space science.');
    const before = keep(nowCard(blank, et('2027-01-02', '10:00'), TZ));
    assert.deepEqual(before.scheduleLine, { text: 'Arrives by email.', link: null });
    assert.equal(contactEmail(EVENT), EVENT.contactEmail);
    assert.equal(contactEmail({ ...EVENT, contactEmail: '' }), CONTACT.email);
    assert.equal(contactEmail(null), CONTACT.email);
    assert.equal('contactEmail' in content().settings, false, 'the contact is event.json\'s, not a setting');
});

test('staff links with unsafe schemes are dropped', () => {
    const c = content((x) => {
        schedules(x).linkUrl = 'javascript:alert(1)';
        x.agenda[0].link = 'data:text/html,hi';
        x.info[0].linkUrl = 'vbscript:x';
    });
    const card = nowCard(c, et('2027-01-25', '10:00'), TZ);
    assert.equal(card.portal.link, null);
    assert.equal(card.bar, null);
    assert.equal(c.agenda[0].title, 'Virtual training');
    assert.equal(nowCard(c, et('2027-01-02', '10:00'), TZ).item.link, null);
    assert.equal(agendaView(c.agenda, et('2027-01-02', '10:00'), TZ).upcoming[0].items[0].link, null);
    assert.equal(infoView(c.info, 'before')[0].rows[0].link, null);
});

// ---- updates ----

test('updates: order as given, first three shown, new marks, empty state', () => {
    const view = keep(updatesView(SHAPED.content.updates, new Set()));
    assert.deepEqual(
        view.shown.map((u) => [u.title, u.dateLabel, u.pinned]),
        [
            ['Welcome to the 2027 Day of Action', 'December 1', true],
            ['Formatting check', 'January 15', false],
            ['Hotel block closes Friday', 'December 15', false]
        ]
    );
    assert.ok(view.shown.every((u) => u.isNew && typeof u.bodyMarkdown === 'string'));
    assert.deepEqual(view.earlier, []);
    assert.equal(view.earlierLabel, null);
    assert.equal(view.emptyText, null);

    const many = ['2027-01-05', '2027-01-04', '2027-01-03', '2027-01-02', '2027-01-01'].map((date, i) => ({
        id: `id${i}`, date, title: `U${i}`, body: 'b', pin: false
    }));
    // Unseen first, each group in the order given.
    const split = keep(updatesView(many, ['id0', 'id3']));
    assert.deepEqual(split.shown.map((u) => [u.id, u.isNew]), [['id1', true], ['id2', true], ['id4', true]]);
    assert.deepEqual(split.earlier.map((u) => [u.id, u.isNew]), [['id0', false], ['id3', false]]);
    assert.equal(split.earlierLabel, 'Earlier updates (2)');
    // An unseen update goes above the pinned one; seen ones keep the pinned one on top.
    const ids = SHAPED.content.updates.map((u) => u.id); // pinned Welcome, Formatting check, Hotel block
    const one = updatesView(SHAPED.content.updates, [ids[0], ids[2]]);
    assert.deepEqual(one.shown.map((u) => [u.title, u.pinned, u.isNew]), [
        ['Formatting check', false, true],
        ['Welcome to the 2027 Day of Action', true, false],
        ['Hotel block closes Friday', false, false]
    ]);
    assert.deepEqual(updatesView(SHAPED.content.updates, ids).shown.map((u) => u.title)[0], 'Welcome to the 2027 Day of Action');

    assert.deepEqual(keep(updatesView([])), { emptyText: COPY.updatesEmpty, shown: [], earlier: [], earlierLabel: null });
    assert.equal(COPY.updatesEmpty, 'No updates yet.');
});

// ---- agenda ----

const statuses = (view) => view.upcoming.flatMap((g) => g.items.map((i) => `${i.title}:${i.status}`));

test('agenda before the event: chronological, labels, nothing marked', () => {
    const view = keep(agendaView(SHAPED.content.agenda, et('2027-01-02', '23:30'), TZ));
    assert.equal(view.emptyText, null);
    assert.deepEqual(view.past, []);
    assert.deepEqual(
        view.upcoming.map((g) => g.label),
        ['Friday, January 15', 'Monday, January 25', 'Sunday, January 31', 'Monday, February 1']
    );
    const day = view.upcoming[3].items;
    assert.deepEqual(day.map((i) => [i.title, i.timeLabel]), [
        ['Check-in and breakfast', '8:30 AM – 9:00 AM ET'],
        ['Congressional meetings', '9:00 AM – 5:00 PM ET'],
        ['Reception', '5:00 PM ET']
    ]);
    assert.equal(view.upcoming[0].items[0].timeLabel, null);
    assert.deepEqual(view.upcoming[0].items[0].link, { label: 'Virtual training', href: 'https://video.example.org/live' }, 'the title is the link');
    assert.equal(view.upcoming[0].items[0].detailsMarkdown, 'Required for first-time participants.');
    assert.ok(statuses(view).every((s) => s.endsWith(':null')));
});

test('agenda on Training Day: today first, earlier days folded, current item marked', () => {
    const view = keep(agendaView(SHAPED.content.agenda, et('2027-01-31', '13:00'), TZ));
    assert.equal(view.upcoming[0].label, 'Today, Sunday, January 31');
    assert.equal(view.upcoming[0].isToday, true);
    assert.deepEqual(statuses(view).slice(0, 1), ['In-person training:now']);
    assert.deepEqual(view.past.map((g) => g.date), ['2027-01-15', '2027-01-25']);
    assert.ok(view.past.every((g) => g.items.every((i) => i.status === 'past')));
    assert.equal(view.upcoming[0].items[0].badge, 'Happening now');
    assert.ok(view.past.every((g) => g.items.every((i) => i.badge === null)), '"Ended" only on today\'s list');
    const later = agendaView(SHAPED.content.agenda, et('2027-02-01', '09:00'), TZ).upcoming[0].items;
    assert.deepEqual(later.map((i) => i.badge), ['Ended', 'Happening now', 'Next']);
    assert.equal(view.pastLabel, 'Earlier (2)');
});

test('agenda on the Day of Action: current and next marked through the day', () => {
    const at = (t) => statuses(agendaView(SHAPED.content.agenda, et('2027-02-01', t), TZ));
    assert.deepEqual(at('00:30'), ['Check-in and breakfast:next', 'Congressional meetings:null', 'Reception:null']);
    assert.deepEqual(at('08:45'), ['Check-in and breakfast:now', 'Congressional meetings:next', 'Reception:null']);
    assert.deepEqual(at('09:00'), ['Check-in and breakfast:past', 'Congressional meetings:now', 'Reception:next']);
    assert.deepEqual(at('16:59'), ['Check-in and breakfast:past', 'Congressional meetings:now', 'Reception:next']);
    // No end time: runs until midnight.
    assert.deepEqual(at('23:30'), ['Check-in and breakfast:past', 'Congressional meetings:past', 'Reception:now']);
    assert.equal(agendaView(SHAPED.content.agenda, et('2027-02-01', '23:30'), TZ).upcoming[0].isToday, true);
});

test('agenda after the event: everything folded; empty agenda', () => {
    const view = keep(agendaView(SHAPED.content.agenda, et('2027-02-02', '00:30'), TZ));
    assert.deepEqual(view.upcoming, []);
    assert.equal(view.emptyText, 'Nothing else scheduled.');
    assert.equal(view.pastLabel, 'Earlier (6)');
    assert.equal(keep(agendaView([], et('2027-01-02', '10:00'), TZ)).emptyText, 'No agenda yet.');
    assert.equal(agendaView(undefined, et('2027-01-02', '10:00'), TZ).emptyText, COPY.agendaEmpty);
});

// ---- delegation ----

const M = (chamber, state, district, first, last, party, note = '') => ({ chamber, state, district, first, last, party, bioguide: '', note });
const SENATE = [
    M('senate', 'AK', '', 'Lisa', 'Murkowski', 'R'),
    M('senate', 'AK', '', 'Dan', 'Sullivan', 'R'),
    M('senate', 'CA', '', 'Alex', 'Padilla', 'D'),
    M('senate', 'CA', '', 'Adam', 'Schiff', 'D'),
    M('senate', 'NY', '', 'Chuck', 'Schumer', 'D'),
    M('senate', 'NY', '', 'Kirsten', 'Gillibrand', 'D'),
    M('senate', 'WY', '', 'John', 'Barrasso', 'R'),
    M('senate', 'WY', '', '', '', '', 'Race not yet called')
];
const HOUSE = [
    M('house', 'AK', '00', 'Nicholas', 'Begich', 'R'),
    M('house', 'CA', '04', 'Mike', 'Thompson', 'D'),
    M('house', 'CA', '12', 'Lateefah', 'Simon', 'D'),
    M('house', 'DC', '00', 'Eleanor', 'Holmes Norton', 'D'),
    M('house', 'NY', '18', 'Pat', 'Ryan', 'D'),
    M('house', 'WY', '00', '', '', '', 'Vacant')
];
const SENTIMENT = [
    { chamber: 'senate', state: 'CA', member_id: 'sen-ca-padilla', public_filename: 'sen-ca-padilla.html', updated_at: '2026-04-19T05:08:00Z' },
    { chamber: 'house', state: 'CA', member_id: 'rep-ca-12-simon', public_filename: 'rep-ca-12-simon.html', updated_at: '2026-04-19T05:08:00Z' },
    // Two Schiff reports: ambiguous, so neither is linked.
    { chamber: 'senate', state: 'CA', member_id: 'sen-ca-schiff', public_filename: 'a.html', updated_at: '2026-04-19T05:08:00Z' },
    { chamber: 'senate', state: 'CA', member_id: 'sen-ca-schiff', public_filename: 'b.html', updated_at: '2026-04-19T05:08:00Z' },
    // Same name, wrong chamber: not a match.
    { chamber: 'house', state: 'AK', member_id: 'rep-ak-00-murkowski', public_filename: 'x.html', updated_at: '2026-04-19T05:08:00Z' }
];
const big = (k, v) => ({ [k]: v, fy_2024_obligations: '9000000.00', fy_2025_obligations: '9000000.00' });
const DISTRICTS = [
    { ...big('district', 'CA-12'), state: 'CA' },
    { state: 'CA', district: 'CA-04', fy_2024_obligations: '100.00', fy_2025_obligations: '-5.00' },
    { ...big('district', 'NY-19'), state: 'NY' }
];
const STATES = ['CA', 'NY', 'AK', 'WY', 'DC'].map((s) => big('state', s));
const SOURCES = { members: [...SENATE, ...HOUSE], sentiment: SENTIMENT, districtRows: DISTRICTS, stateRows: STATES, contactEmail: 'advocacy@example.org' };
const P = (state, district, firstName = 'Pat') => ({ firstName, state, district });
const deleg = (people, sources = {}) => {
    return keep(delegationView(people, { ...SOURCES, ...sources }));
};
const only = (view) => (assert.equal(view.groups.length, 1), view.groups[0]);
const notes = (g) => g.notes.map((n) => n.text);

test('browse-all block is the four fixed links', () => {
    assert.equal(BROWSE_ALL.heading, 'All states and members');
    assert.deepEqual(BROWSE_ALL.links.map((l) => l.href), ['../nasa-science/', '../sentiment.html', '../cancellations/', '../science-mission-impact/']);
});

test('delegation with full data', () => {
    const g = only(deleg([P('CA', 'CA-12')]));
    assert.equal(g.place, 'California, district 12');
    assert.equal(g.heading, null);
    assert.deepEqual(g.rows, [
        { label: 'Senator Alex Padilla', party: 'Democrat', note: null,
          sentiment: { label: 'Background on Senator Padilla (April 2026)', href: '../sentiment/sen-ca-padilla.html' } },
        { label: 'Senator Adam Schiff', party: 'Democrat', note: null, sentiment: null },
        { label: 'Representative Lateefah Simon', party: 'Democrat', note: null,
          sentiment: { label: 'Background on Representative Simon (April 2026)', href: '../sentiment/rep-ca-12-simon.html' } }
    ]);
    assert.deepEqual(g.reports.map((r) => r.label), ['NASA Science in California, district 12 (PDF)', 'NASA Science in California (PDF)']);
    assert.equal(g.reports[0].href, 'https://planetary.s3.amazonaws.com/assets/impact-reports/CA/12/CA-12-NASA-Science.pdf');
    assert.equal(g.reports[1].href, 'https://planetary.s3.amazonaws.com/assets/impact-reports/CA/CA-NASA-Science.pdf');
    assert.deepEqual(g.notes, []);
});

test('delegation with district blank: senators, state report, matching note', () => {
    const g = only(deleg([P('CA', null)]));
    assert.equal(g.place, 'California');
    assert.deepEqual(g.rows.map((r) => r.label), ['Senator Alex Padilla', 'Senator Adam Schiff']);
    assert.deepEqual(g.reports.map((r) => r.label), ['NASA Science in California (PDF)']);
    assert.deepEqual(notes(g), ["We're still matching your district."]);
});

test('delegation with state blank: no personal rows, contact line', () => {
    const g = only(deleg([P(null, null)]));
    assert.deepEqual(g.rows, []);
    assert.deepEqual(g.reports, []);
    assert.equal(g.place, null);
    assert.deepEqual(g.notes, [{ text: "We don't have your state on file. Email", link: { label: 'advocacy@example.org', href: 'mailto:advocacy@example.org' } }]);
    only(deleg([]));
    only(deleg(null, { members: null, sentiment: null, districtRows: null, stateRows: null }));
});

test('single-seat state and delegate match the one House row whatever the number', () => {
    const ak = only(deleg([P('AK', 'AK-01')]));
    assert.deepEqual(ak.rows.map((r) => r.label), ['Senator Lisa Murkowski', 'Senator Dan Sullivan', 'Representative Nicholas Begich']);
    assert.equal(ak.rows[0].sentiment, null, 'a House report with the same name does not match');
    assert.equal(only(deleg([P('AK', 'AK-00')])).place, 'Alaska, at-large');
    assert.deepEqual(only(deleg([P('AK', 'AK-00')])).reports.map((r) => r.label), ['NASA Science in Alaska (PDF)']);

    const dc = only(deleg([P('DC', 'DC-00')]));
    assert.equal(dc.place, 'District of Columbia');
    assert.deepEqual(dc.rows.map((r) => [r.label, r.party]), [['Delegate Eleanor Holmes Norton', 'Democrat']]);
    assert.deepEqual(notes(dc), [], 'no senator rows and no note about it');
});

test('DC and territories: right House title while the list is unpublished, no senator seats', () => {
    const unpublished = (st) => only(deleg([P(st, `${st}-00`)], { members: SENATE }));
    assert.deepEqual(notes(unpublished('DC')), ['Delegate not yet listed.']);
    assert.deepEqual(notes(unpublished('PR')), ['Resident Commissioner not yet listed.']);
    assert.deepEqual(unpublished('VI').rows, []);
    assert.deepEqual(notes(unpublished('WY')), ['Representative not yet listed.']);
});

test('seat not listed, vacant seat with a note, undecided race', () => {
    // NY has one House row listed (NY-18); it must not be handed to NY-19.
    const ny = only(deleg([P('NY', 'NY-19')]));
    assert.deepEqual(ny.rows[2], { label: 'House seat', party: null, note: 'Vacant or not yet listed.', sentiment: null });
    const md = only(deleg([P('MD', 'MD-07')]));
    assert.deepEqual(md.rows.map((r) => [r.label, r.note]), [
        ['Senate seat', 'Vacant or not yet listed.'],
        ['Senate seat', 'Vacant or not yet listed.'],
        ['House seat', 'Vacant or not yet listed.']
    ]);
    const wy = only(deleg([P('WY', 'WY-00')]));
    assert.deepEqual(wy.rows.map((r) => [r.label, r.note]), [
        ['Senator John Barrasso', null],
        ['Senate seat', 'Race not yet called'],
        ['House seat', 'Vacant']
    ]);
});

test('the unverified QA marker reads as participant wording; other notes pass through', () => {
    const members = [
        M('senate', 'CA', '', 'Alex', 'Padilla', 'D', ' Unverified '),
        M('senate', 'CA', '', 'Adam', 'Schiff', 'D', 'Race not yet called'),
        M('house', 'CA', '12', 'Lateefah', 'Simon', 'D', 'unverified pending Clerk file')
    ];
    const g = only(deleg([P('CA', 'CA-12')], { members }));
    assert.deepEqual(g.rows.map((r) => r.note), [
        'Listing not yet confirmed.',
        'Race not yet called',
        'unverified pending Clerk file'
    ]);
    assert.equal(only(deleg([P('AK', null)], REAL)).rows.find((r) => r.label === 'Senator Mary Peltola').note, COPY.unverifiedSeat);
});

test('House list not yet published', () => {
    const g = only(deleg([P('CA', 'CA-12')], { members: SENATE }));
    assert.deepEqual(g.rows.map((r) => r.label), ['Senator Alex Padilla', 'Senator Adam Schiff']);
    assert.deepEqual(notes(g), ['Representative not yet listed.']);
    assert.equal(g.reports.length, 2, 'district report does not need the House list');
    assert.deepEqual(notes(only(deleg([P('CA', null)], { members: SENATE }))), [COPY.matchingDistrict]);
});

test('each load failure shows a retry for that part only', () => {
    const noMembers = only(deleg([P('CA', 'CA-12')], { members: null }));
    assert.deepEqual(noMembers.rows, []);
    assert.deepEqual(noMembers.notes, [{ text: "Couldn't load your members of Congress.", link: null, retry: 'members' }]);
    assert.equal(noMembers.reports.length, 2);

    const noSentiment = only(deleg([P('CA', 'CA-12')], { sentiment: null }));
    assert.equal(noSentiment.rows.length, 3);
    assert.ok(noSentiment.rows.every((r) => r.sentiment === null));
    assert.deepEqual(noSentiment.notes, [{ text: "Couldn't load the background reports.", link: null, retry: 'sentiment' }]);

    const noScience = only(deleg([P('CA', 'CA-12')], { districtRows: null, stateRows: null }));
    assert.deepEqual(noScience.reports, []);
    assert.deepEqual(noScience.notes, [{ text: "Couldn't load the NASA Science reports.", link: null, retry: 'science' }]);
    const noDistricts = only(deleg([P('CA', 'CA-12')], { districtRows: null }));
    assert.deepEqual(noDistricts.reports.map((r) => r.label), ['NASA Science in California (PDF)']);
    assert.equal(noDistricts.notes[0].retry, 'science');
    assert.deepEqual(only(deleg([P('CA', null)], { districtRows: null })).notes.map((n) => n.retry), [undefined]);

    const all = only(deleg([P('CA', 'CA-12')], { members: null, sentiment: null, districtRows: null, stateRows: null }));
    assert.deepEqual(all.notes.map((n) => n.retry), ['members', 'science']);
});

test('below-threshold district says why it has no report; the state report is listed', () => {
    const g = only(deleg([P('CA', 'CA-04')]));
    assert.deepEqual(g.reports.map((r) => r.label), ['NASA Science in California (PDF)']);
    assert.deepEqual(notes(g), ['No NASA Science report for California, district 4: under $300,000 over three years.']);
});

test('several ticket holders: one group per distinct place, named', () => {
    const view = deleg([P('NY', 'NY-19', 'Carl'), P('NY', null, 'Ann'), P('NY', 'NY-19', 'Cy')]);
    assert.deepEqual(view.groups.map((g) => [g.heading, g.place]), [['Carl and Cy', 'New York, district 19'], ['Ann', 'New York']]);
    assert.equal(only(deleg([P('NY', 'NY-19', 'Carl'), P('NY', 'NY-19', 'Ann')])).heading, null);
});

test('household in one state: senators and state report shown once', () => {
    const [first, second] = deleg([P('CA', 'CA-12', 'Ann'), P('CA', 'CA-04', 'Carl')]).groups;
    assert.deepEqual(first.rows.map((r) => r.label), ['Senator Alex Padilla', 'Senator Adam Schiff', 'Representative Lateefah Simon']);
    assert.deepEqual(first.reports.map((r) => r.label), ['NASA Science in California, district 12 (PDF)', 'NASA Science in California (PDF)']);
    assert.deepEqual(second.rows.map((r) => r.label), ['Representative Mike Thompson']);
    assert.deepEqual(second.reports, []);
    assert.deepEqual(notes(second), ['No NASA Science report for California, district 4: under $300,000 over three years.']);
    // Fixture household: Ann (no district) then Carl (NY-19).
    const [ann, carl] = deleg(peopleOf('sagan@example.org')).groups;
    assert.deepEqual([ann.heading, ann.rows.map((r) => r.label.split(' ')[0])], ['Ann', ['Senator', 'Senator']]);
    assert.deepEqual([carl.heading, carl.rows.map((r) => r.label), carl.reports.map((r) => r.label)], [
        'Carl', ['House seat'], ['NASA Science in New York, district 19 (PDF)']
    ]);
    assert.deepEqual(notes(carl), []);
    // Different states each get their own senators.
    assert.ok(deleg([P('CA', 'CA-12'), P('NY', 'NY-19')]).groups.every((g) => g.rows.some((r) => r.label.startsWith('Senator '))));
});

// ---- frozen samples of real data ----
// Copied from members.csv, the sentiment manifest and the science CSVs on 2026-12-01, in their real
// shapes. Frozen here because those files change on their own schedule and this suite gates the daily deploy.

const REAL = {
    members: parseCSV(`chamber,state,district,first,last,party,bioguide,note
senate,AK,,Lisa,Murkowski,R,M001153,
senate,AK,,Mary,Peltola,D,,unverified
senate,CA,,Alex,Padilla,D,P000145,
senate,CA,,Adam,Schiff,D,S001150,
senate,DE,,Lisa,Blunt Rochester,D,B001303,
senate,DE,,Chris,Coons,D,C001088,unverified
senate,MD,,Angela,Alsobrooks,D,A000382,
senate,MD,,Chris,Van Hollen,D,V000128,
senate,NM,,Martin,Heinrich,D,H001046,
senate,NM,,Ben Ray,Luján,D,L000570,unverified
senate,WY,,John,Barrasso,R,B001261,
senate,WY,,Harriet,Hageman,R,H001096,unverified
`),
    sentiment: [
        { chamber: 'house', display_name: 'Representative Debbie Wasserman Schultz (D-FL-25)', district: '25', member_id: 'rep-fl-25-wasserman-schultz', party: 'D', public_filename: 'rep-fl-25-wasserman-schultz.html', sort_name: 'Debbie Wasserman Schultz', source_html_path: 'artifacts/rep-fl-25-wasserman-schultz/report.html', state: 'FL', updated_at: '2026-04-19T05:08:24.614743Z' },
        { chamber: 'house', display_name: 'Representative Mario Diaz-Balart (R-FL-26)', district: '26', member_id: 'rep-fl-26-diaz-balart', party: 'R', public_filename: 'rep-fl-26-diaz-balart.html', sort_name: 'Mario Diaz-Balart', source_html_path: 'artifacts/rep-fl-26-diaz-balart/report.html', state: 'FL', updated_at: '2026-04-19T05:08:24.797945Z' },
        { chamber: 'house', display_name: 'Representative Nydia M. Velázquez (D-NY-07)', district: '07', member_id: 'rep-ny-07-velázquez', party: 'D', public_filename: 'rep-ny-07-velázquez.html', sort_name: 'Nydia M. Velázquez', source_html_path: 'artifacts/rep-ny-07-velázquez/report.html', state: 'NY', updated_at: '2026-04-19T05:09:29.161381Z' },
        { chamber: 'house', display_name: 'Representative Alexandria Ocasio-Cortez (D-NY-14)', district: '14', member_id: 'rep-ny-14-ocasio-cortez', party: 'D', public_filename: 'rep-ny-14-ocasio-cortez.html', sort_name: 'Alexandria Ocasio-Cortez', source_html_path: 'artifacts/rep-ny-14-ocasio-cortez/report.html', state: 'NY', updated_at: '2026-04-19T05:10:44.525295Z' },
        { chamber: 'senate', display_name: 'Senator Chris Van Hollen (D-MD)', district: null, member_id: 'sen-md-van-hollen', party: 'D', public_filename: 'sen-md-van-hollen.html', sort_name: 'Chris Van Hollen', source_html_path: 'artifacts/sen-md-van-hollen/report.html', state: 'MD', updated_at: '2026-04-19T05:14:35.790650Z' },
        { chamber: 'senate', display_name: 'Senator Ben Ray Luján (D-NM)', district: null, member_id: 'sen-nm-luján', party: 'D', public_filename: 'sen-nm-luján.html', sort_name: 'Ben Ray Luján', source_html_path: 'artifacts/sen-nm-luján/report.html', state: 'NM', updated_at: '2026-04-19T05:14:46.785459Z' }
    ],
    districtRows: parseCSV(`state,district,fy_2024_obligations,fy_2025_obligations,fy_2026_obligations
AS,AS-00,0.00,0.00,0.00
CA,CA-12,49431065.11,108182398.03,57527457.70
CA,CA-45,0.00,7800.00,0.00
WY,WY-00,1120086.00,961123.00,986907.29
`),
    stateRows: parseCSV(`state,fy_2024_obligations,fy_2025_obligations,fy_2026_obligations
CA,2596219100.33,2718643658.87,2162168178.36
WY,1120086.00,961123.00,986907.29
AS,0.00,0.00,0.00
`),
    contactEmail: 'advocacy@example.org'
};

test('frozen manifest: multi-word, accented and hyphenated names match; new members do not', () => {
    const link = (state) => Object.fromEntries(only(deleg([P(state, null)], REAL)).rows.map((r) => [r.label, r.sentiment?.href ?? null]));
    assert.deepEqual(link('MD')['Senator Chris Van Hollen'], '../sentiment/sen-md-van-hollen.html');
    assert.equal(link('NM')['Senator Ben Ray Luján'], `../sentiment/${encodeURIComponent('sen-nm-luján.html')}`);
    assert.equal(link('AK')['Senator Mary Peltola'], null, 'no report for a new senator');
    assert.equal(link('DE')['Senator Lisa Blunt Rochester'], null, 'not in the manifest');

    const house = [
        M('house', 'NY', '07', 'Nydia', 'Velazquez', 'D'), // unaccented in the roster, accented in the manifest
        M('house', 'NY', '14', 'Alexandria', 'Ocasio-Cortez', 'D'),
        M('house', 'FL', '25', 'Debbie', 'Wasserman Schultz', 'D'),
        M('house', 'FL', '26', 'Mario', 'Díaz-Balart', 'R')
    ];
    const rep = (district) => only(deleg([P(district.slice(0, 2), district)], { ...REAL, members: [...REAL.members, ...house] })).rows[2].sentiment;
    assert.equal(rep('NY-07').href, `../sentiment/${encodeURIComponent('rep-ny-07-velázquez.html')}`);
    assert.equal(rep('NY-14').href, '../sentiment/rep-ny-14-ocasio-cortez.html');
    assert.equal(rep('FL-25').href, '../sentiment/rep-fl-25-wasserman-schultz.html');
    assert.equal(rep('FL-26').label, 'Background on Representative Díaz-Balart (April 2026)');
    assert.equal(only(deleg([P('MD', null)], REAL)).rows[1].sentiment.label, 'Background on Senator Van Hollen (April 2026)');
});

test('slug rule', () => {
    assert.equal(slug("O'Rourke"), 'orourke');
    assert.equal(slug('Luján'), 'lujan');
    assert.equal(slug('Locations & check-in'), 'locations-check-in');
    assert.equal(slug('  Van  Hollen '), 'van-hollen');
});

test('frozen science rows: below-threshold district, at-large, territory', () => {
    const ca45 = only(deleg([P('CA', 'CA-45')], REAL));
    assert.deepEqual(ca45.reports.map((r) => r.label), ['NASA Science in California (PDF)']);
    assert.ok(notes(ca45).includes('No NASA Science report for California, district 45: under $300,000 over three years.'));
    const wy = only(deleg([P('WY', 'WY-00')], REAL));
    assert.deepEqual(wy.reports.map((r) => r.href), ['https://planetary.s3.amazonaws.com/assets/impact-reports/WY/WY-NASA-Science.pdf']);
    assert.ok(notes(wy).includes('Representative not yet listed.'));
    const as = only(deleg([P('AS', 'AS-00')], REAL));
    assert.deepEqual(as.reports, [], 'no report for a place with no spending');
    assert.deepEqual(as.rows, [], 'territories have no senators');
    assert.deepEqual(notes(as), ['Delegate not yet listed.']);
});

// ---- info sections ----

const rowsOf = (sections, id) => sections.find((s) => s.id === id)?.rows.map((r) => r.title);

test('info: grouped by section in order, stable anchors, links', () => {
    const sections = keep(infoView(SHAPED.content.info, 'before'));
    assert.deepEqual(sections.map((s) => [s.id, s.label]), [
        ['the-ask', 'The Ask'],
        ['training', 'Training'],
        ['locations-check-in', 'Locations & check-in'],
        ['day-of-contacts', 'Day-of contacts'],
        ['after-the-event', 'After the event'],
        ['travel', 'Travel']
    ]);
    assert.deepEqual(sections[0].rows[0], {
        title: 'Our request',
        bodyMarkdown: 'Ask your members to **support NASA science** in the FY 2028 budget.',
        link: { label: 'Leave-behind (PDF)', href: 'https://files.example.org/leave-behind.pdf' },
        linkOnTitle: false
    });
    assert.deepEqual(rowsOf(sections, 'training'), ['Before you arrive', 'New to this?', 'Welcome back'], 'every row shows to everyone');
    // A row with no Body: title and link only.
    assert.deepEqual(sections.at(-1).rows[1], {
        title: 'Hotel booking',
        bodyMarkdown: null,
        link: { label: 'Book a room', href: 'https://hotel.example.org/block' },
        linkOnTitle: false
    });
    assert.deepEqual(infoView([], 'before'), []);
});

test('info: after-the-event first in the after phase; ids avoid fixed sections', () => {
    assert.equal(infoView(SHAPED.content.info, 'after')[0].id, 'after-the-event');
    const info = [
        { section: 'Updates', title: null, body: 'x', linkLabel: null, linkUrl: '#travel', order: null },
        { section: 'updates', title: 'Same card', body: 'y', linkLabel: null, linkUrl: null, order: null }
    ];
    const s = infoView(info, 'before');
    assert.deepEqual(s.map((x) => [x.id, x.rows.length]), [['updates-2', 2]]);
    // No link label: the title, else the section name.
    assert.deepEqual(s[0].rows[0].link, { label: 'Updates', href: '#travel' });
    assert.deepEqual(infoView([{ ...info[0], title: 'Map' }], 'before')[0].rows[0].link, { label: 'Map', href: '#travel' });
    // The page shows that title as the link, once; a label of its own is a separate link.
    assert.equal(s[0].rows[0].linkOnTitle, false, 'no title');
    assert.equal(infoView([{ ...info[0], title: 'Map' }], 'before')[0].rows[0].linkOnTitle, true);
    assert.equal(infoView([{ ...info[0], title: 'Map', linkLabel: 'Map' }], 'before')[0].rows[0].linkOnTitle, true);
    assert.equal(infoView([{ ...info[0], title: 'Map', linkLabel: 'Open map' }], 'before')[0].rows[0].linkOnTitle, false);
    assert.equal(s[0].rows[1].linkOnTitle, false, 'no link');
    assert.equal(s[0].rows[1].link, null);
});

test('jump nav: the page zones in page order, schedule first; Today on the two event days; new-update count', () => {
    const entry = (id, label, count = 0) => ({ id, label, count, countLabel: count ? `${count} new` : null });
    for (const phase of ['before', 'after', 'undated', null]) {
        assert.deepEqual(jumpNav(phase), [
            entry('schedule', 'My meetings'),
            entry('logistics', 'Agenda'),
            entry('members', 'Members of Congress'),
            entry('resources', 'Resources'),
            entry('updates', 'Updates')
        ], String(phase));
    }
    for (const phase of ['training', 'event']) {
        assert.equal(jumpNav(phase)[1].label, 'Today', phase);
        assert.equal(zoneTitle(phase), 'Today');
    }
    assert.equal(zoneTitle('before'), 'Agenda');
    assert.deepEqual(jumpNav('before', 2).at(-1), entry('updates', 'Updates', 2));
    assert.ok(jumpNav('before', 2).slice(0, -1).every((x) => x.count === 0));
});

test('zones: logistics sections by slug, everything else a resource', () => {
    const ids = (phase) => {
        const z = keep(zones(SHAPED.content.info, phase));
        return [z.logistics.map((s) => s.id), z.resources.map((s) => s.id)];
    };
    const logistics = ['training', 'locations-check-in', 'day-of-contacts', 'after-the-event'];
    for (const phase of ['before', 'training', 'undated']) assert.deepEqual(ids(phase), [logistics, ['the-ask', 'travel']], phase);
    assert.deepEqual(ids('after'), [['after-the-event', ...logistics.slice(0, 3)], ['the-ask', 'travel']], 'After the event leads');
    // On the Day of Action The Ask leads the resources even when staff sort it lower.
    const late = SHAPED.content.info.map((r) => (r.section === 'The Ask' ? { ...r } : r));
    late.push(late.splice(late.findIndex((r) => r.section === 'The Ask'), 1)[0]);
    assert.deepEqual(zones(late, 'event').resources.map((s) => s.id), ['the-ask', 'travel']);
    assert.deepEqual(zones(late, 'before').resources.map((s) => s.id), ['travel', 'the-ask']);
    // Matched by slug, so the label's case and punctuation do not matter; a suffixed duplicate id still maps.
    const odd = [
        { section: 'LOCATIONS & CHECK-IN', title: 'A', body: null, linkLabel: null, linkUrl: null },
        { section: 'Resources', title: 'B', body: null, linkLabel: null, linkUrl: null }
    ];
    const z = zones(odd, 'before');
    assert.deepEqual(z.logistics.map((s) => [s.id, s.label, s.zone]), [['locations-check-in', 'LOCATIONS & CHECK-IN', 'logistics']]);
    assert.deepEqual(z.resources.map((s) => [s.id, s.zone]), [['resources-2', 'resources']], 'a zone id is never reused');
    assert.deepEqual(zones([], 'before'), { logistics: [], resources: [] });
    assert.deepEqual(zones(undefined, 'event'), { logistics: [], resources: [] });
});

test('info section ids never take a page id, old or new', () => {
    const page = ['now', 'updates', 'agenda', 'delegation', 'logistics', 'schedule', 'members', 'resources', 'need-to-know', 'browse-all', 'schedule-panel'];
    const info = page.map((name) => ({ section: name.replace('-', ' '), title: name, body: null, linkLabel: null, linkUrl: null }));
    assert.deepEqual(infoView(info, 'before').map((s) => s.id), page.map((id) => `${id}-2`));
    assert.ok(jumpNav().every((x) => page.includes(x.id)), 'every zone id is reserved');
});

// ---- date track ----

const track = (day, edit, at = '12:00') => keep(dateTrack(content(edit), et(day, at), TZ));
const stops = (t) => t.stops.map((s) => `${s.dateLabel} ${s.title}: ${s.state}`);

test('date track: the four agenda dates, named, with today before the first', () => {
    const t = track('2026-12-02');
    assert.deepEqual(stops(t), [
        'Jan. 15 Virtual training: upcoming',
        'Jan. 25 Meeting schedules released: upcoming',
        'Jan. 31 In-person training: upcoming',
        'Feb. 1 Day of Action: upcoming'
    ]);
    assert.equal(t.todayAt, 0);
    assert.deepEqual(t.stops.map((s) => s.date), ['2027-01-15', '2027-01-25', '2027-01-31', '2027-02-01']);
});

test('date track: today between stops, on a stop, and after the last', () => {
    // Jan. 20 is 5 of the 10 days from Jan. 15 to Jan. 25: halfway between their stops.
    const mid = track('2027-01-20');
    assert.equal(mid.todayAt, 25);
    assert.deepEqual(mid.stops.map((s) => s.state), ['done', 'upcoming', 'upcoming', 'upcoming']);
    const training = track('2027-01-31', undefined, '23:30');
    assert.deepEqual(training.stops.map((s) => s.state), ['done', 'done', 'today', 'upcoming']);
    assert.equal(training.todayAt, 62.5);
    // On the Day of Action the band shows what is on now instead of the track, at both ends of the day.
    assert.equal(track('2027-02-01', undefined, '00:30'), null);
    assert.equal(track('2027-02-01', undefined, '23:30'), null);
    // Without a Day of Action date, an agenda date that is today is still a stop.
    const undatedDay = track('2027-02-01', (c) => (c.dates = { trainingDay: null, dayOfAction: null }), '00:30');
    assert.equal(undatedDay.stops[3].state, 'today');
    assert.equal(undatedDay.todayAt, 87.5);
    const after = track('2027-02-02');
    assert.ok(after.stops.every((s) => s.state === 'done'));
    assert.equal(after.todayAt, 100);
});

test('date track: falls back to Training Day and the Day of Action; nothing to show is null', () => {
    const noAgenda = track('2027-01-02', (c) => (c.agenda = []));
    assert.deepEqual(stops(noAgenda), ['Jan. 31 In-person training: upcoming', 'Feb. 1 Day of Action: upcoming']);
    const one = track('2027-02-02', (c) => {
        c.agenda = [];
        c.dates.trainingDay = null;
    });
    assert.deepEqual([stops(one), one.todayAt], [['Feb. 1 Day of Action: done'], 100]);
    assert.equal(track('2027-01-02', (c) => {
        c.agenda = [];
        c.dates = { trainingDay: null, dayOfAction: null };
    }), null);
    // Undated: the agenda's own dates, titled by their first item.
    const undated = track('2027-01-02', (c) => (c.dates = { trainingDay: null, dayOfAction: null }));
    assert.deepEqual(undated.stops.map((s) => s.title), ['Virtual training', 'Meeting schedules released', 'In-person training', 'Check-in and breakfast']);
});

test('date track: at most four stops, keeping the two event days and the nearest others', () => {
    const extra = (date, title) => ({ date, start: null, end: null, title, location: null, link: null, details: null });
    const edit = (c) => c.agenda.push(extra('2026-12-10', 'Register a guest'), extra('2027-02-10', 'Reports due'));
    // Before everything: the two nearest upcoming others.
    assert.deepEqual(track('2026-12-02', edit).stops.map((s) => s.date), ['2026-12-10', '2027-01-15', '2027-01-31', '2027-02-01']);
    // After the Day of Action: the upcoming deadline, then the latest past date.
    assert.deepEqual(track('2027-02-05', edit).stops.map((s) => s.date), ['2027-01-25', '2027-01-31', '2027-02-01', '2027-02-10']);
    assert.ok(track('2027-01-20', edit).stops.length === 4);
});

// ---- latest update and the urgent next step ----

test('latest update: the most recent date, not the pinned one; new until seen', () => {
    const u = keep(latestUpdate(SHAPED.content.updates, []));
    assert.equal(u.title, 'Formatting check');
    assert.equal(u.dateLabel, 'January 15');
    const latestId = SHAPED.content.updates.find((x) => x.title === 'Formatting check').id;
    assert.equal(u.href, `#${updateAnchor(latestId)}`);
    assert.match(u.href, /^#doa-update-[0-9a-f]{12}$/);
    assert.equal(latestUpdate(SHAPED.content.updates, [latestId]).newCount, 2, 'seen: no longer counted');
    // Unseen updates: a count line for the strip and the jump nav.
    assert.equal(u.newCount, 3);
    assert.equal(u.newText, '3 new updates');
    assert.equal(u.newHref, '#updates');
    const ids = SHAPED.content.updates.map((x) => x.id);
    assert.equal(latestUpdate(SHAPED.content.updates, ids.slice(1)).newText, '1 new update');
    const none = latestUpdate(SHAPED.content.updates, ids);
    assert.deepEqual([none.newCount, none.newText, none.title], [0, null, 'Formatting check'], 'all seen: the latest-update line');
    const tie = [
        { id: 'a', date: '2027-01-02', title: 'First listed', body: '', pin: true },
        { id: 'b', date: '2027-01-02', title: 'Second', body: '', pin: false }
    ];
    assert.equal(latestUpdate(tie).title, 'First listed');
    assert.equal(latestUpdate([]), null);
    assert.equal(latestUpdate(undefined), null);
});

// ---- greeting and copy ----

test('greeting', () => {
    assert.equal(greeting(peopleOf('ada@example.org')), 'Welcome, Ada.');
    assert.equal(greeting(peopleOf('sagan@example.org')), 'Welcome, Ann and Carl.');
    assert.equal(greeting(peopleOf('noname@example.org')), 'Welcome.');
    assert.equal(greeting([P('CA', null, 'A'), P('CA', null, null), P('CA', null, 'B'), P('CA', null, 'C')]), 'Welcome, A, B and C.');
    assert.equal(greeting([]), 'Welcome.');
});

test('not-found: one line with the typed address and the contact', () => {
    assert.deepEqual(keep(notFoundView('  Someone@Example.org ', EVENT)), {
        text: 'No registration found for Someone@Example.org. For help, email',
        link: { label: EVENT.contactEmail, href: `mailto:${EVENT.contactEmail}` }
    });
    assert.deepEqual(keep(notFoundView('', EVENT)), { text: 'Enter your email address.', link: null });
});

test('stale-cache notice and fixed copy', () => {
    const now = et('2027-02-01', '10:00');
    assert.equal(staleNotice(et('2027-02-01', '09:14'), now, TZ), 'Offline. Info saved at 9:14 AM ET.');
    assert.equal(staleNotice(et('2027-01-31', '21:05'), now, TZ), 'Offline. Info saved January 31 at 9:05 PM ET.');
    assert.equal(staleNotice(new Date(NaN), now, TZ), 'Offline. Showing saved info.');
    assert.equal(COPY.checking, 'Checking…');
    for (const key of ['emailLabel', 'reload', 'loadFailed', 'signOut']) assert.ok(COPY[key].length > 5, key);
});

test('static page copy the page author reads from COPY', () => {
    assert.equal(COPY.formHeading, 'Open your dashboard');
    assert.equal(COPY.closedHeading, 'Dashboard closed');
    assert.equal(COPY.reloadButton, 'Reload');
    assert.equal(COPY.membersLoading, 'Loading your members of Congress…');
    assert.equal(COPY.nothingNow, 'Nothing scheduled right now.');
    assert.deepEqual(COPY.badges, { now: 'Happening now', next: 'Next', past: 'Ended', pinned: 'Pinned', new: 'New' });
    // Every retry a delegation note can ask for names its source to screen readers after "Retry".
    assert.equal(COPY.retry, 'Retry');
    assert.deepEqual(COPY.retryLabels, {
        members: 'members of Congress',
        sentiment: 'background reports',
        science: 'NASA Science reports'
    });
    // Removed as page noise: tips, reassurance and lines that restate a heading or button.
    for (const key of ['unlockIntro', 'emailHelp', 'slow', 'closedFallback', 'senatorsAbove', 'sentToScheduler', 'notSentToScheduler']) {
        assert.equal(COPY[key], undefined, key);
    }
    // Removed with the status block: the page does not track a registrant's state.
    for (const key of ['statusHeading', 'actionNeeded', 'marks', 'noTrainingRecord', 'trainingOnRecord', 'onlineTraining', 'trainingRecording', 'notScheduledPhone', 'notScheduledEmail']) {
        assert.equal(COPY[key], undefined, key);
    }
    const retries = deleg([P('CA', 'CA-12')], { members: null, districtRows: null }).groups[0].notes.map((n) => n.retry);
    assert.ok(retries.every((r) => COPY.retryLabels[r]));
    assert.equal(COPY.sectionFailed, undefined, 'removed: each failure has its own line');
});

// ---- whole-module checks ----

test('date-only strings render as that calendar day in any process time zone', () => {
    assert.equal(dayLabel('2027-02-01'), 'Monday, February 1');
    assert.equal(monthDay('2027-02-01'), 'February 1');
    assert.equal(monthDay('2026-12-31'), 'December 31');
    assert.deepEqual(['2027-01-15', '2027-03-03', '2027-07-04', '2027-09-30', '2027-12-01'].map(shortDate), [
        'Jan. 15', 'March 3', 'July 4', 'Sept. 30', 'Dec. 1'
    ]);
    // Pacific and Kiribati runs (below) also hit every phase and agenda test above.
    if (process.env.TZ === 'America/Los_Angeles') assert.equal(new Date(2027, 1, 1).getTimezoneOffset(), 480);
    if (process.env.TZ === 'Pacific/Kiritimati') assert.equal(new Date(2027, 1, 1).getTimezoneOffset(), -840);
});

test('no returned string contains undefined, null or NaN', () => {
    // Every fixture registrant through every builder, on a spread of days.
    const days = ['2027-01-02', '2027-01-31', '2027-02-01', '2027-02-02', '2027-02-15'];
    for (const { people } of SHAPED.roster) {
        for (const day of days) {
            const now = et(day, '12:00');
            const phase = timelinePhase(content(), now, TZ).phase;
            keep(nowCard(content(), now, TZ));
            keep(infoView(SHAPED.content.info, phase));
            keep(zones(SHAPED.content.info, phase));
            keep(dateTrack(content(), now, TZ));
        }
        keep(delegationView(people, SOURCES));
        keep(delegationView(people, REAL));
        keep(delegationView(people, { contactEmail: contactEmail(null) }));
        keep(greeting(people));
    }
    const blank = content((c) => Object.keys(c.settings).forEach((k) => (c.settings[k] = null)));
    for (const day of days) keep(nowCard(blank, et(day, '12:00'), TZ));
    keep(jumpNav());
    keep(latestUpdate(SHAPED.content.updates));
    keep(COPY);
    keep(BROWSE_ALL);
    const bad = strings(OUTPUTS).filter((s) => /undefined|null|NaN/.test(s));
    assert.deepEqual(bad, []);
    assert.ok(strings(OUTPUTS).length > 500);
});

test('whole file passes under Pacific and Kiribati process time zones', { skip: Boolean(process.env.DOA_VIEWS_CHILD) }, () => {
    for (const tz of ['America/Los_Angeles', 'Pacific/Kiritimati']) {
        // The outer runner's NODE_TEST_CONTEXT would make the child run nothing and exit 0.
        const { NODE_TEST_CONTEXT, ...env } = process.env;
        const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', fileURLToPath(import.meta.url)], {
            env: { ...env, TZ: tz, DOA_VIEWS_CHILD: '1' },
            encoding: 'utf8'
        });
        assert.equal(run.status, 0, `${tz}\n${run.stdout}\n${run.stderr}`);
        assert.match(run.stdout, /# pass [1-9]\d*\n# fail 0\n/, tz);
    }
});
