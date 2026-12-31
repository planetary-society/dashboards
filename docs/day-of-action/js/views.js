/**
 * Day of Action: display copy and view-model builders.
 *
 * Pure: no DOM, no fetch, no clock (the caller passes `now`), no HTML.
 * app.js owns the DOM; this module decides what the page says. Every
 * returned string is plain text for textContent, except fields whose name
 * ends in `Markdown`: those are staff-written Markdown that app.js must
 * render with marked and sanitise with DOMPurify. Every `href` returned is
 * http(s), mailto, tel, a `#anchor` or a relative path on this site; staff
 * links with any other scheme are dropped.
 *
 * Inputs: `content` is Shaped.content (+ builtAt), `people` the unlocked
 * record's people, `event` the parsed event.json. Loaded files are null
 * when their fetch failed. Dates are 'YYYY-MM-DD', times 'HH:MM' in the
 * event time zone; "today" is always the calendar day there.
 *
 * Shapes used below:
 *   Link     = { label, href }
 *   Line     = { text, link: Link|null, retry?: 'members'|'sentiment'|'science' }
 *              (render text, then the link after a space; `retry` names the
 *              source whose reload button goes beside it, labelled COPY.retryLabels[retry])
 *   Item     = { date, dateLabel, timeLabel: string|null, title, location: string|null,
 *                link: Link|null, detailsMarkdown: string|null,
 *                status: 'past'|'now'|'next'|null,
 *                badge: string|null }   (COPY.badges[status]; null for "Ended" on an earlier day)
 *   DayGroup = { date, label, isToday, items: Item[] }
 *
 * Exports:
 *   COPY                      every fixed string the page shows (use it for all static text)
 *   BROWSE_ALL                { heading, links: Link[4] }, always shown as the last resource group
 *   PAGE_IDS                  ids of the blocks app.js creates, kept away from staff sections
 *   contactEmail(event)                → string (event.json, then site contact)
 *   contactLine(email, text?)          → Line with a mailto link
 *   notFoundView(typed, event)         → Line: what went wrong, then the contact mailto link
 *   staleNotice(savedAt, now, timeZone) → string, e.g. "Offline. Info saved at 9:14 AM ET."
 *   closedText(event)                  → string|null
 *   localParts(now, timeZone)          → { date: 'YYYY-MM-DD', time: 'HH:MM' } (the build uses it too)
 *   dayLabel(iso) → "Monday, February 1";  monthDay(iso) → "February 1";  shortDate(iso) → "Feb. 1" (AP)
 *   timelinePhase(content, now, timeZone)
 *        → { phase: 'before'|'training'|'event'|'after'|'closed'|'undated',
 *            today: 'YYYY-MM-DD', line: string|null }
 *        'closed' from settings.dashboardCloses on; 'undated' when the Day of Action date is missing.
 *   nowCard(content, now, timeZone)   the same for everyone: nothing here depends on who unlocked
 *        → { phase, line: string|null,     (countdown; "Today is the day." on the Day of Action)
 *            bannerMarkdown: string|null, bannerSmall: boolean,  (small on the Day of Action: a note under the rows)
 *            item: Item|null, itemHeading: 'Happening now'|'Next'|null, itemWhen: string|null,  (not on the Day of Action)
 *            todayRows: [{ status: 'now'|'next', heading: 'Happening now'|'Next', title, when: string|null,
 *                          location, link }]|null,
 *                                          (Day of Action only: what is on now, then what is next; else null)
 *            todayEmptyText: string|null,  (Day of Action with nothing on now or next)
 *            track: dateTrack(…),          (the date track, for the band)
 *            beforeYouGo: { heading, items: [{ date, dateLabel, title, link: Link|null }] }|null,
 *                                          (before the event: the next untimed agenda rows, i.e. deadlines)
 *            portal: { title, link: Link|null, explain: string|null, opensText: string|null,
 *                      noteMarkdown: string|null }|null,
 *                                          (from the first "Schedules" info row; null without a Link URL or Body)
 *            scheduleLine: Line|null,      (no portal link: that, or when, the schedule arrives by email)
 *            bar: { schedule: Link, call: Link|null }|null,  (the phone-width bottom bar; null without portal.link)
 *            primaryAction: Link|null,     (after the event: first link in "After the event")
 *            phone: { label: 'Call the event line', href: 'tel:…', number }|null,  (training day and Day of Action)
 *            emptyText: string|null }      (COPY.nothingNow when there is no line, banner or item)
 *        portal.link, in every open phase from the release date on, is the main button of the schedule panel,
 *        under portal.title, explained by portal.explain; before the release date portal.opensText says when
 *        instead. primaryAction is also a main button.
 *   headerContact(card, email) → { label, href }: "Call event line" (tel:) when card.phone, else "Contact" (mailto:)
 *   dateTrack(content, now, timeZone)
 *        → { stops: [{ date, dateLabel, title, state: 'done'|'today'|'upcoming' }], todayAt } | null
 *        (todayAt: percent along the line; null on the Day of Action)
 *   updatesView(updates, seenIds)
 *        → { emptyText: string|null,
 *            shown: U[], earlier: U[], earlierLabel: string|null }
 *        U = { id, dateLabel, title, bodyMarkdown, pinned, isNew }; unseen updates come first.
 *   latestUpdate(updates, seenIds)
 *        → { title, dateLabel, href, newCount, newText: string|null, newHref } | null
 *   updateAnchor(id) → the update's element id
 *   agendaView(agenda, now, timeZone)
 *        → { emptyText: string|null, upcoming: DayGroup[], past: DayGroup[], pastLabel: string|null }
 *        upcoming starts with today, so today's agenda is always first; fold `past`.
 *   delegationView(people, { members, sentiment, districtRows, stateRows, congress })
 *        → { groups: [{ heading: string|null, place: string|null,
 *                       rows: [{ label, party: string|null, note: string|null, sentiment: Link|null }],
 *                       reports: Link[], notes: Line[] }] }
 *        One group per distinct state + district among the people; a later group in a state
 *        already shown omits the senators and state report.
 *   infoView(info, phase)
 *        → [{ id, label, zone: 'logistics'|'resources',
 *             rows: [{ title: string|null, bodyMarkdown: string|null, link: Link|null, linkOnTitle: boolean }] }]
 *        "Schedules" rows are left out (they are nowCard's portal). zone and order come from SECTIONS
 *        (by slug): a section that leads in this phase comes first; every unlisted section is a resource.
 *        linkOnTitle: the link's label is the title, so the page shows the title as the link.
 *   zones(info, phase) → { logistics: Section[], resources: Section[] }
 *   jumpNav(phase, newCount) → [{ id, label, count, countLabel }]: schedule, logistics, members, resources,
 *        updates (the page zones, in page order).   zoneTitle(phase) → the logistics zone's heading.
 *   greeting(people) → string
 *   slug(text) → string (anchor ids and sentiment name matching)
 */

import { STATE_NAMES, CONTACT, NON_STATE_CODES } from '../../shared/js/constants.js';
import { formatCount, hasImpactReport, impactReportUrl, pluralCount, IMPACT_REPORT_MIN_SPENDING } from '../../shared/js/utils.js';

export const COPY = {
    // Unlock card and loading
    formHeading: 'Open your dashboard',
    emailLabel: 'Email you registered with',
    unlockButton: 'Open',
    checking: 'Checking…',
    signOut: 'Sign out',
    loadFailed: "Couldn't load the dashboard.",
    retry: 'Retry',
    reload: 'This page has been updated.',
    reloadButton: 'Reload',
    closedHeading: 'Dashboard closed',
    membersLoading: 'Loading your members of Congress…', // screen-reader text while members.csv loads
    // Retry buttons, keyed by Line.retry: "Retry", then this for screen readers
    retryLabels: {
        members: 'members of Congress',
        sentiment: 'background reports',
        science: 'NASA Science reports'
    },
    // Badges: agenda Item.status (now, next, past) and update flags (pinned, new)
    badges: { now: 'Happening now', next: 'Next', past: 'Ended', pinned: 'Pinned', new: 'New' },
    // Empty states and fallbacks
    nothingNow: 'Nothing scheduled right now.',
    updatesEmpty: 'No updates yet.',
    agendaEmpty: 'No agenda yet.',
    agendaDone: 'Nothing else scheduled.',
    dayOfHeadline: 'Today is the day.',
    afterFallback: 'Thank you for speaking up for space science.',
    // Delegation and schedule
    matchingDistrict: "We're still matching your congressional district. Check back soon.",
    seatNotListed: 'Vacant or not yet listed.',
    unverifiedSeat: 'Listing not yet confirmed.',
    membersFailed: "Couldn't load your members of Congress.",
    sentimentFailed: "Couldn't load the background reports.",
    scienceFailed: "Couldn't load the NASA Science reports.",
    scheduleByEmail: 'Sent by email.',
    inPersonTraining: 'In-person training', // agenda titles come from the sheet
    // Page zones: jump-nav labels and headings
    zones: {
        schedule: 'My meetings',
        logistics: 'Agenda',
        today: 'Today', // the logistics zone on In-person training day and the Day of Action
        members: 'Members of Congress',
        resources: 'Resources',
        updates: 'Updates'
    },
    needToKnowHeading: 'Need to know',
    scheduleHeading: 'Your meeting schedule', // when the Schedules row has no title, or there is no row
    portalExplain: "Opens Advocacy Associates' site, which has its own sign-in.",
    membersHeading: 'Your members of Congress',
    latestUpdate: 'Latest update',
    beforeYouGo: 'Before you go',
    onTheAgenda: ' on the agenda', // screen-reader end of the band's "Happening now" / "Next" headings
    newTab: '(opens in a new tab)',
    contact: 'Contact',
    callEventLine: 'Call event line',
    // Date track in the top band
    trackLabel: 'Key dates',
    trackToday: 'Today',
    trackDone: 'done',
    trackTrainingDay: 'In-person training',
    trackDayOfAction: 'Day of Action'
};

export const BROWSE_ALL = {
    heading: 'All states and members',
    links: [
        { label: 'NASA Science by state and district', href: '../nasa-science/' },
        { label: 'Member sentiment reports', href: '../sentiment.html' },
        { label: 'Contract cancellations by district', href: '../cancellations/' },
        { label: 'Science mission impact', href: '../science-mission-impact/' }
    ]
};

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const PARTIES = { R: 'Republican', D: 'Democrat', I: 'Independent' };
// No senators; the one House member has this title.
const DELEGATE_TITLE = { ...Object.fromEntries(NON_STATE_CODES.map((st) => [st, 'Delegate'])), PR: 'Resident Commissioner' };
const AP_MONTHS = ['Jan.', 'Feb.', 'March', 'April', 'May', 'June', 'July', 'Aug.', 'Sept.', 'Oct.', 'Nov.', 'Dec.'];
const AFTER_ID = 'after-the-event';
/**
 * Info sections the page treats specially, by slug of the Section name: `zone` 'logistics' puts it under
 * "Need to know" (every other section is a resource); `leads` is the phase in which it comes first.
 * A Map: sheet text is the key.
 */
const SECTIONS = new Map([
    ['training', { zone: 'logistics' }],
    ['locations-check-in', { zone: 'logistics' }],
    ['day-of-contacts', { zone: 'logistics' }],
    [AFTER_ID, { zone: 'logistics', leads: 'after' }],
    ['the-ask', { leads: 'event' }]
]);
/**
 * The page zones, in page (DOM) order; their ids are the jump-nav targets. The schedule zone comes
 * first so keyboard and screen-reader users reach the meeting schedule before the agenda.
 */
const ZONES = ['schedule', 'logistics', 'members', 'resources', 'updates'];
/** Ids of the blocks app.js builds inside the zones. Emails may link to them, so they stay stable. */
export const PAGE_IDS = {
    band: 'now',
    agenda: 'agenda',
    delegation: 'delegation',
    need: 'need-to-know',
    browse: 'browse-all',
    panel: 'schedule-panel'
};
/** Ids the page itself uses, so a staff section never takes one. */
const RESERVED = [...Object.values(PAGE_IDS), ...ZONES];
/** Most stops on the date track; more would not fit a phone. */
const TRACK_STOPS = 4;
/** Most deadlines in "Before you go". */
const BEFORE_MAX = 4;

// ---- copy helpers ----

export const contactEmail = (event) => event?.contactEmail || CONTACT.email;

export const contactLine = (email, text = 'Questions? Email') => ({ text, link: { label: email, href: `mailto:${email}` } });

export function notFoundView(typed, event) {
    const email = String(typed ?? '').trim();
    if (!email) return { text: 'Enter your email address.', link: null };
    return contactLine(contactEmail(event), `No registration found for ${email}. If you just registered, wait a few minutes and try again. For help, email`);
}

export function staleNotice(savedAt, now, timeZone) {
    if (!(savedAt instanceof Date) || Number.isNaN(savedAt.getTime())) return 'Offline. Showing saved info.';
    const saved = localParts(savedAt, timeZone);
    const at = `${formatTime(saved.time)} ${zoneLabel(timeZone)}`;
    return saved.date === localParts(now, timeZone).date
        ? `Offline. Info saved at ${at}.`
        : `Offline. Info saved ${monthDay(saved.date)} at ${at}.`;
}

/** The staff closing message from event.json, or null: the "Dashboard closed" heading says the rest. */
export const closedText = (event) => event?.closedMessage || null;

// ---- dates and times (never `new Date('YYYY-MM-DD')`: that is UTC midnight, the day before in the US) ----

const utcDay = (iso) => {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d));
};
const daysBetween = (from, to) => Math.round((utcDay(to) - utcDay(from)) / 86400000);

export const monthDay = (iso) => `${MONTHS[utcDay(iso).getUTCMonth()]} ${utcDay(iso).getUTCDate()}`;
export const dayLabel = (iso) => `${WEEKDAYS[utcDay(iso).getUTCDay()]}, ${monthDay(iso)}`;
/** AP style short date for tight spaces: "Jan. 15", "March 3". */
export const shortDate = (iso) => `${AP_MONTHS[utcDay(iso).getUTCMonth()]} ${utcDay(iso).getUTCDate()}`;

/** '09:00' → "9:00 AM". */
function formatTime(hhmm) {
    const [h, m] = hhmm.split(':').map(Number);
    return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

// One formatter and one zone label per time zone: building an Intl.DateTimeFormat is the slow part.
const partsFormats = new Map();
const zoneLabels = new Map();

/** 'America/New_York' → "ET". */
function zoneLabel(timeZone) {
    if (zoneLabels.has(timeZone)) return zoneLabels.get(timeZone);
    const name = (timeZoneName) =>
        new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName })
            .formatToParts(new Date(0))
            .find((p) => p.type === 'timeZoneName').value;
    let label;
    try {
        label = name('shortGeneric'); // "ET"; Safari before 15.4 throws on this option
    } catch {
        label = name('short');
    }
    zoneLabels.set(timeZone, label);
    return label;
}

export function localParts(now, timeZone) {
    if (!partsFormats.has(timeZone)) {
        partsFormats.set(
            timeZone,
            new Intl.DateTimeFormat('en-US', {
                timeZone,
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
                hourCycle: 'h23'
            })
        );
    }
    const p = {};
    partsFormats
        .get(timeZone)
        .formatToParts(now)
        .forEach((x) => (p[x.type] = x.value));
    // Some older engines print midnight as hour 24.
    return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour === '24' ? '00' : p.hour}:${p.minute}` };
}

function timeRange(start, end, zone) {
    if (!start) return null;
    return end && end > start ? `${formatTime(start)} – ${formatTime(end)} ${zone}` : `${formatTime(start)} ${zone}`;
}

// ---- small shared pieces ----

export function slug(text) {
    return String(text ?? '')
        .normalize('NFD')
        .replace(/\p{M}/gu, '')
        .toLowerCase()
        .replace(/['\p{Pf}]/gu, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
}

/** A staff-written URL, or null unless it is http(s), mailto, tel or an in-page anchor. */
function safeHref(url) {
    const s = String(url ?? '').trim();
    return /^(https?:\/\/|mailto:|tel:|#)/i.test(s) ? s : null;
}

const joinNames = (names) =>
    names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;

/** The first Event Info row whose Section is "Schedules": the meeting-schedule portal, never an info card. */
const isSchedules = (r) => String(r.section ?? '').trim().toLowerCase() === 'schedules';
const schedulesRow = (info) => (info ?? []).find(isSchedules) ?? null;

/** Tap-to-call link for the event.json dayOfPhone setting, with the number for its own line; null when unset. */
function eventPhone(settings) {
    const number = String(settings?.dayOfPhone ?? '').trim();
    const digits = number.replace(/[^\d+]/g, '');
    return digits ? { label: 'Call the event line', href: `tel:${digits}`, number } : null;
}

function placeName(state, district) {
    const st = state || district?.slice(0, 2);
    const name = STATE_NAMES[st] ?? st;
    const n = district?.slice(3);
    if (!n) return name;
    if (n === '00') return DELEGATE_TITLE[st] ? name : `${name}, at-large`;
    return `${name}, district ${Number(n)}`;
}

// ---- timeline ----

export function timelinePhase(content, now, timeZone) {
    const today = localParts(now, timeZone).date;
    const { dayOfAction, trainingDay } = content?.dates ?? {};
    const closes = content?.settings?.dashboardCloses;
    const out = (phase, line = null) => ({ phase, today, line });
    if (closes && closes <= today) return out('closed');
    if (!dayOfAction) return out('undated');
    if (today === dayOfAction) return out('event');
    if (today > dayOfAction) return out('after');
    const n = daysBetween(today, dayOfAction);
    if (today === trainingDay) {
        return out('training', `${COPY.inPersonTraining} is today. The Day of Action is ${n === 1 ? 'tomorrow' : `in ${n} days`}.`);
    }
    return out('before', n === 1 ? 'The Day of Action is tomorrow.' : `${n} days until the Day of Action`);
}

// ---- "Now" card ----

/** An agenda Item as a compact band row: { status, heading, title, when, location, link }. */
const bandRow = (item) => ({
    status: item.status,
    heading: COPY.badges[item.status],
    title: item.title,
    when: item.timeLabel,
    location: item.location,
    link: item.link
});

export function nowCard(content, now, timeZone) {
    const { phase, line, today } = timelinePhase(content, now, timeZone);
    if (phase === 'closed') {
        return {
            phase, line: null, bannerMarkdown: null, bannerSmall: false, item: null, itemHeading: null, itemWhen: null,
            todayRows: null, todayEmptyText: null, track: null, beforeYouGo: null, portal: null, scheduleLine: null,
            bar: null, primaryAction: null, phone: null, emptyText: null
        };
    }
    const s = content.settings ?? {};
    const onTheDay = phase === 'training' || phase === 'event';
    const isEvent = phase === 'event';

    const { upcoming } = agendaView(content.agenda, now, timeZone);
    const open = upcoming.flatMap((g) => g.items).filter((i) => i.status !== 'past');
    // An untimed deadline today sorts first; it must not hide the session that is on or next.
    const next = open.find((i) => i.status === 'now') ?? open.find((i) => i.status === 'next') ?? open[0] ?? null;
    // On the Day of Action the band lists what is on now and what is next instead of one card.
    const item = isEvent ? null : next;
    const todaysItems = upcoming[0]?.isToday ? upcoming[0].items : [];
    const todayRows = isEvent
        ? [todaysItems.find((i) => i.status === 'now'), todaysItems.find((i) => i.status === 'next')].filter(Boolean).map(bandRow)
        : null;
    const day = item && (item.date === today ? 'Today' : item.dateLabel);
    const bannerMarkdown = isEvent ? s.dayOfMessage || null : phase === 'after' ? s.afterEventMessage || COPY.afterFallback : null;

    const schedules = schedulesRow(content.info);
    const href = safeHref(schedules?.linkUrl);
    const release = s.scheduleReleaseDate;
    const notYet = Boolean(release && today < release);
    const link = href && !notYet ? { label: schedules.linkLabel || 'Open your meeting schedule', href } : null;
    const afterRows = phase === 'after' ? infoView(content.info, phase).find((x) => x.id === AFTER_ID)?.rows : null;
    const phone = eventPhone(s);

    // Untimed rows are deadlines (sheet contract): the next few, minus what the band already says
    // (the Next card and the date track's stops).
    const track = dateTrack(content, now, timeZone);
    const onTrack = (i) => (track?.stops ?? []).some((s) => s.date === i.date && s.title === i.title);
    const deadlines = ['before', 'training'].includes(phase)
        ? open
              .filter((i) => !i.timeLabel && i !== item && !onTrack(i))
              .slice(0, BEFORE_MAX)
              .map((i) => ({ date: i.date, dateLabel: shortDate(i.date), title: i.title, link: i.link }))
        : [];

    return {
        phase,
        line: isEvent ? COPY.dayOfHeadline : line,
        bannerMarkdown,
        bannerSmall: isEvent,
        item,
        itemHeading: item ? (item.status === 'now' ? COPY.badges.now : COPY.badges.next) : null,
        itemWhen: item ? (item.timeLabel ? `${day}, ${item.timeLabel}` : day) : null,
        todayRows,
        todayEmptyText: todayRows && !todayRows.length ? COPY.agendaDone : null,
        track,
        beforeYouGo: deadlines.length ? { heading: COPY.beforeYouGo, items: deadlines } : null,
        portal:
            href || schedules?.body
                ? {
                      title: schedules.title,
                      link,
                      explain: link ? COPY.portalExplain : null,
                      // Before the release date: plain words, not a button that leads to an empty schedule.
                      opensText: href && notYet ? `Opens ${monthDay(release)}.` : null,
                      noteMarkdown: schedules.body || null
                  }
                : null,
        scheduleLine: href ? null : scheduleLine(release, phase, today),
        bar: link ? { schedule: link, call: onTheDay && phone ? { label: COPY.callEventLine, href: phone.href } : null } : null,
        primaryAction: afterRows?.find((r) => r.link)?.link ?? null,
        phone: onTheDay ? phone : null,
        emptyText: line || bannerMarkdown || item || isEvent ? null : COPY.nothingNow
    };
}

/**
 * The header's contact link: a call link on In-person training day and the Day of Action when there is
 * an event phone (`card` from nowCard), otherwise email. → { label, href }
 */
export function headerContact(card, email) {
    if (card?.phone) return { label: COPY.callEventLine, href: card.phone.href };
    return { label: COPY.contact, href: `mailto:${email}` };
}

/**
 * No portal link: the schedule panel's line. Before the release date (or with none, before the event)
 * when it arrives by email; otherwise that it is sent by email.
 */
function scheduleLine(release, phase, today) {
    if (['before', 'training', 'undated'].includes(phase) && !(release && release <= today)) {
        return { text: release ? `Arrives by email around ${monthDay(release)}.` : 'Arrives by email.', link: null };
    }
    return { text: COPY.scheduleByEmail, link: null };
}

// ---- date track (top band) ----

/**
 * The event's key dates on one line, with today's place on it.
 * → { stops: [{ date, dateLabel, title, state: 'done'|'today'|'upcoming' }], todayAt } | null
 * Stops are every distinct agenda date plus Training Day and the Day of Action (at most
 * TRACK_STOPS: those two first, then the nearest upcoming dates, then the latest past ones),
 * spaced evenly (stop i of n at (i + 0.5) / n of the line). `todayAt` is today's place as a
 * percentage: before the first stop 0, after the last 100, between two stops in proportion to the days.
 */
export function dateTrack(content, now, timeZone) {
    const today = localParts(now, timeZone).date;
    const { trainingDay, dayOfAction } = content?.dates ?? {};
    // On the Day of Action every stop is behind or under today: the band shows what is on now instead.
    if (dayOfAction && today === dayOfAction) return null;
    const key = [...new Set([trainingDay, dayOfAction].filter(Boolean))];
    const agenda = (content?.agenda ?? []).filter((a) => a.date);
    let dates = [...new Set([...agenda.map((a) => a.date), ...key])].sort();
    if (dates.length > TRACK_STOPS) {
        const others = dates.filter((d) => !key.includes(d));
        const nearest = [...others.filter((d) => d >= today), ...others.filter((d) => d < today).reverse()];
        dates = [...key, ...nearest].slice(0, TRACK_STOPS).sort();
    }
    if (!dates.length) return null;

    const n = dates.length;
    const at = (i) => Math.round(((i + 0.5) / n) * 1000) / 10;
    const title = (d) =>
        d === dayOfAction ? COPY.trackDayOfAction : d === trainingDay ? COPY.trackTrainingDay : agenda.find((a) => a.date === d).title;
    const stops = dates.map((date) => ({
        date,
        dateLabel: shortDate(date),
        title: title(date),
        state: date < today ? 'done' : date === today ? 'today' : 'upcoming'
    }));

    let todayAt;
    const next = dates.findIndex((d) => d >= today);
    if (next === -1) todayAt = 100;
    else if (dates[next] === today) todayAt = at(next);
    else if (next === 0) todayAt = 0;
    else {
        const share = daysBetween(dates[next - 1], today) / daysBetween(dates[next - 1], dates[next]);
        todayAt = Math.round((at(next - 1) + (at(next) - at(next - 1)) * share) * 10) / 10;
    }
    return { stops, todayAt };
}

// ---- updates ----

export function updatesView(updates, seenIds = []) {
    const seen = new Set(seenIds);
    const listed = (updates ?? []).map((u) => ({
        id: u.id,
        dateLabel: monthDay(u.date),
        title: u.title,
        bodyMarkdown: u.body,
        pinned: u.pin === true,
        isNew: !seen.has(u.id)
    }));
    // Unseen updates first (above the pinned one), each group in the order given.
    const all = [...listed.filter((u) => u.isNew), ...listed.filter((u) => !u.isNew)];
    return {
        emptyText: all.length ? null : COPY.updatesEmpty,
        shown: all.slice(0, 3),
        earlier: all.slice(3),
        earlierLabel: all.length > 3 ? `Earlier updates (${all.length - 3})` : null
    };
}

/** Element id of an update on the page (update ids are hex, so always a valid id). */
export const updateAnchor = (id) => `doa-update-${id}`;

/**
 * The strip under the top band. → { title, dateLabel, href, newCount, newText, newHref } | null
 * The first three describe the most recently dated update (a pinned one is not "latest" for being pinned;
 * ties go to the one listed first). When any update is unseen, newText ("2 new updates", linking to
 * newHref, the Updates zone) replaces that line; newCount is also the jump-nav count.
 */
export function latestUpdate(updates, seenIds = []) {
    const list = updates ?? [];
    if (!list.length) return null;
    const seen = new Set(seenIds);
    const u = list.reduce((best, x) => (x.date > best.date ? x : best));
    const newCount = list.filter((x) => !seen.has(x.id)).length;
    return {
        title: u.title,
        dateLabel: monthDay(u.date),
        href: `#${updateAnchor(u.id)}`,
        newCount,
        newText: newCount ? pluralCount(newCount, 'new update') : null,
        newHref: '#updates'
    };
}

// ---- agenda ----

export function agendaView(agenda, now, timeZone) {
    const { date: today, time } = localParts(now, timeZone);
    const zone = zoneLabel(timeZone);
    const rows = agenda ?? [];
    const todays = rows.filter((a) => a.date === today && a.start);

    // An item with no (or a bad) end runs until the next later start that day, else midnight.
    const endOf = (a) =>
        a.end && a.end > a.start ? a.end : (todays.map((b) => b.start).filter((t) => t > a.start).sort()[0] ?? '24:00');
    const nextStart = todays.map((a) => a.start).filter((t) => t > time).sort()[0];

    const status = (a) => {
        if (a.date < today) return 'past';
        if (a.date > today || !a.start) return null;
        if (time >= endOf(a)) return 'past';
        if (time >= a.start) return 'now';
        return a.start === nextStart ? 'next' : null;
    };

    const groups = new Map();
    for (const a of rows) {
        if (!groups.has(a.date)) {
            const isToday = a.date === today;
            groups.set(a.date, { date: a.date, label: isToday ? `Today, ${dayLabel(a.date)}` : dayLabel(a.date), isToday, items: [] });
        }
        const link = safeHref(a.link);
        const s = status(a);
        groups.get(a.date).items.push({
            date: a.date,
            dateLabel: dayLabel(a.date),
            timeLabel: timeRange(a.start, a.end, zone),
            title: a.title,
            location: a.location || null,
            // The page shows the title as the link.
            link: link ? { label: a.title, href: link } : null,
            detailsMarkdown: a.details || null,
            status: s,
            // "Ended" only means something on today's list; earlier days are folded under their own label.
            badge: s && (s !== 'past' || a.date === today) ? COPY.badges[s] : null
        });
    }
    const all = [...groups.values()];
    const upcoming = all.filter((g) => g.date >= today);
    const past = all.filter((g) => g.date < today);
    const pastCount = past.reduce((n, g) => n + g.items.length, 0);
    return {
        emptyText: !rows.length ? COPY.agendaEmpty : upcoming.length ? null : COPY.agendaDone,
        upcoming,
        past,
        pastLabel: pastCount ? `Earlier (${pastCount})` : null
    };
}

// ---- delegation and reports ----

export function delegationView(people, sources) {
    const groups = new Map();
    const statesShown = new Set();
    for (const p of people ?? []) {
        const key = `${p.state}|${p.district}`;
        if (!groups.has(key)) {
            groups.set(key, { names: [], ...delegationFor(p.state, p.district, sources, !statesShown.has(p.state)) });
            statesShown.add(p.state);
        }
        if (p.firstName) groups.get(key).names.push(p.firstName);
    }
    if (!groups.size) groups.set('', { names: [], ...delegationFor(null, null, sources, true) });
    return {
        groups: [...groups.values()].map(({ names, ...g }) => ({
            heading: groups.size > 1 && names.length ? joinNames(names) : null,
            ...g
        }))
    };
}

/** `firstInState` false: an earlier group on this email already shows this state's senators and report. */
function delegationFor(state, district, { members, sentiment, districtRows, stateRows, congress = null }, firstInState) {
    if (!state) return { place: null, rows: [], reports: [], notes: [{ text: COPY.matchingDistrict }] };
    const num = district?.slice(3) ?? null;
    const name = STATE_NAMES[state] ?? state;
    const rows = [];
    const notes = [];
    if (!members) notes.push({ text: COPY.membersFailed, link: null, retry: 'members' });
    else {
        const inState = members.filter((r) => String(r.state).toUpperCase() === state);
        if (firstInState) {
            const senators = inState.filter((r) => r.chamber === 'senate');
            senators.forEach((r) => rows.push(memberRow(r, sentiment)));
            for (let i = senators.length; i < (DELEGATE_TITLE[state] ? 0 : 2); i++) rows.push(seatRow('senate'));
        }
        if (num !== null) {
            if (!members.some((r) => r.chamber === 'house')) {
                const title = DELEGATE_TITLE[state] ?? 'Representative';
                notes.push({ text: `${title} not yet listed.`, link: null });
            } else {
                const house = inState
                    .filter((r) => r.chamber === 'house')
                    .map((r) => ({ ...r, district: String(r.district).padStart(2, '0') }));
                // A single-seat state or a delegate: its one at-large row is theirs whatever number the sheet holds.
                // Requiring '00' keeps a partly listed state from handing out the wrong Representative.
                const atLarge = house.length === 1 && house[0].district === '00';
                const seat = atLarge ? house[0] : house.find((r) => r.district === num);
                rows.push(seat ? memberRow(seat, sentiment) : seatRow('house'));
            }
        }
        if (!sentiment && rows.some((r) => r.named)) notes.push({ text: COPY.sentimentFailed, link: null, retry: 'sentiment' });
    }
    if (num === null) notes.push({ text: COPY.matchingDistrict, link: null });

    const reports = [];
    const stateRow = stateRows?.find((r) => r.state === state);
    const stateReport = Boolean(stateRow && hasImpactReport(stateRow));
    if (num && num !== '00') {
        const row = districtRows?.find((r) => r.district === district);
        if (row && hasImpactReport(row)) {
            reports.push({ label: `NASA Science in ${placeName(state, district)} (PDF)`, href: impactReportUrl(state, num, undefined, congress) });
        } else if (row) {
            notes.push({
                text: `No NASA Science report for ${placeName(state, district)}: under $${formatCount(IMPACT_REPORT_MIN_SPENDING)} over three years.`,
                link: null
            });
        }
    }
    if (stateReport && firstInState) reports.push({ label: `NASA Science in ${name} (PDF)`, href: impactReportUrl(state, undefined, undefined, congress) });
    if (!stateRows || (num && num !== '00' && !districtRows)) notes.push({ text: COPY.scienceFailed, link: null, retry: 'science' });

    return { place: placeName(state, district), rows: rows.map(({ named, ...r }) => r), reports, notes };
}

function memberRow(r, sentiment) {
    const name = [r.first, r.last].filter(Boolean).join(' ');
    if (!name) return { ...seatRow(r.chamber), note: r.note || COPY.seatNotListed };
    const title = r.chamber === 'senate' ? 'Senator' : (DELEGATE_TITLE[String(r.state).toUpperCase()] ?? 'Representative');
    return {
        label: `${title} ${name}`,
        party: PARTIES[r.party] ?? null,
        // 'unverified' is a staff QA marker on the 2026 Senate seats, not something to show raw.
        note: String(r.note ?? '').trim().toLowerCase() === 'unverified' ? COPY.unverifiedSeat : r.note || null,
        sentiment: sentiment ? sentimentLink(r, sentiment, title) : null,
        named: true
    };
}

const seatRow = (chamber) => ({
    label: chamber === 'senate' ? 'Senate seat' : 'House seat',
    party: null,
    note: COPY.seatNotListed,
    sentiment: null,
    named: false
});

const MEMBER_ID_PREFIX = /^(rep-[a-z]{2}-\d{2}-|sen-[a-z]{2}-)/;

/** Link only when exactly one report has this chamber, state and last-name slug. */
function sentimentLink(r, entries, title) {
    const want = slug(r.last);
    const state = String(r.state).toUpperCase();
    const hits = entries.filter(
        (e) => e.chamber === r.chamber && e.state === state && slug(String(e.member_id ?? '').replace(MEMBER_ID_PREFIX, '')) === want
    );
    if (!want || hits.length !== 1 || !hits[0].public_filename) return null;
    const m = /^(\d{4})-(\d{2})/.exec(hits[0].updated_at ?? '');
    return {
        label: `Background on ${title} ${r.last}${m ? ` (${MONTHS[Number(m[2]) - 1]} ${m[1]})` : ''}`,
        href: `../sentiment/${encodeURIComponent(hits[0].public_filename)}`
    };
}

// ---- info sections and page order ----

export function infoView(info, phase) {
    const used = new Set(RESERVED);
    const byKey = new Map();
    for (const r of info ?? []) {
        if (isSchedules(r)) continue;
        const key = slug(r.section) || 'section';
        if (!byKey.has(key)) {
            let id = key;
            for (let n = 2; used.has(id); n++) id = `${key}-${n}`;
            used.add(id);
            byKey.set(key, { id, label: r.section, zone: SECTIONS.get(key)?.zone ?? 'resources', rows: [] });
        }
        const href = safeHref(r.linkUrl);
        // No link label: the title is the link, else the section name.
        const label = r.linkLabel || r.title || r.section;
        byKey.get(key).rows.push({
            title: r.title || null,
            bodyMarkdown: r.body,
            link: href ? { label, href } : null,
            linkOnTitle: Boolean(href && r.title && label === r.title)
        });
    }
    // Stable: the section that leads in this phase first, the rest in sheet order.
    const leads = (key) => (SECTIONS.get(key)?.leads === phase ? 1 : 0);
    return [...byKey].sort(([a], [b]) => leads(b) - leads(a)).map(([, section]) => section);
}

/**
 * Info sections split by page zone, each in infoView order: { logistics: Section[], resources: Section[] }.
 * Logistics is the "Need to know" group under the agenda (After the event leads it after the event);
 * on the Day of Action The Ask leads the resources.
 */
export function zones(info, phase) {
    const sections = infoView(info, phase);
    return { logistics: sections.filter((s) => s.zone === 'logistics'), resources: sections.filter((s) => s.zone === 'resources') };
}

/**
 * The jump-nav entries, in page order: [{ id, label, count, countLabel }]. The logistics zone is "Today"
 * on In-person training day and the Day of Action, "Agenda" otherwise; Updates carries the number of
 * unseen updates (count 0 and countLabel null when there are none).
 */
export function jumpNav(phase = null, newCount = 0) {
    return ZONES.map((id) => {
        const label = id === 'logistics' ? zoneTitle(phase) : COPY.zones[id];
        const n = id === 'updates' ? newCount : 0;
        return { id, label, count: n, countLabel: n ? `${n} new` : null };
    });
}

/** Heading of the logistics zone, the same words as its jump-nav entry. */
export const zoneTitle = (phase) => (phase === 'training' || phase === 'event' ? COPY.zones.today : COPY.zones.logistics);

export function greeting(people) {
    const names = [...new Set((people ?? []).map((p) => p.firstName).filter(Boolean))];
    return names.length ? `Welcome, ${joinNames(names)}.` : 'Welcome.';
}
