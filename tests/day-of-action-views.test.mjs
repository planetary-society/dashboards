import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { shapeSheet } from '../scripts/day-of-action/shape.mjs';
import { parseCSV } from '../docs/shared/js/utils.js';
import { CONTACT } from '../docs/shared/js/constants.js';
import {
    COPY,
    PAGE_IDS,
    agendaItems,
    contactEmail,
    dateTrack,
    dayLabel,
    delegationView,
    greeting,
    headerContact,
    infoView,
    monthDay,
    newUpdates,
    notFoundView,
    nowCard,
    shortDate,
    slug,
    timelinePhase,
    updateAnchor,
    updatesView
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
/** An untimed agenda row, and the order the build gives the agenda (date, then time). */
const row = (date, title, link = null) => ({ date, start: null, end: null, title, location: null, link, details: null });
const sortAgenda = (c) =>
    c.agenda.sort((a, b) => a.date.localeCompare(b.date) || String(a.start ?? '').localeCompare(String(b.start ?? '')));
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
        ['2027-02-01', 'event', 'Today is the day.'],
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
    assert.equal(card.scheduleLine, null);
    assert.deepEqual(card.portal, {
        title: 'Your meeting schedule',
        link: null,
        explain: null,
        opensText: 'Opens January 25.',
        noteMarkdown: 'Sign in with the email you registered with.'
    });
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

test('portal: the Schedules row is never an info section', () => {
    // Matched trimmed and in any case, like the portal itself.
    for (const section of ['Schedules', ' SCHEDULES ']) {
        const c = content((x) => (schedules(x).section = section));
        const sections = infoView(c.info);
        assert.ok(sections.length > 0);
        assert.ok(sections.every((s) => s.id !== 'schedules' && s.rows.every((r) => r.title !== 'Your meeting schedule')), section);
    }
});

test('Now card on the Day of Action: headline, what is on now and next, staff note, phone', () => {
    const card = keep(nowCard(content(), et('2027-02-01', '10:00'), TZ));
    assert.equal(card.line, 'Today is the day.');
    // The staff message is a small note under the headline, not the headline.
    assert.equal(card.bannerMarkdown, '**Today is the day.** Check in at the registration table first.');
    assert.equal(card.bannerSmall, true);
    assert.equal(card.item, null, 'the rows replace the Next card');
    assert.deepEqual(card.todayRows, [
        { status: 'now', heading: 'Happening now', title: 'Congressional meetings', when: '9:00 AM – 5:00 PM ET', location: 'Capitol Hill', link: null },
        { status: 'next', heading: 'Next', title: 'Reception', when: '5:00 PM ET', location: 'Example Hotel, Rooftop', link: null }
    ]);
    assert.deepEqual(card.phone, { label: 'Call the event line', href: 'tel:+12025550199', number: '+1 202-555-0199' });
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
        row(day, 'Submit meeting reports'),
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
    const c = content((x) => {
        x.agenda.push(
            row('2026-12-20', 'Book your hotel', 'https://hotel.example.org/block'),
            row('2026-12-10', 'Register a guest', 'javascript:alert(1)'),
            row('2027-01-20', 'Send your photo'),
            row('2027-01-28', 'Read the leave-behind'),
            row('2026-12-01', 'Already past')
        );
        sortAgenda(x);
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
    const at = (c, day) => nowCard(c, et(day, '10:00'), TZ);
    // Fixture: Jan. 25 "Meeting schedules released" is a track stop, so it is not listed again.
    const now = et('2027-01-20', '10:00');
    assert.ok(dateTrack(content(), now, TZ).stops.some((s) => s.date === '2027-01-25' && s.title === 'Meeting schedules released'));
    assert.equal(at(content(), '2027-01-20').beforeYouGo, null);
    // A second deadline on a stop's date is not on the track (the stop shows the first title), so it stays.
    const two = content((x) => {
        x.agenda.push(row('2027-01-25', 'Send your photo'));
        sortAgenda(x);
    });
    assert.deepEqual(at(two, '2027-01-20').beforeYouGo.items.map((i) => `${i.dateLabel} ${i.title}`), ['Jan. 25 Send your photo']);
    // Beyond the track's four stops a deadline is listed.
    const many = content((x) => {
        x.agenda.push(row('2027-01-22', 'Book your hotel'), row('2027-01-23', 'Read the leave-behind'));
        sortAgenda(x);
    });
    const stops = dateTrack(many, now, TZ).stops.map((s) => s.title);
    const listed = at(many, '2027-01-20').beforeYouGo.items.map((i) => i.title);
    assert.ok(listed.length > 0);
    assert.ok(listed.every((t) => !stops.includes(t)), `${listed} vs ${stops}`);
});

test('Now card on Training Day: phone', () => {
    const card = keep(nowCard(content(), et('2027-01-31', '10:00'), TZ));
    assert.equal(card.phone.label, 'Call the event line');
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
    // Meeting reports are filed on the schedule site, so its button stays.
    assert.deepEqual(after.portal, PORTAL);
    assert.equal(after.track, null, 'every date has passed');
    assert.equal(after.phone, null);
    assert.equal(after.bannerMarkdown, 'Thank you! Please file your meeting reports.');
    assert.equal(after.item, null);
    assert.equal(after.line, null);
    assert.deepEqual(nowCard(content(), et('2027-02-15', '00:30'), TZ), { phase: 'closed' });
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
    assert.equal(c.agenda[0].title, 'Virtual training');
    assert.equal(nowCard(c, et('2027-01-02', '10:00'), TZ).item.link, null);
    assert.equal(agendaItems(c.agenda, et('2027-01-02', '10:00'), TZ)[0].link, null);
    assert.equal(infoView(c.info)[0].rows[0].link, null);
});

// ---- updates ----

test('updates: order as given, first three shown, new marks, none', () => {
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

    for (const none of [[], undefined]) assert.deepEqual(keep(updatesView(none)), { shown: [], earlier: [], earlierLabel: null });
});

test('new updates: a count that links to the Updates zone; null once all are seen', () => {
    const { updates } = SHAPED.content;
    const ids = updates.map((u) => u.id);
    assert.deepEqual(keep(newUpdates(updates, [])), { label: '3 new updates', href: '#updates' });
    assert.deepEqual(newUpdates(updates), { label: '3 new updates', href: '#updates' }, 'nothing seen yet');
    assert.deepEqual(newUpdates(updates, [ids[1]]), { label: '2 new updates', href: '#updates' });
    assert.deepEqual(keep(newUpdates(updates, new Set(ids.slice(1)))), { label: '1 new update', href: '#updates' });
    assert.equal(newUpdates(updates, ids), null);
    assert.equal(newUpdates([]), null);
    assert.equal(newUpdates(undefined), null);
    assert.ok(ids.every((id) => /^doa-update-[0-9a-f]{12}$/.test(updateAnchor(id))));
});

// ---- agenda ----

const statuses = (items) => items.map((i) => `${i.title}:${i.status}`);

test('agenda before the event: chronological, labels, nothing marked', () => {
    const items = keep(agendaItems(SHAPED.content.agenda, et('2027-01-02', '23:30'), TZ));
    assert.deepEqual(items.map((i) => [i.dateLabel, i.title, i.timeLabel]), [
        ['Friday, January 15', 'Virtual training', null],
        ['Monday, January 25', 'Meeting schedules released', null],
        ['Sunday, January 31', 'In-person training', '12:00 PM – 5:00 PM ET'],
        ['Monday, February 1', 'Check-in and breakfast', '8:30 AM – 9:00 AM ET'],
        ['Monday, February 1', 'Congressional meetings', '9:00 AM – 5:00 PM ET'],
        ['Monday, February 1', 'Reception', '5:00 PM ET']
    ]);
    assert.deepEqual(items[0], {
        date: '2027-01-15',
        dateLabel: 'Friday, January 15',
        timeLabel: null,
        title: 'Virtual training',
        location: 'Online',
        link: { label: 'Virtual training', href: 'https://video.example.org/live' }, // the title is the link
        status: null
    });
    assert.ok(items.every((i) => i.status === null));
});

test('agenda on Training Day: today first, earlier days left out, current item marked', () => {
    const at = (t) => keep(agendaItems(SHAPED.content.agenda, et('2027-01-31', t), TZ));
    const later = ['Check-in and breakfast:null', 'Congressional meetings:null', 'Reception:null'];
    assert.deepEqual(statuses(at('00:30')), ['In-person training:next', ...later]);
    assert.deepEqual(statuses(at('13:00')), ['In-person training:now', ...later]);
    assert.deepEqual(statuses(at('23:30')), ['In-person training:past', ...later], 'over, but still today');
});

test('agenda on the Day of Action: current and next marked through the day', () => {
    const at = (t) => statuses(agendaItems(SHAPED.content.agenda, et('2027-02-01', t), TZ));
    assert.deepEqual(at('00:30'), ['Check-in and breakfast:next', 'Congressional meetings:null', 'Reception:null']);
    assert.deepEqual(at('08:45'), ['Check-in and breakfast:now', 'Congressional meetings:next', 'Reception:null']);
    assert.deepEqual(at('09:00'), ['Check-in and breakfast:past', 'Congressional meetings:now', 'Reception:next']);
    assert.deepEqual(at('16:59'), ['Check-in and breakfast:past', 'Congressional meetings:now', 'Reception:next']);
    // No end time: runs until midnight.
    assert.deepEqual(at('23:30'), ['Check-in and breakfast:past', 'Congressional meetings:past', 'Reception:now']);
});

test('agenda after the event, and an empty agenda: no items', () => {
    assert.deepEqual(agendaItems(SHAPED.content.agenda, et('2027-02-02', '00:30'), TZ), []);
    assert.deepEqual(agendaItems([], et('2027-01-02', '10:00'), TZ), []);
    assert.deepEqual(agendaItems(undefined, et('2027-01-02', '10:00'), TZ), []);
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
const big = (k, v) => ({ [k]: v, fy_2024_obligations: '9000000.00', fy_2025_obligations: '9000000.00' });
const DISTRICTS = [
    { ...big('district', 'CA-12'), state: 'CA' },
    { state: 'CA', district: 'CA-04', fy_2024_obligations: '100.00', fy_2025_obligations: '-5.00' },
    { ...big('district', 'NY-19'), state: 'NY' }
];
const STATES = ['CA', 'NY', 'AK', 'WY', 'DC'].map((s) => big('state', s));
const SOURCES = { members: [...SENATE, ...HOUSE], districtRows: DISTRICTS, stateRows: STATES };
const P = (state, district, firstName = 'Pat') => ({ firstName, state, district });
const deleg = (people, sources = {}) => {
    return keep(delegationView(people, { ...SOURCES, ...sources }));
};
const only = (view) => (assert.equal(view.groups.length, 1), view.groups[0]);
const notes = (g) => g.notes.map((n) => n.text);

test('delegation with full data', () => {
    const g = only(deleg([P('CA', 'CA-12')]));
    assert.equal(g.place, 'California, district 12');
    assert.equal(g.heading, null);
    assert.deepEqual(g.rows, [
        { label: 'Senator Alex Padilla', party: 'Democrat', note: null },
        { label: 'Senator Adam Schiff', party: 'Democrat', note: null },
        { label: 'Representative Lateefah Simon', party: 'Democrat', note: null }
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
    assert.deepEqual(notes(g), ["We're still matching your congressional district. Check back soon."]);
});

test('delegation with state blank: no personal rows, pending district', () => {
    const g = only(deleg([P(null, null)]));
    assert.deepEqual(g.rows, []);
    assert.deepEqual(g.reports, []);
    assert.equal(g.place, null);
    assert.deepEqual(g.notes, [{ text: COPY.matchingDistrict }]);
    only(deleg([]));
    only(deleg(null, { members: null, districtRows: null, stateRows: null }));
});

test('single-seat state and delegate match the one House row whatever the number', () => {
    const ak = only(deleg([P('AK', 'AK-01')]));
    assert.deepEqual(ak.rows.map((r) => r.label), ['Senator Lisa Murkowski', 'Senator Dan Sullivan', 'Representative Nicholas Begich']);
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
    assert.deepEqual(ny.rows[2], { label: 'House seat', party: null, note: 'Vacant or not yet listed.' });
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

    const noScience = only(deleg([P('CA', 'CA-12')], { districtRows: null, stateRows: null }));
    assert.equal(noScience.rows.length, 3);
    assert.deepEqual(noScience.reports, []);
    assert.deepEqual(noScience.notes, [{ text: "Couldn't load the NASA Science reports.", link: null, retry: 'science' }]);
    const noDistricts = only(deleg([P('CA', 'CA-12')], { districtRows: null }));
    assert.deepEqual(noDistricts.reports.map((r) => r.label), ['NASA Science in California (PDF)']);
    assert.equal(noDistricts.notes[0].retry, 'science');
    assert.deepEqual(only(deleg([P('CA', null)], { districtRows: null })).notes.map((n) => n.retry), [undefined]);

    const all = only(deleg([P('CA', 'CA-12')], { members: null, districtRows: null, stateRows: null }));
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
    // Shared email with inconsistent districts: only the state is reliable.
    const family = only(deleg(peopleOf('sagan@example.org')));
    assert.deepEqual(family.rows.map((r) => r.label.split(' ')[0]), ['Senator', 'Senator']);
    assert.deepEqual(notes(family), [COPY.matchingDistrict]);
    // Different states each get their own senators.
    assert.ok(deleg([P('CA', 'CA-12'), P('NY', 'NY-19')]).groups.every((g) => g.rows.some((r) => r.label.startsWith('Senator '))));
});

// ---- frozen samples of real data ----
// Copied from members.csv and the science CSVs on 2026-12-01, in their real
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
`)
};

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
    const sections = keep(infoView(SHAPED.content.info));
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
    assert.deepEqual(infoView([]), []);
    assert.deepEqual(infoView(undefined), []);
});

test('info: no section name is special; every group keeps its sheet order', () => {
    const names = ['Travel', 'After the event', 'constructor', 'The Ask', 'Training'];
    const info = names.map((section) => ({ section, title: 'A', body: null, linkLabel: null, linkUrl: null }));
    assert.deepEqual(infoView(info).map((s) => s.label), names);
    assert.deepEqual(infoView([...info].reverse()).map((s) => s.label), [...names].reverse());
});

test('info: a row with a title and body but no link is a placeholder without a link', () => {
    const [group] = keep(infoView([{ section: 'Resources', title: 'Leave-behind', body: 'Coming in January', linkLabel: null, linkUrl: null }]));
    assert.deepEqual(group.rows, [{ title: 'Leave-behind', bodyMarkdown: 'Coming in January', link: null, linkOnTitle: false }]);
});

test('info: rows grouped by slug, ids avoid fixed sections, link labels', () => {
    const info = [
        { section: 'Updates', title: null, body: 'x', linkLabel: null, linkUrl: '#travel', order: null },
        { section: 'updates', title: 'Same card', body: 'y', linkLabel: null, linkUrl: null, order: null }
    ];
    const s = infoView(info);
    assert.deepEqual(s.map((x) => [x.id, x.rows.length]), [['updates-2', 2]]);
    // No link label: the title, else the section name.
    assert.deepEqual(s[0].rows[0].link, { label: 'Updates', href: '#travel' });
    assert.deepEqual(infoView([{ ...info[0], title: 'Map' }])[0].rows[0].link, { label: 'Map', href: '#travel' });
    // The page shows that title as the link, once; a label of its own is a separate link.
    assert.equal(s[0].rows[0].linkOnTitle, false, 'no title');
    assert.equal(infoView([{ ...info[0], title: 'Map' }])[0].rows[0].linkOnTitle, true);
    assert.equal(infoView([{ ...info[0], title: 'Map', linkLabel: 'Map' }])[0].rows[0].linkOnTitle, true);
    assert.equal(infoView([{ ...info[0], title: 'Map', linkLabel: 'Open map' }])[0].rows[0].linkOnTitle, false);
    assert.equal(s[0].rows[1].linkOnTitle, false, 'no link');
    assert.equal(s[0].rows[1].link, null);
});

test('info section ids never take a page id', () => {
    const page = ['now', 'updates', 'delegation', 'schedule', 'members', 'resources', 'schedule-panel'];
    const info = page.map((name) => ({ section: name.replace('-', ' '), title: name, body: null, linkLabel: null, linkUrl: null }));
    assert.deepEqual(infoView(info).map((s) => s.id), page.map((id) => `${id}-2`));
    assert.ok(Object.values(PAGE_IDS).every((id) => page.includes(id)), 'every block id is covered above');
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
    for (const at of EDGES) assert.equal(track('2027-02-02', undefined, at), null, 'every date has passed');
});

test('date track: falls back to Training Day and the Day of Action; nothing to show is null', () => {
    const noAgenda = track('2027-01-02', (c) => (c.agenda = []));
    assert.deepEqual(stops(noAgenda), ['Jan. 31 In-person training: upcoming', 'Feb. 1 Day of Action: upcoming']);
    const one = (day) => track(day, (c) => {
        c.agenda = [];
        c.dates.trainingDay = null;
    });
    assert.deepEqual([stops(one('2027-01-31')), one('2027-01-31').todayAt], [['Feb. 1 Day of Action: upcoming'], 0]);
    assert.equal(one('2027-02-02'), null, 'its one date has passed');
    assert.equal(track('2027-01-02', (c) => {
        c.agenda = [];
        c.dates = { trainingDay: null, dayOfAction: null };
    }), null);
    // Undated: the agenda's own dates, titled by their first item.
    const undated = track('2027-01-02', (c) => (c.dates = { trainingDay: null, dayOfAction: null }));
    assert.deepEqual(undated.stops.map((s) => s.title), ['Virtual training', 'Meeting schedules released', 'In-person training', 'Check-in and breakfast']);
});

test('date track: at most four stops, keeping the two event days and the nearest others', () => {
    const edit = (c) => c.agenda.push(row('2026-12-10', 'Register a guest'), row('2027-02-10', 'Reports due'));
    // Before everything: the two nearest upcoming others.
    assert.deepEqual(track('2026-12-02', edit).stops.map((s) => s.date), ['2026-12-10', '2027-01-15', '2027-01-31', '2027-02-01']);
    // After the Day of Action: the upcoming deadline, then the latest past date.
    const late = track('2027-02-05', edit);
    assert.deepEqual(late.stops.map((s) => s.date), ['2027-01-25', '2027-01-31', '2027-02-01', '2027-02-10']);
    // 4 of the 9 days from the third stop (62.5) to the last (87.5).
    assert.equal(late.todayAt, 73.6);
    assert.equal(track('2027-02-10', edit).todayAt, 87.5, 'on the last date: its stop, never 100');
    assert.equal(track('2027-02-11', edit), null);
    assert.ok(track('2027-01-20', edit).stops.length === 4);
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
        text: 'No registration found for Someone@Example.org. If you just registered, wait a few minutes and try again. For help, email',
        link: { label: EVENT.contactEmail, href: `mailto:${EVENT.contactEmail}` }
    });
    assert.deepEqual(keep(notFoundView('', EVENT)), { text: 'Enter your email address.', link: null });
});

test('fixed copy', () => {
    assert.equal(COPY.checking, 'Checking…');
    for (const key of ['emailLabel', 'reload', 'loadFailed', 'signOut']) assert.ok(COPY[key].length > 5, key);
});

test('static page copy the page author reads from COPY', () => {
    assert.equal(COPY.formHeading, 'Open your dashboard');
    assert.equal(COPY.closedHeading, 'Dashboard closed');
    assert.equal(COPY.reloadButton, 'Reload');
    assert.equal(COPY.membersLoading, 'Loading your members of Congress…');
    assert.equal(COPY.nothingNow, 'Nothing scheduled right now.');
    assert.deepEqual(COPY.badges, { now: 'Happening now', next: 'Next', pinned: 'Pinned', new: 'New' });
    // Every retry a delegation note can ask for names its source to screen readers after "Retry".
    assert.equal(COPY.retry, 'Retry');
    assert.deepEqual(COPY.retryLabels, {
        members: 'members of Congress',
        science: 'NASA Science reports'
    });
    const retries = deleg([P('CA', 'CA-12')], { members: null, districtRows: null }).groups[0].notes.map((n) => n.retry);
    assert.ok(retries.every((r) => COPY.retryLabels[r]));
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
            keep(timelinePhase(content(), now, TZ));
            keep(nowCard(content(), now, TZ));
            keep(agendaItems(SHAPED.content.agenda, now, TZ));
            keep(dateTrack(content(), now, TZ));
        }
        keep(infoView(SHAPED.content.info));
        keep(delegationView(people, SOURCES));
        keep(delegationView(people, REAL));
        keep(delegationView(people, {}));
        keep(greeting(people));
    }
    const blank = content((c) => Object.keys(c.settings).forEach((k) => (c.settings[k] = null)));
    for (const day of days) keep(nowCard(blank, et(day, '12:00'), TZ));
    keep(updatesView(SHAPED.content.updates));
    keep(newUpdates(SHAPED.content.updates));
    keep(COPY);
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
