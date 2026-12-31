/**
 * Day of Action dashboard page.
 *
 * Owns the DOM; views.js decides what the page says. Every element is built
 * with createElement/textContent. Staff Markdown (fields ending in Markdown)
 * goes through marked, then DOMPurify with a short allow-list, and is the only
 * HTML that reaches the page.
 *
 * Saved on the device under `doa:<event>`, to stay signed in between visits:
 * the derived credentials and the update ids already shown. Never the email
 * address or any of the data.
 */

import { marked } from '../vendor/marked.esm.js';
import DOMPurify from '../vendor/purify.es.mjs';
import { VERSION, deriveCredentials, unlock, toBase64, fromBase64 } from './vault.js';
import * as V from './views.js';
import { fetchJSON, fetchText, parseCSV, escapeHtml, scienceCsvUrl } from '../../shared/js/utils.js';
import { DATA_URLS } from '../../shared/js/constants.js';

const URLS = { event: 'event.json', data: 'data.json', members: 'members.csv' };
const PREFIX = 'doa:';
const { COPY, PAGE_IDS, SAFE_HREF } = V;

const $ = (id) => document.getElementById(`doa-${id}`);

// ---- Markdown: marked → DOMPurify, nothing else ----

const PURIFY = {
    ALLOWED_TAGS: ['p', 'br', 'strong', 'b', 'em', 'i', 'ul', 'ol', 'li', 'a', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'code'],
    ALLOWED_ATTR: ['href'],
    ALLOWED_URI_REGEXP: SAFE_HREF,
    RETURN_DOM_FRAGMENT: true
};

// Level a staff "# Heading" becomes: one below the heading of the block it sits in (set by markdown()).
let headingBase = 4;

marked.use({
    gfm: true,
    breaks: true,
    renderer: {
        // Raw HTML in a cell is shown as text, never parsed as markup.
        html: ({ text }) => escapeHtml(text),
        image: ({ text }) => escapeHtml(text),
        heading({ tokens, depth }) {
            const n = Math.min(headingBase + depth - 1, 6);
            return `<h${n}>${this.parser.parseInline(tokens)}</h${n}>\n`;
        }
    }
});

/** Web links open in a new tab, without the page's reference: staff Markdown links and linkEl alike. */
const isExternal = (href) => /^https?:/i.test(href);
function openInNewTab(a) {
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
}

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.nodeName !== 'A') return;
    const href = node.getAttribute('href') ?? '';
    if (!SAFE_HREF.test(href)) node.removeAttribute('href');
    else if (isExternal(href)) openInNewTab(node);
});

// Rendered Markdown by level, class and text: content changes only with data.json, and every redraw
// would otherwise parse and sanitise it all again. Holds decrypted text, so forget() clears it.
const mdCache = new Map();

/** `level`: the heading level a staff "# Heading" becomes. */
function markdown(text, cls, level) {
    const cacheKey = `${level}|${cls}|${text}`;
    const cached = mdCache.get(cacheKey);
    if (cached) return cached.cloneNode(true);
    const box = el('div', cls);
    try {
        // An engine DOMPurify cannot protect gets plain text, not unsanitised HTML.
        if (!DOMPurify.isSupported) throw new Error('unsupported');
        headingBase = level;
        const frag = DOMPurify.sanitize(marked.parse(String(text ?? '')), PURIFY);
        // A link whose href was refused becomes plain text rather than a dead link.
        frag.querySelectorAll('a:not([href])').forEach((a) => a.replaceWith(...a.childNodes));
        frag.querySelectorAll('a[target="_blank"]').forEach((a) => a.append(sr(` ${COPY.newTab}`)));
        box.append(frag);
    } catch {
        box.append(el('p', null, String(text ?? '')));
    }
    mdCache.set(cacheKey, box);
    return box.cloneNode(true);
}

// ---- small DOM helpers ----

function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
}

/** A link with a stable key (for focus after a redraw); a new tab is announced, and marked on buttons. */
function linkEl({ label, href }, cls) {
    const a = el('a', cls, label);
    a.href = href;
    a.dataset.key = `${href} ${label}`;
    if (isExternal(href)) {
        openInNewTab(a);
        if (cls?.split(' ').includes('btn')) {
            const cue = el('span', 'doa-ext', '↗');
            cue.setAttribute('aria-hidden', 'true');
            a.append(cue);
        }
        a.append(sr(` ${COPY.newTab}`));
    }
    return a;
}

/** views.js Line: text, then its link, then a Retry button for its source. */
function lineEl(line, cls = 'doa-line') {
    const p = el('p', cls, line.text);
    if (line.link) p.append(' ', linkEl(line.link));
    if (line.retry) p.append(' ', retryButton(line.retry));
    return p;
}

/** A title, as its link when it has one (the link's label is the title). */
function titleEl(tag, cls, title, link) {
    const e = el(tag, cls, link ? null : title);
    if (link) e.append(linkEl(link));
    return e;
}

/** A link on its own line; with a class it looks like a button. */
function actionLink(link, cls) {
    const p = el('p', 'doa-action');
    p.append(linkEl(link, cls));
    return p;
}

function linkList(links) {
    const ul = el('ul', 'doa-links');
    for (const l of links) {
        const li = el('li');
        li.append(linkEl(l));
        ul.append(li);
    }
    return ul;
}

function details(key, label, children) {
    const d = el('details', 'doa-fold');
    d.dataset.key = key;
    const summary = el('summary', null, label);
    summary.dataset.key = `fold ${key}`;
    d.append(summary, ...children);
    return d;
}

/** An update's badge, by key of COPY.badges. */
function badge(kind) {
    return el('span', `doa-badge doa-badge--${kind}`, COPY.badges[kind]);
}

/** A heading that a jump or a Retry can move focus to. */
function heading(level, text, id, cls) {
    const h = el(`h${level}`, cls, text);
    if (id) h.id = id;
    h.tabIndex = -1;
    return h;
}

const sr = (text) => el('span', 'sr-only', text);

const SECONDARY = 'btn btn-secondary doa-btn';

/** The event line as a button: what it is on one line, the number on the next, so neither wraps mid-way. */
function phoneButton(phone) {
    const p = actionLink(phone, 'btn doa-btn doa-btn-light doa-phone');
    p.firstChild.append(el('span', 'doa-phone-number', phone.number));
    return p;
}

// ---- redraws that keep focus: compare, then replace only what changed ----

const FOCUSABLE = 'a[href], button, summary, input, [tabindex]';

/** A stable key for an element: its id, its data-key, or (staff links) what it is, where it goes and what it says. */
function keyOf(e) {
    if (e.id) return `#${e.id}`;
    if (e.dataset.key) return e.dataset.key;
    return `${e.tagName} ${e.getAttribute('href') ?? ''} ${e.textContent.trim()}`;
}

/** Which element inside `root` has focus, by key and position among elements with that key; null if none. */
function focusKey(root) {
    const a = document.activeElement;
    if (!a || a === root || !root.contains(a)) return null;
    const key = keyOf(a);
    return { key, n: [...root.querySelectorAll(FOCUSABLE)].filter((e) => keyOf(e) === key).indexOf(a) };
}

function restoreFocus(root, f) {
    if (!f) return;
    const hits = [...root.querySelectorAll(FOCUSABLE)].filter((e) => keyOf(e) === f.key);
    (hits[f.n] ?? hits[0])?.focus({ preventScroll: true });
}

// The track's one-time slide-in class is not a change worth a redraw.
const INTRO = / doa-track--intro/g;

/**
 * Build `node`'s contents afresh with `build(into)` and put them in only if they differ from what is
 * there (same open folds), keeping focus on the same element by key. → true when the DOM was replaced.
 */
function swap(node, build) {
    const fresh = node.cloneNode(false);
    build(fresh);
    reopenFolds(openFolds(), fresh);
    if (fresh.className === node.className && fresh.innerHTML.replace(INTRO, '') === node.innerHTML.replace(INTRO, '')) return false;
    const f = focusKey(node);
    node.className = fresh.className;
    node.replaceChildren(...fresh.childNodes);
    restoreFocus(node, f);
    return true;
}

/** The section id in a fragment (the URL's by default), or '' (a malformed one such as "#%" must not break anything). */
function hashId(hash = location.hash) {
    try {
        return decodeURIComponent(hash.slice(1));
    } catch {
        return '';
    }
}

const logError = (e) => console.error(e);

// ---- state ----

const S = {
    event: null, // parsed event.json
    data: null, // text of the last data.json that was good and, for someone signed in, unlocked
    creds: null, // { seed, key } bytes
    saved: null, // { seed, key, seen } as in localStorage for this event (seed and key in base64)
    unlocked: null, // { record, content }
    session: 0, // bumped whenever the unlocked person changes or is cleared; async work started under another session is dropped
    sources: {},
    seen: [], // update ids seen before this visit: any other is marked new until reload
    refreshing: null,
    retrying: false,
    closed: false,
    landTarget: null, // the #section an incoming link asked for, held in view while data loads
    trackShown: false // the today marker slides into place only the first time the band is drawn
};

// ---- storage (every access guarded: private mode and blocked storage throw) ----

const storeKey = () => PREFIX + S.event.event;

/** Take up the sign-in saved for this event. → false when there is none, or it is unreadable. */
function restoreSignIn() {
    try {
        const { seed, key, seen } = JSON.parse(localStorage.getItem(storeKey()));
        if (!seed || !key) return false;
        S.creds = { seed: fromBase64(seed), key: fromBase64(key) };
        S.seen = Array.isArray(seen) ? seen : [];
        S.saved = { seed, key, seen: S.seen };
    } catch {
        return false;
    }
    // Entries from earlier versions of the page also held the data; writing back only these fields removes it.
    persist();
    return true;
}

function persist() {
    try {
        localStorage.setItem(storeKey(), JSON.stringify(S.saved));
    } catch {
        /* full or blocked: the page still works, it just won't remember */
    }
}

function forget() {
    try {
        localStorage.removeItem(storeKey());
    } catch {
        /* nothing to clear */
    }
    S.saved = null;
    S.creds = null;
    S.unlocked = null;
    S.session++;
    mdCache.clear();
}

function dropOtherEvents() {
    try {
        const others = Object.keys(localStorage).filter((k) => k.startsWith(PREFIX) && k !== storeKey());
        others.forEach((k) => localStorage.removeItem(k));
    } catch {
        /* nothing to clear */
    }
}

// ---- fetching ----

async function getFresh(url) {
    // Revalidate with the server every time; GitHub Pages otherwise serves a 10-minute-old copy.
    const r = await fetch(url, { cache: 'no-cache' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.text();
}

function parseData(text) {
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object') throw new Error('bad data');
    return data;
}

const LOADERS = {
    members: async () => parseCSV(await fetchText(URLS.members)),
    science: async () => {
        const meta = await fetchJSON(DATA_URLS.scienceMetadata).catch(() => null);
        const congress = meta?.congress ?? null;
        const [d, s] = await Promise.all([
            fetchText(scienceCsvUrl(DATA_URLS.scienceDistrict, congress)),
            fetchText(scienceCsvUrl(DATA_URLS.scienceState, congress))
        ]);
        return { districtRows: parseCSV(d), stateRows: parseCSV(s), congress };
    }
};

function load(name) {
    // Only the latest attempt for a source may write its result (a Retry can overlap a slow first load).
    const attempt = { status: 'loading', value: null };
    S.sources[name] = attempt;
    const settle = (status, value) => {
        if (S.sources[name] !== attempt) return;
        S.sources[name] = { status, value };
        rebuildDelegation();
    };
    return LOADERS[name]()
        .then(
            (value) => settle('ok', value),
            () => settle('failed', null)
        )
        .catch(logError);
}

function ensureSources() {
    for (const name of Object.keys(LOADERS)) if (!S.sources[name]) load(name);
}

function retryButton(name) {
    const b = el('button', `${SECONDARY} doa-btn-small`, COPY.retry);
    b.append(sr(` ${COPY.retryLabels[name]}`));
    b.type = 'button';
    b.addEventListener('click', async () => {
        const p = load(name);
        rebuildDelegation();
        await p;
        document.getElementById('delegation-heading')?.focus();
    });
    return b;
}

// ---- page states ----

function fillCopy() {
    $('unlock-heading').textContent = COPY.formHeading;
    $('email-label').textContent = COPY.emailLabel;
    $('closed-heading').textContent = COPY.closedHeading;
    $('load-retry').textContent = COPY.retry;
    $('sign-out').textContent = COPY.signOut;
    resetButton();
}

function show(which) {
    for (const name of ['booting', 'unlock', 'closed', 'load-error', 'dashboard']) $(name).hidden = name !== which;
    const on = which === 'dashboard';
    if (!on) {
        // Leaving the dashboard: drop the personal details from the DOM, not just from view.
        $('dashboard').replaceChildren();
        $('band-body').replaceChildren();
        $('latest').replaceChildren();
        $('greeting').textContent = '';
        $('notice').replaceChildren();
    }
    $('band').classList.toggle('doa-band--dashboard', on);
    $('footer').hidden = !on;
}

/** Dashboard content lives in two places: the band at the top and the zones below it. */
const inPage = (node) => Boolean(node) && ($('dashboard').contains(node) || $('band-body').contains(node));

/** A newer data.json format than this page reads: say so, with a Reload button. */
function reloadNotice() {
    const b = el('button', SECONDARY, COPY.reloadButton);
    b.type = 'button';
    b.addEventListener('click', () => location.reload());
    const box = el('div', 'doa-notice');
    box.append(el('p', null, COPY.reload), b);
    $('booting').hidden = true;
    $('notice').replaceChildren(box);
}

/** The text that depends only on event.json, filled once. */
function applyEvent() {
    if (S.event.title) {
        $('title').textContent = S.event.title;
        document.title = `${S.event.title} - The Planetary Society`;
    }
    const text = V.closedText(S.event);
    $('closed-text').textContent = text ?? '';
    $('closed-text').hidden = !text;
    for (const id of ['closed-contact', 'footer-contact']) $(id).replaceChildren(lineEl(V.contactLine(V.contactEmail(S.event))));
    setContact(null);
}

/** The header link: "Call event line" on the two event days when there is a phone, else email. */
function setContact(card) {
    const c = V.headerContact(card, V.contactEmail(S.event));
    const a = $('nav-contact');
    a.href = c.href;
    a.textContent = c.label;
    a.hidden = false;
}

/** The email field's error state: the message above it describes it while it is marked invalid. */
function setInvalid(on) {
    const input = $('email');
    if (on) {
        input.setAttribute('aria-invalid', 'true');
        input.setAttribute('aria-describedby', 'doa-unlock-message');
    } else {
        input.removeAttribute('aria-invalid');
        input.removeAttribute('aria-describedby');
    }
}

function showForm() {
    resetButton();
    show('unlock');
    return $('email');
}

/** The Open button ready to use again, and its screen-reader "Checking…" cleared. */
function resetButton() {
    const b = $('unlock-button');
    b.disabled = false;
    b.textContent = COPY.unlockButton;
    $('unlock-status').textContent = '';
}

function showClosed() {
    S.closed = true;
    forget();
    setContact(null);
    show('closed');
}

/** Announced once: as an alert when it appears, or by focus after a Retry (not both). */
function showLoadError(focus = S.retrying) {
    const p = $('load-error-text');
    if (focus) p.removeAttribute('role');
    else p.setAttribute('role', 'alert');
    p.textContent = '';
    show('load-error');
    p.textContent = COPY.loadFailed;
    if (focus) p.focus();
}

/** Start-up or a refresh threw: never leave the visitor on the loading skeleton. */
function onFailure(e) {
    logError(e);
    // Once something good is on screen it stays; the next refresh tries again.
    if (!S.closed && (!S.data || !$('booting').hidden)) showLoadError();
}

// ---- the dashboard ----

function ctx() {
    const { record, content } = S.unlocked;
    return { content, people: record.people ?? [], now: new Date(), tz: S.event.timeZone };
}

/** A page zone: a region named by its heading (`labelledBy` when the heading sits inside a block of the zone). */
function zone(id, title, labelledBy = `${id}-heading`) {
    const s = el('section', `doa-zone doa-zone--${id}`);
    s.id = id;
    s.setAttribute('aria-labelledby', labelledBy);
    if (title) s.append(heading(2, title, `${id}-heading`, 'doa-zone-title'));
    return s;
}

/** A band heading such as "Next", read as "Next on the agenda". */
function agendaHeading(text, cls) {
    const h = heading(2, text, null, cls);
    h.append(sr(COPY.onTheAgenda));
    return h;
}

// ---- the band: countdown or headline, key dates, what is next ----

function buildNow(s, v) {
    const lead = el('div', 'doa-band-lead');
    if (v.line) lead.append(el('p', 'doa-phase doa-phase--count', v.line));
    if (v.bannerMarkdown && !v.bannerSmall) lead.append(markdown(v.bannerMarkdown, 'doa-prose doa-phase doa-phase--banner', 2));
    if (v.emptyText) lead.append(el('p', 'doa-phase doa-phase--quiet', v.emptyText));
    if (v.bannerMarkdown && v.bannerSmall) lead.append(markdown(v.bannerMarkdown, 'doa-prose doa-band-note', 3));
    if (v.beforeYouGo) lead.append(beforeEl(v.beforeYouGo));
    s.append(lead);

    if (v.track) s.append(trackEl(v.track));

    const side = el('div', 'doa-band-side');
    // Day of Action: what is on now and next, beside the headline on wide screens and under it on a phone.
    if (v.todayEmptyText) side.append(el('p', 'doa-band-step', v.todayEmptyText));
    else if (v.todayRows) side.append(todayEl(v.todayRows));
    if (v.item) {
        const box = el('div', `doa-next doa-next--${v.item.status === 'now' ? 'now' : 'next'}`);
        box.append(agendaHeading(v.itemHeading, 'doa-next-label'), titleEl('p', 'doa-next-title', v.item.title, v.item.link));
        if (v.itemWhen) box.append(el('p', 'doa-next-meta', v.itemWhen));
        if (v.item.location) box.append(el('p', 'doa-next-meta', v.item.location));
        side.append(box);
    }
    if (v.phone) side.append(phoneButton(v.phone));
    if (side.hasChildNodes()) s.append(side);
}

/** Day of Action: what is on now and what is next, one compact row each, with time and place. */
function todayEl(rows) {
    const box = el('div', 'doa-today');
    for (const r of rows) {
        const row = el('div', `doa-today-row${r.status === 'now' ? ' is-now' : ''}`);
        const body = el('div', 'doa-today-body');
        body.append(titleEl('p', 'doa-today-title', r.title, r.link));
        const meta = [r.when, r.location].filter(Boolean);
        if (meta.length) {
            const p = el('p', 'doa-today-meta');
            meta.forEach((m, i) => {
                if (i) {
                    const dot = el('span', 'doa-dot', ' · ');
                    dot.setAttribute('aria-hidden', 'true');
                    p.append(sr(', '), dot);
                }
                p.append(m);
            });
            body.append(p);
        }
        row.append(agendaHeading(r.heading, 'doa-today-label'), body);
        box.append(row);
    }
    return box;
}

/** "Before you go": the next few deadlines, each with its date and link. */
function beforeEl(b) {
    const box = el('div', 'doa-before');
    const ul = el('ul', 'doa-before-list');
    for (const item of b.items) {
        const li = el('li');
        li.append(el('span', 'doa-before-date', item.dateLabel), item.link ? linkEl(item.link) : el('span', null, item.title));
        ul.append(li);
    }
    box.append(heading(2, b.heading, null, 'doa-before-title'), ul);
    return box;
}

/** Key dates on one line. Stop positions are even (flex); only today's marker needs a position. */
function trackEl(t) {
    const box = el('div', 'doa-track');
    // CSSOM, not a style attribute: the page's CSP allows this.
    box.style.setProperty('--today', `${t.todayAt}%`);
    if (!S.trackShown) box.classList.add('doa-track--intro');
    S.trackShown = true;

    const rail = el('div', 'doa-track-rail');
    rail.setAttribute('aria-hidden', 'true');
    const marker = el('span', 'doa-track-today');
    if (t.todayAt <= 8) marker.classList.add('is-start');
    if (t.stops.some((x) => x.state === 'today')) marker.classList.add('is-on-stop');
    marker.append(el('span', 'doa-track-today-label', COPY.trackToday), el('span', 'doa-track-today-dot'));
    rail.append(el('span', 'doa-track-progress'), marker);

    const ol = el('ol', 'doa-track-stops');
    ol.setAttribute('aria-label', COPY.trackLabel);
    for (const stop of t.stops) {
        const li = el('li', `doa-stop is-${stop.state}`);
        const dot = el('span', 'doa-stop-dot');
        dot.setAttribute('aria-hidden', 'true');
        const date = el('span', 'doa-stop-date', stop.dateLabel);
        // The visible "Today" marker is decorative; say it in the list too.
        if (stop.state === 'today') date.prepend(sr(`${COPY.trackToday}, `));
        li.append(dot, date, el('span', 'doa-stop-title', stop.title));
        if (stop.state === 'done') li.append(sr(`, ${COPY.trackDone}`));
        ol.append(li);
    }
    box.append(rail, ol);
    return box;
}

/** The strip under the band: "2 new updates", linking to them. Nothing new, no strip. */
function renderLatest(link) {
    swap($('latest'), (box) => {
        if (!link) return;
        const p = el('p', 'doa-latest-inner');
        p.append(linkEl(link, 'doa-latest-link'));
        box.append(p);
    });
}

// ---- schedule zone: the meeting-schedule panel ----

/** The meeting-schedule panel, first in page order. */
function scheduleZone(v) {
    const s = zone(PAGE_IDS.schedule, null);
    const panel = el('div');
    panel.id = PAGE_IDS.panel;
    const p = v.portal;
    // Solid blue only when there is a schedule to open; otherwise a quieter panel with plain words.
    panel.className = p?.link ? 'doa-panel' : 'doa-panel doa-panel--quiet';
    panel.append(heading(2, p?.title || COPY.scheduleHeading, 'schedule-heading', 'doa-panel-title'));
    if (p?.link) panel.append(actionLink(p.link, 'btn doa-btn doa-panel-btn'));
    if (p?.explain) panel.append(el('p', 'doa-panel-note doa-panel-explain', p.explain));
    if (p?.opensText) panel.append(el('p', 'doa-panel-opens', p.opensText));
    if (p?.noteMarkdown) panel.append(markdown(p.noteMarkdown, 'doa-prose doa-panel-note', 3));
    if (v.scheduleLine) panel.append(lineEl(v.scheduleLine, 'doa-line doa-panel-note'));
    s.append(panel);
    return s;
}

// ---- updates zone ----

function updatesZone({ content }) {
    const s = zone(PAGE_IDS.updates, COPY.zones.updates);
    const v = V.updatesView(content.updates, S.seen);
    const card = (u) => {
        const a = el('article', 'doa-update');
        a.id = V.updateAnchor(u.id);
        const meta = el('p', 'doa-update-meta', u.dateLabel);
        if (u.pinned) meta.append(' ', badge('pinned'));
        if (u.isNew) meta.append(' ', badge('new'));
        a.append(meta, heading(3, u.title, null, 'doa-update-title'), markdown(u.bodyMarkdown, 'doa-prose', 4));
        return a;
    };
    s.append(...v.shown.map(card));
    if (v.earlier.length) s.append(details('updates-earlier', v.earlierLabel, v.earlier.map(card)));
    return s;
}

// ---- members zone: your members of Congress ----

function membersZone(c) {
    const s = zone(PAGE_IDS.members, null, 'delegation-heading');
    const members = el('div', 'doa-delegation');
    members.id = PAGE_IDS.delegation;
    buildDelegation(members, c);
    s.append(members);
    return s;
}

function buildDelegation(s, { people }) {
    const src = S.sources;
    const pending = Object.keys(LOADERS).some((n) => !src[n] || src[n].status === 'loading');
    s.append(heading(2, COPY.membersHeading, 'delegation-heading', 'doa-sub-title'));
    if (pending) {
        const sk = el('div');
        sk.setAttribute('aria-busy', 'true');
        sk.append(el('p', 'sr-only', COPY.membersLoading), el('div', 'doa-skel'));
        s.append(sk);
    } else {
        const view = V.delegationView(people, { members: src.members.value, ...src.science.value });
        for (const g of view.groups) {
            const box = el('div', 'doa-place-group');
            if (g.heading) box.append(el('h3', 'doa-place-title', g.heading));
            if (g.place) box.append(el(g.heading ? 'p' : 'h3', g.heading ? 'doa-place' : 'doa-place-title', g.place));
            if (g.rows.length) {
                const ul = el('ul', 'doa-members');
                for (const r of g.rows) {
                    const li = el('li');
                    const name = el('p', 'doa-member', r.label);
                    if (r.party) name.append(el('span', 'doa-party', ` (${r.party})`));
                    li.append(name);
                    if (r.note) li.append(el('p', 'doa-meta', r.note));
                    ul.append(li);
                }
                box.append(ul);
            }
            if (g.reports.length) box.append(linkList(g.reports));
            g.notes.forEach((n) => box.append(lineEl(n)));
            s.append(box);
        }
    }
}

// ---- resources zone ----

/** One staff section ("Prepare", "Event information"…): a row per resource, its title the link once there is one. */
function infoGroup(info) {
    const g = el('div', 'doa-group');
    g.id = info.id;
    g.append(heading(3, info.label, null, 'doa-group-title'));
    for (const r of info.rows) {
        const row = el('div', 'doa-row');
        // A link labelled with the row's own title is the title, not a second line saying the same.
        if (r.title) row.append(titleEl('h4', 'doa-row-title', r.title, r.linkOnTitle ? r.link : null));
        if (r.bodyMarkdown) row.append(markdown(r.bodyMarkdown, 'doa-prose', 5));
        if (r.link && !r.linkOnTitle) row.append(actionLink(r.link, 'doa-row-link'));
        g.append(row);
    }
    return g;
}

function resourcesZone(groups) {
    const s = zone(PAGE_IDS.resources, COPY.zones.resources);
    const grid = el('div', 'doa-resource-grid');
    grid.append(...groups.map(infoGroup));
    s.append(grid);
    return s;
}

/** Members of Congress, redrawn on their own when a source loads or is retried. */
function rebuildDelegation() {
    const s = document.getElementById(PAGE_IDS.delegation);
    if (!S.unlocked || !inPage(s)) return;
    const c = ctx();
    if (swap(s, (box) => buildDelegation(box, c)) && S.landTarget?.isConnected) S.landTarget.scrollIntoView();
}

const openFolds = () => new Set([...document.querySelectorAll('details[open]')].map((d) => d.dataset.key));
const reopenFolds = (keys, root) => root.querySelectorAll('details').forEach((d) => keys.has(d.dataset.key) && (d.open = true));

/**
 * Draw the dashboard, or bring it up to date. Called on unlock, on new data, and whenever the visitor
 * comes back to the tab; each part is rebuilt and put in only if it changed, so focus and scroll stay put.
 */
function renderDashboard({ landing = false, focusTitle = false } = {}) {
    // One clock reading for the whole render, so no two parts disagree at a minute boundary.
    const c = ctx();
    const { content, people } = c;
    const card = V.nowCard(content, c.now, c.tz);
    const { phase } = card;
    if (phase === 'closed') return showClosed();

    const groups = V.infoView(content.info);
    swap($('band-body'), (box) => {
        const band = el('div', 'doa-now');
        band.id = PAGE_IDS.band;
        buildNow(band, card);
        box.append(band);
    });
    $('band').dataset.phase = phase;
    // Page order (the phone's); wide screens put everything but the resources in a right-hand column.
    swap($('dashboard'), (d) => {
        d.append(scheduleZone(card));
        if (groups.length) d.append(resourcesZone(groups));
        d.append(membersZone(c));
        if (content.updates?.length) d.append(updatesZone(c));
    });
    renderLatest(V.newUpdates(content.updates, S.seen));

    $('greeting').textContent = V.greeting(people);
    setContact(card);
    show('dashboard');
    // Everything just drawn has now been shown once (written only when that list changes).
    const ids = (content.updates ?? []).map((u) => u.id);
    if (ids.join('\n') !== S.saved.seen.join('\n')) {
        S.saved.seen = ids;
        persist();
    }

    if (landing) land(focusTitle);
}

/** Focus a jump target's heading (the page title for the band), without scrolling again. */
function focusSection(target) {
    const own = '[tabindex="-1"]';
    const h = target.id === PAGE_IDS.band ? $('title') : target.matches(own) ? target : target.querySelector(own);
    h?.focus({ preventScroll: true });
}

/** Open the fold an in-page target sits in, so the jump lands on something visible. */
function unfold(target) {
    const d = target.closest('details');
    if (d && !d.open) d.open = true;
}

/** An email link's #section only exists after unlocking, so jump there now; else focus the heading on unlock. */
function land(focusTitle) {
    const id = hashId();
    const target = id && document.getElementById(id);
    if (inPage(target)) {
        S.landTarget = target;
        unfold(target);
        const go = () => {
            target.scrollIntoView();
            focusSection(target);
        };
        go();
        // The browser runs its own #fragment step when the page finishes loading, which drops focus; land again after it.
        if (document.readyState !== 'complete') addEventListener('load', () => setTimeout(go), { once: true });
        // Sections above may still grow as their data arrives; hold the target until the visitor scrolls.
        const release = () => (S.landTarget = null);
        ['wheel', 'touchstart', 'keydown', 'mousedown'].forEach((t) => addEventListener(t, release, { once: true, passive: true }));
    } else if (focusTitle) {
        $('title').focus();
    }
}

// ---- unlock ----

async function onSubmit(e) {
    e.preventDefault();
    const input = $('email');
    const button = $('unlock-button');
    const typed = input.value;
    if (button.disabled) return;

    $('unlock-message').replaceChildren();
    if (!typed.trim()) return notFound(typed);

    button.disabled = true;
    button.textContent = COPY.checking;
    $('unlock-status').textContent = COPY.checking;
    ensureSources();
    try {
        // A form left open across a refresh may have either a new grant or a revocation.
        await S.refreshing;
        if (S.closed) return;
        const [creds, text] = await Promise.all([deriveCredentials(typed, S.event), getFresh(URLS.data)]);
        const data = parseData(text);
        if (data.v !== VERSION) return reloadNotice();
        if (data.closed) return showClosed();
        const result = await unlock(data, creds);
        if (!result) return notFound(typed);

        S.session++;
        S.data = text;
        S.creds = creds;
        S.unlocked = result;
        // A first unlock shows nothing as "new"; the marks are for what arrives between visits.
        S.seen = (result.content.updates ?? []).map((u) => u.id);
        S.saved = { seed: toBase64(creds.seed), key: toBase64(creds.key), seen: S.seen };
        persist();
        input.value = '';
        setInvalid(false);
        renderDashboard({ landing: true, focusTitle: true });
    } catch {
        showLoadError(true);
    } finally {
        resetButton();
    }
}

function notFound(typed) {
    const input = $('email');
    const v = V.notFoundView(typed, S.event);
    const box = el('div', 'doa-notice doa-notice--warn');
    box.append(lineEl(v, null));
    // An alert, above the field so the phone keyboard does not cover it; focus stays in the field to try again.
    $('unlock-message').replaceChildren(box);
    setInvalid(true);
    input.focus();
}

function signOut() {
    forget();
    $('unlock-message').replaceChildren();
    const input = showForm();
    input.value = '';
    setInvalid(false);
    setContact(null);
    input.focus();
}

// ---- refresh: at start-up, every few minutes, and on return to the tab ----

/** Fetch data.json (or take start-up's request for it) and bring the page up to date; opens the dashboard for a returning visitor. */
function refresh(promise) {
    // The tab can regain focus before event.json has loaded.
    if (!S.event) return;
    if (S.refreshing) return S.refreshing;
    if (!$('unlock').hidden && $('unlock-button').disabled) return;
    S.refreshing = (async () => {
        const text = await (promise ?? getFresh(URLS.data));
        const data = parseData(text);
        if (data.v !== VERSION) return reloadNotice();
        if (data.closed) return showClosed();
        $('notice').replaceChildren();
        if (S.unlocked && text === S.data) return renderDashboard();

        // Sign-out, a closed file or another unlock during the await below: its answer no longer applies.
        const session = S.session;
        const result = S.creds && (await unlock(data, S.creds));
        if (session !== S.session) return;
        // Only now: if the unlock throws, the next refresh must not take this text as already applied.
        S.data = text;
        if (!S.creds) return;
        // Cancelled, or a new event: quietly back to the form.
        if (!result) return signOut();
        const landing = !S.unlocked;
        S.unlocked = result;
        renderDashboard({ landing, focusTitle: S.retrying });
    })()
        .catch(onFailure)
        .finally(() => (S.refreshing = null));
    return S.refreshing;
}

// ---- start ----

async function start() {
    const dataP = getFresh(URLS.data);
    dataP.catch(() => {}); // refresh() handles a failure, but is never reached when event.json fails too
    if (!S.event) {
        S.event = JSON.parse(await getFresh(URLS.event)); // a failure goes to onFailure
        applyEvent();
        dropOtherEvents();
    }
    // No await from here to refresh(): one started in between would not see the saved sign-in.
    if (restoreSignIn()) {
        ensureSources();
    } else {
        forget();
        showForm();
    }
    await refresh(dataP);
}

async function retryStart() {
    show('booting');
    S.retrying = true;
    await start().catch(onFailure);
    S.retrying = false;
    if (!$('unlock').hidden) $('email').focus();
}

function init() {
    fillCopy();
    $('form').addEventListener('submit', onSubmit);
    $('email').addEventListener('input', () => setInvalid(false));
    $('sign-out').addEventListener('click', signOut);
    $('load-retry').addEventListener('click', retryStart);

    // In-page links (the new-updates strip, staff #links):
    // open a folded target first, then the browser scrolls; move focus too.
    document.addEventListener('click', (e) => {
        const a = e.target.closest?.('a[href^="#"]');
        if (!a) return;
        const id = hashId(a.hash);
        const target = id && document.getElementById(id);
        if (!inPage(target)) return;
        unfold(target);
        setTimeout(() => focusSection(target));
    });

    // Coming back to the tab fires both visibilitychange and focus: one redraw and one refresh for the pair.
    let backFrame = 0;
    const back = () => {
        if (!backFrame) {
            backFrame = requestAnimationFrame(() => {
                backFrame = 0;
                // The time-dependent parts first; they need no network.
                if (S.unlocked) renderDashboard();
                refresh();
            });
        }
    };
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && back());
    window.addEventListener('focus', back);
    setInterval(() => {
        if (S.unlocked && document.visibilityState === 'visible') refresh();
    }, 5 * 60 * 1000);

    // Print everything, folded or not.
    let folded = [];
    window.addEventListener('beforeprint', () => {
        folded = [...document.querySelectorAll('details:not([open])')];
        folded.forEach((d) => (d.open = true));
    });
    window.addEventListener('afterprint', () => folded.forEach((d) => (d.open = false)));

    start().catch(onFailure);
}

init();
