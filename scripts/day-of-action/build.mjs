/**
 * Day of Action build: tickets and sheet → encrypted `docs/day-of-action/data.json`.
 *
 * `buildData` is the decision (pure apart from crypto randomness): given the
 * tickets, sheet tabs and the previous file, it says what to write. `main` is the
 * thin outer layer: arguments, secrets, provider reads, one write.
 *
 * The Actions log is public. Nothing derived from either provider may be printed:
 * only fixed status words, StopBuild labels with their `where`, warning lines
 * (tab, row, column, fixed phrase), and fixed step labels with an error's
 * class name. Never print `err.message`: Google and JSON errors embed input.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import {
    VERSION, canonicalJson, deriveCredentials, deriveStateKey, framedLength, fromBase64, open, randomBytes, seal,
    sealPeople, sha256Hex, toBase64
} from '../../docs/day-of-action/js/vault.js';
import { StopBuild, WANTED_TABS, checkShrink, dashboardClosed, shapeSheet } from './shape.mjs';
import { fetchTickets } from './tickets.mjs';

const REPO = new URL('../../', import.meta.url);
const EVENT_PATH = new URL('docs/day-of-action/event.json', REPO);
const DATA_PATH = new URL('docs/day-of-action/data.json', REPO);
const SCOPE = 'https://www.googleapis.com/auth/spreadsheets.readonly';
const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
const PAD_STEP = 512;
const STATE_PAD = 256; // so the sealed state's length does not reveal how many digits the count has
// Fixture mode only. Never accepted on the real path.
const DEV_SECRET = new TextEncoder().encode('DEVELOPMENT-ONLY-doa-secret-0001');

/** The decision. → { status, fileText | null, warnings }; throws StopBuild. */
export async function buildData({ tabs, event, previousText, secret, now, allowShrink = false }) {
    const staffDomain = String(event.contactEmail ?? '').split('@')[1];
    const shaped = shapeSheet(tabs, { now, timeZone: event.timeZone, staffDomain, settings: event.settings });
    const { warnings } = shaped;
    const stateKey = await deriveStateKey(secret);
    const prev = await readPrevious(previousText, stateKey);
    checkShrink(prev?.state.count ?? 0, shaped.count, { allowShrink, closed: shaped.closed });

    // Everything that decides the person entries, so a salt, iteration or format change recompiles.
    const rosterDigest = await sha256Hex(
        canonicalJson({ v: VERSION, salt: event.salt, iterations: event.iterations, roster: shaped.roster })
    );
    const contentDigest = await sha256Hex(canonicalJson(shaped.content));
    const sealState = (k, closed) =>
        seal(stateKey, { k, count: shaped.count, rosterDigest, contentDigest, closed }, { padTo: STATE_PAD });
    const result = (status, file) => ({ status, fileText: file && `${JSON.stringify(file)}\n`, warnings });

    if (shaped.closed) {
        if (prev?.state.closed) return result('no change', null);
        return result('closed', { v: VERSION, closed: true, state: await sealState(null, true) });
    }

    const content = { ...shaped.content, builtAt: now.toISOString() };
    if (prev && !prev.state.closed && prev.state.rosterDigest === rosterDigest) {
        if (prev.state.contentDigest === contentDigest) return result('no change', null);
        const k = prev.state.k;
        return result('content updated', {
            v: VERSION,
            buildSalt: prev.data.buildSalt,
            state: await sealState(k, false),
            content: await seal(fromBase64(k), content),
            people: prev.data.people
        });
    }

    const kBytes = randomBytes(32);
    const k = toBase64(kBytes);
    const buildSalt = toBase64(randomBytes(16));
    const records = shaped.roster.map(({ people }) => ({ k, people }));
    const padTo = Math.ceil(Math.max(...records.map(framedLength)) / PAD_STEP) * PAD_STEP;
    // PBKDF2 runs on libuv's thread pool, which already caps how many derive at once.
    const creds = await Promise.all(
        shaped.roster.map(({ email }) => deriveCredentials(email, { salt: event.salt, iterations: event.iterations }))
    );
    const entries = creds.map(({ seed, key }, i) => ({ seed, key, record: records[i] }));
    return result('recompiled', {
        v: VERSION,
        buildSalt,
        state: await sealState(k, false),
        content: await seal(kBytes, content),
        people: await sealPeople(entries, { buildSalt, padTo })
    });
}

/** The previous build, or null when absent, unreadable, another version, or sealed with another secret. */
async function readPrevious(text, stateKey) {
    if (!text) return null;
    try {
        const data = JSON.parse(text);
        if (data?.v !== VERSION) return null;
        const state = await open(stateKey, data.state);
        if (!state || typeof state !== 'object') return null;
        // State and file must agree on closed; a mismatch is a file this build did not write.
        if (state.closed === true) return data.closed === true ? { data, state } : null;
        const ok =
            state.closed === false && data.closed === undefined && typeof state.k === 'string' &&
            typeof data.buildSalt === 'string' && typeof data.content === 'string' &&
            data.people && typeof data.people === 'object';
        return ok ? { data, state } : null;
    } catch {
        return null;
    }
}

/** One warning as a line: "Event Agenda row 7: Date is not a date". Contract names and fixed phrases only. */
export function warningLine({ tab, row, column, problem }) {
    return `${tab}${row ? ` row ${row}` : ''}: ${[column, problem].filter(Boolean).join(' ')}`;
}

export const LABELS = {
    config: 'Configuration is missing or invalid',
    fixtureOnly: 'Option allowed only with --fixture',
    fixture: 'Fixture not readable',
    signIn: 'Google sign-in failed',
    sheet: 'Sheet not readable',
    tickets: 'Ticket Tailor retrieval failed',
    build: 'Build failed',
    write: 'Writing output failed'
};

class Step extends Error {
    constructor(label, cause) {
        super(label);
        this.label = label;
        this.causeName = cause?.constructor?.name;
        // A bare HTTP status tells 403 (not shared / API off) from 404 (wrong id); nothing else is taken.
        const status = [cause?.status, cause?.response?.status].find((s) => Number.isInteger(s) && s >= 100 && s <= 599);
        if (status && this.causeName) this.causeName += ` ${status}`;
    }
}

/** Run `fn`; any failure becomes a Step with a fixed label. StopBuild passes through untouched. */
async function step(label, fn) {
    try {
        return await fn();
    } catch (err) {
        if (err instanceof StopBuild || err instanceof Step) throw err;
        throw new Step(label, err);
    }
}

/** Default Google client: google-auth-library's JWT, loaded only on the real path. */
async function createJwtClient(options) {
    const { JWT } = await import('google-auth-library');
    return new JWT(options);
}

const quoteTab = (name) => `'${name.replaceAll("'", "''")}'`;

/** The two reads: tab titles, then one batchGet for the wanted tabs that exist. */
async function fetchTabs(client, sheetId) {
    const base = `${SHEETS}/${encodeURIComponent(sheetId)}`;
    const meta = await client.request({ url: `${base}?fields=sheets.properties.title` });
    const sheets = meta?.data?.sheets;
    if (!Array.isArray(sheets)) throw new TypeError('unexpected response');
    const titles = new Set(sheets.map((s) => s?.properties?.title));
    const wanted = WANTED_TABS.filter((t) => titles.has(t));
    if (!wanted.length) return {};

    const query = new URLSearchParams({
        majorDimension: 'ROWS',
        valueRenderOption: 'UNFORMATTED_VALUE',
        dateTimeRenderOption: 'SERIAL_NUMBER'
    });
    for (const t of wanted) query.append('ranges', quoteTab(t));
    const res = await client.request({ url: `${base}/values:batchGet?${query}` });
    const ranges = res?.data?.valueRanges;
    if (!Array.isArray(ranges) || ranges.length !== wanted.length) throw new TypeError('unexpected response');
    // Same order as requested (per the API reference); an empty tab has no `values`.
    return Object.fromEntries(
        wanted.map((t, i) => {
            const values = ranges[i]?.values ?? [];
            if (!Array.isArray(values)) throw new TypeError('unexpected response');
            return [t, values];
        })
    );
}

function decodeSecret(b64) {
    const bytes = Buffer.from(String(b64 ?? ''), 'base64');
    if (bytes.length !== 32) throw new RangeError('secret must be 32 bytes');
    return new Uint8Array(bytes);
}

/**
 * CLI. Returns the exit code. `deps` exists for tests: `createClient` replaces the
 * Google client, `fetch` the Ticket Tailor request, `event` event.json and `now`
 * the clock; `stdout`/`stderr` capture output.
 */
export async function main({ argv = process.argv.slice(2), env = process.env, deps = {} } = {}) {
    const stdout = deps.stdout ?? ((line) => console.log(line));
    const stderr = deps.stderr ?? ((line) => console.error(line));
    try {
        const opts = await step(LABELS.config, () => {
            const { values } = parseArgs({
                args: argv,
                options: { fixture: { type: 'string' }, out: { type: 'string' }, now: { type: 'string' }, iterations: { type: 'string' } },
                strict: true,
                allowPositionals: false
            });
            return values;
        });
        const fixtureMode = opts.fixture !== undefined;
        if (!fixtureMode && (opts.now !== undefined || opts.iterations !== undefined)) throw new Step(LABELS.fixtureOnly);
        // Fixture builds use a public development secret, so they must never land on the real file by default.
        if (fixtureMode && opts.out === undefined) throw new Step(LABELS.config);

        const { event, secret, now, outPath } = await step(LABELS.config, () => {
            const event = { ...(deps.event ?? JSON.parse(readFileSync(EVENT_PATH, 'utf8'))) };
            if (opts.iterations !== undefined) {
                const n = Number(opts.iterations);
                if (!Number.isInteger(n) || n < 1) throw new RangeError('iterations');
                event.iterations = n;
            }
            if (typeof event.salt !== 'string' || !Number.isInteger(event.iterations) || !event.timeZone) {
                throw new TypeError('event.json');
            }
            const now = opts.now === undefined ? (deps.now ?? new Date()) : new Date(opts.now);
            if (Number.isNaN(now.getTime())) throw new RangeError('now');
            const secret = fixtureMode && !env.DOA_BUILD_SECRET ? DEV_SECRET : decodeSecret(env.DOA_BUILD_SECRET);
            return { event, secret, now, outPath: opts.out ?? DATA_PATH };
        });
        if (secret === DEV_SECRET) stderr('Using the DEVELOPMENT secret (fixture mode only)');

        let tabs = {};
        if (fixtureMode) {
            tabs = await step(LABELS.fixture, () => JSON.parse(readFileSync(opts.fixture, 'utf8')));
            // Fixture only: `_settings` stands in for event.json settings in local browser checks.
            if (tabs?._settings !== undefined) event.settings = { ...event.settings, ...tabs._settings };
        } else if (!dashboardClosed(event, now)) {
            const { credentials, sheetId } = await step(LABELS.config, () => {
                const credentials = JSON.parse(Buffer.from(env.GOOGLE_SERVICE_ACCOUNT_B64 ?? '', 'base64').toString('utf8'));
                if (typeof credentials?.client_email !== 'string' || typeof credentials?.private_key !== 'string') {
                    throw new TypeError('service account key');
                }
                if (!env.DOA_SHEET_ID || !env.TICKET_TAILOR_API_KEY?.trim() ||
                    !/^ev_[0-9]+$/.test(event.ticketTailorEventId)) throw new TypeError('provider configuration');
                return { credentials, sheetId: env.DOA_SHEET_ID };
            });
            const client = await step(LABELS.signIn, async () => {
                const make = deps.createClient ?? createJwtClient;
                const c = await make({ email: credentials.client_email, key: credentials.private_key, scopes: [SCOPE] });
                await c.authorize(); // a bad key fails here, before any sheet request
                return c;
            });
            tabs = await step(LABELS.sheet, () => fetchTabs(client, sheetId));
            tabs._tickets = await step(LABELS.tickets, () =>
                fetchTickets(event.ticketTailorEventId, env.TICKET_TAILOR_API_KEY, deps.fetch)
            );
        }

        const previousText = await step(LABELS.build, () => {
            try {
                return readFileSync(outPath, 'utf8');
            } catch (err) {
                if (err.code === 'ENOENT') return null;
                throw err;
            }
        });
        const { status, fileText, warnings } = await step(LABELS.build, () =>
            buildData({ tabs, event, previousText, secret, now, allowShrink: env.ALLOW_SHRINK === 'true' })
        );
        await step(LABELS.write, () => {
            if (fileText) writeFileSync(outPath, fileText);
            const lines = warnings.map((w) => `- ${warningLine(w)}`);
            if (env.DOA_WARNINGS_FILE) writeFileSync(env.DOA_WARNINGS_FILE, lines.length ? `${lines.join('\n')}\n` : '');
            else if (lines.length) stdout(`Sheet warnings:\n${lines.join('\n')}`);
        });
        stdout(status);
        return 0;
    } catch (err) {
        if (err instanceof StopBuild) {
            const { tab, row, column } = err.where ?? {};
            const where = err.where ? ` (${[tab, row && `row ${row}`, column].filter(Boolean).join(', ')})` : '';
            stderr(`Stopped: ${err.label}${where}`);
        } else if (err instanceof Step) {
            stderr(`${err.label}${err.causeName ? ` (${err.causeName})` : ''}`);
        } else {
            stderr(LABELS.build); // unreachable in practice; still never prints the message
        }
        return 1;
    }
}
