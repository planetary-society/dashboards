/**
 * Day of Action dashboard page.
 *
 * Owns the DOM; views.js decides what the page says. Every element is built
 * with createElement/textContent. Staff Markdown (fields ending in Markdown)
 * goes through marked, then DOMPurify with a short allow-list, and is the only
 * HTML that reaches the page.
 *
 * Saved on the device under `doa:<event>`: the derived credentials, the last
 * data.json text, when it was fetched, and the update ids already shown. Never
 * the email address.
 */

import { marked } from '../vendor/marked.esm.js';
import DOMPurify from '../vendor/purify.es.mjs';
import { VERSION, deriveCredentials, unlock, toBase64, fromBase64 } from './vault.js';
import * as V from './views.js';
import { registerWorker, forgetOffline } from './offline.js';
import { fetchJSON, fetchText, parseCSV, escapeHtml, scienceCsvUrl } from '../../shared/js/utils.js';
import { DATA_URLS } from '../../shared/js/constants.js';

const URLS = { event: 'event.json', data: 'data.json', members: 'members.csv' };
const PREFIX = 'doa:';
const { COPY, PAGE_IDS } = V;

const $ = (id) => document.getElementById(`doa-${id}`);

// ---- Markdown: marked → DOMPurify, nothing else ----

const SAFE_HREF = /^(?:https?:|mailto:|tel:|#)/i;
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

/** A badge of `kind` (a key of COPY.badges); `text` when the view model already says it. */
function badge(kind, text = COPY.badges[kind]) {
    return el('span', `doa-badge doa-badge--${kind}`, text);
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
// Logistics links are buttons; resource links are quiet text links.
const OUTLINE = 'btn doa-btn doa-btn-outline';
const ON_DARK = 'btn doa-btn doa-btn-light';

/**
 * The event line as a button: what it is on one line, the number on the next, so neither wraps mid-way.
 * Hidden at phone width when the bottom bar carries its own call button.
 */
function phoneButton(phone) {
    const p = el('p', 'doa-action doa-band-phone');
    const a = el('a', `${ON_DARK} doa-phone`);
    a.href = phone.href;
    a.dataset.key = `phone ${phone.href}`;
    a.append(el('span', null, phone.label), el('span', 'doa-phone-number', phone.number));
    p.append(a);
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
    event: null, // parsed event.json (or the saved copy when offline)
    eventP: null,
    dataP: null,
    data: null, // parsed data.json last fetched
    dataText: null,
    creds: null, // { seed, key } bytes
    saved: null, // what is in localStorage for this event
    unlocked: null, // { record, content }
    session: 0, // bumped whenever the unlocked person changes or is cleared; async work started under another session is dropped
    sources: {},
    sessionNew: new Set(), // updates that were new when first shown in this visit keep their mark until reload
    refreshing: null,
    retrying: false,
    closed: false,
    landTarget: null, // the #section an incoming link asked for, held in view while data loads
    landed: false,
    trackShown: false, // the today marker slides into place only the first time the band is drawn
    observers: [],
    navUpdate: null // marks the zone being read in the jump nav (set by watchNav)
};

// ---- storage (every access guarded: private mode and blocked storage throw) ----

const storeKey = (ev) => PREFIX + ev.event;

/** Every usable saved copy, newest first. */
function savedEntries() {
    const out = [];
    try {
        for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (!k?.startsWith(PREFIX)) continue;
            try {
                const v = JSON.parse(localStorage.getItem(k));
                if (v?.event?.event && v.seed && v.key && v.data) out.push(v);
            } catch {
                /* unreadable entry: ignored */
            }
        }
    } catch {
        /* storage unavailable */
    }
    return out.sort((a, b) => String(b.savedAt).localeCompare(String(a.savedAt)));
}

function persist() {
    if (!S.saved || !S.event) return;
    try {
        localStorage.setItem(storeKey(S.event), JSON.stringify(S.saved));
    } catch {
        /* full or blocked: the page still works, it just won't remember */
    }
}

function forget(ev = S.event) {
    try {
        if (ev) localStorage.removeItem(storeKey(ev));
    } catch {
        /* nothing to clear */
    }
    S.saved = null;
    S.creds = null;
    S.unlocked = null;
    S.session++;
    mdCache.clear();
}

function dropOtherEvents(current) {
    try {
        const stale = [];
        for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k?.startsWith(PREFIX) && k !== storeKey(current)) stale.push(k);
        }
        stale.forEach((k) => localStorage.removeItem(k));
    } catch {
        /* nothing to clear */
    }
}

// ---- fetching ----

async function getFresh(url, as) {
    // Revalidate with the server every time; GitHub Pages otherwise serves a 10-minute-old copy.
    const r = await fetch(url, { cache: 'no-cache' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return as === 'json' ? r.json() : r.text();
}

function parseData(text) {
    const data = JSON.parse(text);
    if (!data || typeof data !== 'object') throw new Error('bad data');
    return data;
}

const LOADERS = {
    members: async () => parseCSV(await fetchText(URLS.members)),
    sentiment: async () => {
        const entries = (await fetchJSON(DATA_URLS.sentimentManifest)).entries;
        if (!Array.isArray(entries)) throw new Error('bad manifest');
        return entries;
    },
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
    if (COPY.retryLabels?.[name]) b.append(sr(` ${COPY.retryLabels[name]}`));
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
    const views = { unlock: $('unlock'), closed: $('closed'), dashboard: $('dashboard'), error: $('load-error') };
    $('booting').hidden = true;
    for (const [name, node] of Object.entries(views)) node.hidden = name !== which;
    const on = which === 'dashboard';
    if (!on) {
        // Leaving the dashboard: drop the personal details from the DOM, not just from view.
        $('dashboard').replaceChildren();
        $('band-body').replaceChildren();
        $('latest').replaceChildren();
        $('latest').hidden = true;
        $('jump-list').replaceChildren();
        delete $('jump-list').dataset.nav;
        $('footer-contact').replaceChildren();
        renderBar(null);
        $('greeting').textContent = '';
        S.observers.forEach((o) => o.disconnect());
        S.observers = [];
        clearNotice();
    }
    $('band').classList.toggle('doa-band--dashboard', on);
    $('jump').hidden = !on;
    $('footer').hidden = !on;
    $('greeting').hidden = !on;
    $('band-body').hidden = !on;
}

/** Dashboard content lives in two places: the band at the top and the zones below it. */
const inPage = (node) => Boolean(node) && ($('dashboard').contains(node) || $('band-body').contains(node));

function clearNotice() {
    $('notice').replaceChildren();
    $('jump-stale').hidden = true;
    document.documentElement.classList.remove('doa-is-stale');
}

/** Offline: shown once, in the sticky bar; the status region below announces it to screen readers. */
function showStale() {
    const text = V.staleNotice(new Date(S.saved.savedAt), new Date(), S.event.timeZone);
    $('notice').replaceChildren(sr(text));
    $('jump-stale').textContent = text;
    $('jump-stale').hidden = false;
    document.documentElement.classList.add('doa-is-stale');
}

/** A newer data.json format than this page reads: say so, with a Reload button. */
function reloadNotice() {
    const b = el('button', SECONDARY, COPY.reloadButton);
    b.type = 'button';
    b.addEventListener('click', () => location.reload());
    const box = el('div', 'doa-notice doa-notice--info');
    box.append(el('p', null, COPY.reload), b);
    $('notice').replaceChildren(box);
}

/** `card`: this render's nowView(), when the caller has one. */
function applyEvent(card) {
    if (!S.event) return;
    if (S.event.title) {
        $('title').textContent = S.event.title;
        document.title = `${S.event.title} - The Planetary Society`;
    }
    setContact(card);
}

/** The header link: "Call event line" on the two event days when there is a phone, else email. */
function setContact(card = S.unlocked ? nowView() : null) {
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
    $('unlock-status').textContent = '';
    show('unlock');
    return $('email');
}

function resetButton() {
    const b = $('unlock-button');
    b.disabled = false;
    b.textContent = COPY.unlockButton;
}

function showClosed() {
    S.closed = true;
    forget();
    setContact(null);
    forgetOffline({ pause: true });
    const text = V.closedText(S.event);
    $('closed-text').textContent = text ?? '';
    $('closed-text').hidden = !text;
    $('closed-contact').replaceChildren(lineEl(V.contactLine(V.contactEmail(S.event))));
    show('closed');
}

/** Announced once: as an alert when it appears, or by focus after a Retry (not both). */
function showLoadError(focus = S.retrying) {
    const p = $('load-error-text');
    if (focus) p.removeAttribute('role');
    else p.setAttribute('role', 'alert');
    p.textContent = '';
    show('error');
    p.textContent = COPY.loadFailed;
    if (focus) p.focus();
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

const nowView = () => {
    const { content, now, tz } = ctx();
    return V.nowCard(content, now, tz);
};

/** Update ids to treat as seen: the saved list, minus those first shown as new in this visit (they stay new until reload). */
const seenIds = () => (S.saved?.seen ?? []).filter((id) => !S.sessionNew.has(id));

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
    if (v.primaryAction) lead.append(actionLink(v.primaryAction, ON_DARK));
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
    else if (t.todayAt >= 92) marker.classList.add('is-end');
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

/** The strip under the band: "N new updates" when there are any, else the latest update. */
function renderLatest(u) {
    const strip = $('latest');
    if (!u) {
        strip.replaceChildren();
        strip.hidden = true;
        return;
    }
    swap(strip, (box) => {
        const a = el('a', 'doa-latest-link');
        a.dataset.key = 'latest';
        if (u.newText) {
            a.href = u.newHref;
            a.append(el('span', 'doa-latest-title', u.newText));
        } else {
            a.href = u.href;
            a.append(el('span', 'doa-latest-label', `${COPY.latestUpdate}, ${u.dateLabel}:`), ' ', el('span', 'doa-latest-title', u.title));
        }
        const inner = el('p', 'doa-latest-inner');
        inner.append(a);
        box.append(inner);
    });
    strip.hidden = false;
}

/** Phone width: the meeting-schedule button (and on the two event days the call button) fixed at the bottom. */
function renderBar(bar) {
    const box = $('bar');
    swap(box, (b) => {
        if (!bar) return;
        const inner = el('div', 'doa-bar-inner');
        inner.append(linkEl(bar.schedule, 'btn doa-btn doa-bar-btn doa-bar-btn--schedule'));
        if (bar.call) inner.append(linkEl(bar.call, `${OUTLINE} doa-bar-btn doa-bar-btn--call`));
        b.append(inner);
    });
    box.hidden = !bar;
    document.documentElement.classList.toggle('doa-has-bar', Boolean(bar));
}

// ---- schedule zone: the meeting-schedule panel ----

/** The meeting-schedule panel, first in page order. */
function scheduleZone(v) {
    const s = zone('schedule', null);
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
    const s = zone('updates', COPY.zones.updates);
    const v = V.updatesView(content.updates, seenIds());
    if (v.emptyText) {
        s.append(el('p', 'doa-empty', v.emptyText));
        return s;
    }
    const card = (u) => {
        const a = el('article', 'doa-update');
        a.id = V.updateAnchor(u.id);
        if (u.isNew) S.sessionNew.add(u.id);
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

// ---- logistics zone: the agenda as a timeline, then "Need to know" ----

function dayGroup(g) {
    const box = el('div', `doa-day${g.isToday ? ' is-today' : ''}`);
    box.append(el('h3', 'doa-day-label', g.label));
    const list = el('ol', 'doa-timeline');
    for (const it of g.items) {
        const li = el('li', `doa-tl-item${it.status ? ` is-${it.status}` : ''}`);
        // No start time means all day or a deadline, so say nothing rather than guess.
        const when = el('p', 'doa-tl-when', it.timeLabel);
        if (it.badge) when.append(' ', badge(it.status, it.badge));
        if (when.textContent) li.append(when);
        li.append(titleEl('p', 'doa-tl-title', it.title, it.link));
        // A place with no link stays text: no invented map links.
        if (it.location) li.append(el('p', 'doa-meta doa-tl-where', it.location));
        if (it.detailsMarkdown) li.append(markdown(it.detailsMarkdown, 'doa-prose', 5));
        list.append(li);
    }
    box.append(list);
    return box;
}

/** One staff section ("Training", "Travel"…): its rows, as logistics (button links) or a resource (text links). */
function infoGroup(info, level, kind) {
    const g = el('div', `doa-group doa-group--${kind}`);
    g.id = info.id;
    g.append(heading(level, info.label, null, 'doa-group-title'));
    for (const r of info.rows) {
        const row = el('div', 'doa-row');
        // A link labelled with the row's own title is the title, not a second line saying the same.
        if (r.title) row.append(titleEl(`h${level + 1}`, 'doa-row-title', r.title, r.linkOnTitle ? r.link : null));
        if (r.bodyMarkdown) row.append(markdown(r.bodyMarkdown, 'doa-prose', Math.min(level + 2, 6)));
        if (r.link && !r.linkOnTitle) row.append(actionLink(r.link, kind === 'logistics' ? OUTLINE : 'doa-row-link'));
        g.append(row);
    }
    return g;
}

/** Titled "Today" on the two event days and "Agenda" otherwise, like its jump-nav entry. */
function logisticsZone(groups, phase, { content, now, tz }) {
    const s = zone('logistics', V.zoneTitle(phase));
    const agenda = el('div', 'doa-agenda');
    agenda.id = PAGE_IDS.agenda;
    const v = V.agendaView(content.agenda, now, tz);
    if (v.emptyText) agenda.append(el('p', 'doa-empty', v.emptyText));
    agenda.append(...v.upcoming.map(dayGroup));
    if (v.past.length) agenda.append(details('agenda-past', v.pastLabel, v.past.map(dayGroup)));
    s.append(agenda);
    if (groups.length) {
        const need = el('div', 'doa-need');
        need.id = PAGE_IDS.need;
        const grid = el('div', 'doa-need-grid');
        grid.append(...groups.map((g) => infoGroup(g, 4, 'logistics')));
        need.append(heading(3, COPY.needToKnowHeading, null, 'doa-sub-title'), grid);
        s.append(need);
    }
    return s;
}

// ---- members zone: your members of Congress ----

function membersZone(c) {
    const s = zone('members', null, 'delegation-heading');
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
        sk.append(el('p', 'sr-only', COPY.membersLoading), el('div', 'skeleton doa-skel'));
        s.append(sk);
    } else {
        const view = V.delegationView(people, {
            members: src.members.value,
            sentiment: src.sentiment.value,
            districtRows: src.science.value?.districtRows ?? null,
            stateRows: src.science.value?.stateRows ?? null,
            congress: src.science.value?.congress ?? null
        });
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
                    if (r.sentiment) li.append(actionLink(r.sentiment, 'doa-row-link'));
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

function resourcesZone(groups) {
    const s = zone('resources', COPY.zones.resources);
    const grid = el('div', 'doa-resource-grid');
    grid.append(...groups.map((g) => infoGroup(g, 3, 'resource')));
    // Always there, so the zone is never empty.
    const browse = el('div', 'doa-group doa-group--resource');
    browse.id = PAGE_IDS.browse;
    browse.append(heading(3, V.BROWSE_ALL.heading, null, 'doa-group-title'), linkList(V.BROWSE_ALL.links));
    grid.append(browse);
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
const reopenFolds = (keys, root = document) => root.querySelectorAll('details').forEach((d) => keys.has(d.dataset.key) && (d.open = true));

function navItem({ id, label, count, countLabel }) {
    const li = el('li');
    const a = linkEl({ label, href: `#${id}` });
    if (count) {
        const n = el('span', 'doa-nav-count', String(count));
        n.setAttribute('aria-hidden', 'true');
        a.append(' ', n, sr(` (${countLabel})`));
    }
    li.append(a);
    return li;
}

/**
 * Draw the dashboard, or bring it up to date. Called on unlock, on new data, and whenever the visitor
 * comes back to the tab; each part is rebuilt and put in only if it changed, so focus and scroll stay put.
 */
function renderDashboard({ landing = false, focusTitle = false } = {}) {
    // One clock reading for the whole render, so the band and the agenda never disagree at a minute boundary.
    const c = ctx();
    const { content, people } = c;
    const card = V.nowCard(content, c.now, c.tz);
    const { phase } = card;
    if (phase === 'closed') return showClosed();

    const z = V.zones(content.info, phase);
    swap($('band-body'), (box) => {
        const band = el('div', 'doa-now');
        band.id = PAGE_IDS.band;
        buildNow(band, card);
        box.append(band);
    });
    $('band').dataset.phase = phase;
    // Page order: schedule first, so the meeting schedule is reached early; wide screens place it in a right-hand column.
    swap($('dashboard'), (d) =>
        d.append(scheduleZone(card), logisticsZone(z.logistics, phase, c), membersZone(c), resourcesZone(z.resources), updatesZone(c))
    );
    const latest = V.latestUpdate(content.updates, seenIds());
    renderLatest(latest);
    renderBar(card.bar);

    const nav = V.jumpNav(phase, latest?.newCount ?? 0);
    const list = $('jump-list');
    const navKey = JSON.stringify(nav);
    const navChanged = list.dataset.nav !== navKey;
    if (navChanged) {
        const f = focusKey(list);
        list.replaceChildren(...nav.map(navItem));
        list.dataset.nav = navKey;
        restoreFocus(list, f);
    }

    $('greeting').textContent = V.greeting(people);
    swap($('footer-contact'), (box) => box.append(lineEl(V.contactLine(V.contactEmail(S.event)))));
    applyEvent(card);
    show('dashboard');
    // The same nav keeps its listeners and observer; only which entry is current may have moved.
    if (navChanged || !S.observers.length) watchNav(nav);
    else S.navUpdate?.();

    // Everything just drawn has now been shown once (written only when that list changes).
    const ids = (content.updates ?? []).map((u) => u.id);
    if (S.saved && ids.join('\n') !== (S.saved.seen ?? []).join('\n')) {
        S.saved.seen = ids;
        persist();
    }

    if (landing) land(focusTitle);
}

/**
 * Mark the zone being read in the jump nav, keep that entry visible, and show which ends of the nav scroll.
 * "Being read" is the zone that starts lowest while still above a line a third down the screen. On wide
 * screens the schedule zone runs beside logistics from the top, so it only wins while nothing starts lower.
 */
function watchNav(nav) {
    S.observers.forEach((o) => o.disconnect());
    const list = $('jump-list');
    const links = new Map([...list.querySelectorAll('a')].map((a) => [a.hash.slice(1), a]));
    const update = () => {
        if (!S.unlocked) return;
        const root = document.documentElement;
        // At the foot of the page a short last zone never reaches the line: the lowest one on screen is "here".
        const atEnd = innerHeight + scrollY >= root.scrollHeight - 4;
        const limit = atEnd ? innerHeight : innerHeight / 3;
        let current = nav[0]?.id;
        let lowest = -Infinity;
        for (const { id } of nav) {
            const top = document.getElementById(id)?.getBoundingClientRect().top;
            // Strictly lower: zones that start together (wide screens) go to the first in page order.
            if (top !== undefined && top <= limit && top > lowest) {
                lowest = top;
                current = id;
            }
        }
        for (const [id, a] of links) {
            if (id === current) a.setAttribute('aria-current', 'location');
            else a.removeAttribute('aria-current');
        }
        const a = links.get(current);
        if (!a) return;
        // Scroll the nav sideways only; scrollIntoView could also move the page.
        if (a.offsetLeft < list.scrollLeft) list.scrollLeft = a.offsetLeft - 24;
        else if (a.offsetLeft + a.offsetWidth > list.scrollLeft + list.clientWidth) {
            list.scrollLeft = a.offsetLeft + a.offsetWidth - list.clientWidth + 24;
        }
    };
    let frame = 0;
    const onScroll = () => {
        if (!frame) frame = requestAnimationFrame(() => ((frame = 0), update()));
    };
    addEventListener('scroll', onScroll, { passive: true });
    addEventListener('resize', onScroll);
    const scrolling = {
        disconnect() {
            removeEventListener('scroll', onScroll);
            removeEventListener('resize', onScroll);
        }
    };
    update();
    S.navUpdate = update;
    S.observers = [scrolling];
    if (!('IntersectionObserver' in window)) return;
    const first = list.firstElementChild;
    const last = list.lastElementChild;
    const ends = new IntersectionObserver(
        (entries) => {
            for (const e of entries) $('jump').classList.toggle(e.target === first ? 'doa-more-left' : 'doa-more-right', e.intersectionRatio < 0.95);
        },
        { root: list, threshold: [0, 0.95] }
    );
    if (first) ends.observe(first);
    if (last && last !== first) ends.observe(last);
    S.observers.push(ends);
}

/**
 * Focus a jump target's heading (the page title for the band), without scrolling again: the first
 * focusable heading inside it, else its zone's heading (the agenda's day labels are not focus targets).
 */
function focusSection(target) {
    const own = (h) => h?.tabIndex === -1;
    let h = target.id === PAGE_IDS.band ? $('title') : target.matches('h1, h2, h3, h4, h5') ? target : [...target.querySelectorAll('h2, h3, h4, h5')].find(own);
    if (!own(h) && h !== $('title')) h = target.closest('.doa-zone')?.querySelector('[tabindex="-1"]');
    h?.focus({ preventScroll: true });
}

/** Open the fold an in-page target sits in, so the jump lands on something visible. */
function unfold(target) {
    const d = target.closest('details');
    if (d && !d.open) d.open = true;
}

/** An email link's #section only exists after unlocking, so jump there now; else focus the heading on unlock. */
function land(focusTitle) {
    if (S.landed) return;
    S.landed = true;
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

/** Bring the time-dependent parts up to date when the visitor comes back to the tab (unchanged parts stay as they are). */
function recompute() {
    if (S.unlocked) renderDashboard();
}

// ---- unlock ----

async function onSubmit(e) {
    e.preventDefault();
    const input = $('email');
    const button = $('unlock-button');
    const status = $('unlock-status');
    const typed = input.value;
    if (button.disabled) return;

    $('unlock-message').replaceChildren();
    if (!typed.trim()) return notFound(typed);

    button.disabled = true;
    button.textContent = COPY.checking;
    status.textContent = COPY.checking;
    ensureSources();
    try {
        if (!S.event) {
            S.event = await S.eventP;
            applyEvent();
        }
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
        S.data = data;
        S.dataText = text;
        S.creds = creds;
        S.unlocked = result;
        S.landed = false;
        S.saved = {
            event: S.event,
            seed: toBase64(creds.seed),
            key: toBase64(creds.key),
            data: text,
            savedAt: new Date().toISOString(),
            // A first unlock shows nothing as "new"; the marks are for what arrives between visits.
            seen: (result.content.updates ?? []).map((u) => u.id)
        };
        persist();
        status.textContent = '';
        input.value = '';
        setInvalid(false);
        renderDashboard({ landing: true, focusTitle: true });
    } catch {
        status.textContent = '';
        showLoadError(true);
    } finally {
        resetButton();
    }
}

function notFound(typed) {
    const input = $('email');
    const v = V.notFoundView(typed, S.event);
    $('unlock-status').textContent = '';
    const box = el('div', 'doa-notice doa-notice--warn');
    box.append(lineEl(v, null));
    // An alert, above the field so the phone keyboard does not cover it; focus stays in the field to try again.
    $('unlock-message').replaceChildren(box);
    setInvalid(true);
    input.focus();
}

function signOut() {
    forget();
    S.sessionNew.clear();
    $('unlock-message').replaceChildren();
    const input = showForm();
    input.value = '';
    setInvalid(false);
    applyEvent();
    input.focus();
}

// ---- refresh: background, on return to the tab, and when back online ----

function refresh(promise) {
    if (S.refreshing) return S.refreshing;
    if (!$('unlock').hidden && $('unlock-button').disabled) return;
    S.refreshing = (async () => {
        let data;
        let text;
        try {
            text = await (promise ?? getFresh(URLS.data));
            // Usually the same file as last time: no need to parse it again.
            data = text === S.dataText ? S.data : parseData(text);
        } catch {
            if (S.closed) return;
            if (S.unlocked && S.saved) showStale();
            else if (!S.data) showLoadError();
            return;
        }
        // The file itself is good whoever is signed in now; only the unlock below belongs to one person.
        if (data.v !== VERSION) return reloadNotice();
        S.data = data;
        S.dataText = text;
        if (data.closed) return showClosed();
        if (S.unlocked) clearNotice();
        if (!S.creds) return;

        const fetchedAt = new Date().toISOString();
        if (text === S.saved?.data) {
            S.saved.savedAt = fetchedAt;
            persist();
            return recompute();
        }
        // Sign-out, a closed file or another unlock during the await below: its answer no longer applies.
        const session = S.session;
        const result = await unlock(data, S.creds);
        if (session !== S.session) return;
        if (!result) {
            // Cancelled, or a new event: quietly back to the form.
            signOut();
            return;
        }
        S.unlocked = result;
        S.saved = { ...S.saved, data: text, savedAt: fetchedAt };
        persist();
        renderDashboard();
    })()
        .catch(logError)
        .finally(() => (S.refreshing = null));
    return S.refreshing;
}

// ---- start ----

/** A saved copy opened with its saved credentials: { result, creds }, or null when it no longer opens. */
async function openSaved(entry) {
    try {
        const data = parseData(entry.data);
        if (data.v !== VERSION || data.closed) return null;
        const creds = { seed: fromBase64(entry.seed), key: fromBase64(entry.key) };
        const result = await unlock(data, creds);
        return result ? { result, creds } : null;
    } catch {
        return null;
    }
}

async function start() {
    S.eventP = getFresh(URLS.event, 'json');
    S.dataP = getFresh(URLS.data);
    S.eventP.catch(() => {});
    S.dataP.catch(() => {});

    // A saved copy draws at once, before (or without) the network.
    const [entry] = savedEntries();
    if (entry && !S.unlocked) {
        S.event = entry.event;
        const opened = await openSaved(entry);
        if (opened) {
            S.saved = entry;
            S.creds = opened.creds;
            S.unlocked = opened.result;
            ensureSources();
            renderDashboard({ landing: true });
        } else {
            forget(entry.event);
        }
    }

    let ev = null;
    try {
        ev = await S.eventP;
    } catch {
        /* offline: keep the saved event, if any */
    }
    if (ev) {
        if (S.event && S.event.event !== ev.event) {
            forget(S.event);
            forgetOffline();
        }
        S.event = ev;
        dropOtherEvents(ev);
        if (S.saved) {
            S.saved.event = ev;
            persist();
        }
        applyEvent();
    } else if (!S.event) {
        return showLoadError();
    }
    if (!S.unlocked && !S.closed) showForm();
    await refresh(S.dataP);
}

async function retryStart() {
    $('load-error').hidden = true;
    $('booting').hidden = false;
    S.retrying = true;
    await start().catch(logError);
    S.retrying = false;
    if (!$('unlock').hidden) $('email').focus();
}

function init() {
    fillCopy();
    $('form').addEventListener('submit', onSubmit);
    $('email').addEventListener('input', () => setInvalid(false));
    $('sign-out').addEventListener('click', signOut);
    $('load-retry').addEventListener('click', retryStart);

    // In-page links (jump nav, the latest-update strip, "See the Training section", staff #links):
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
                recompute();
                refresh();
            });
        }
    };
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && back());
    window.addEventListener('focus', back);
    window.addEventListener('online', () => refresh());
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

    // The worker registers once start-up settles: its first install fetches the whole shell, which must not
    // compete with event.json and data.json.
    start()
        .catch((e) => {
            logError(e);
            if (!S.unlocked) showLoadError();
        })
        .finally(registerWorker);
}

init();
