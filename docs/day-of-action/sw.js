/**
 * Day of Action service worker: opens the page with no signal once it has been opened here online.
 *
 * Scope is this folder only (/day-of-action/), so it never controls the site's other dashboards.
 * Network first for everything it handles (about 3 seconds), then the cached copy; every good
 * network answer refreshes the cache, so data and code pushes show up without a version bump.
 *
 * Handles same-origin GETs only: files in this folder, and the shared files and public data
 * the page reads from outside it. Never data.json: the page keeps its own saved copy and must
 * see a failed refresh to say "No connection" truthfully. Everything else (the portal, PDFs,
 * fonts, other dashboards) goes straight to the network. Logs nothing.
 */

const CACHE = 'doa-v1';
const PREFIX = 'doa-';
const TIMEOUT_MS = 3000;

const here = (path) => new URL(path, self.location).href;
const SCOPE = here('./');
const SCIENCE_DATA = here('../data/science/');
const INDEX = here('index.html');
const NEVER = new Set([here('data.json'), here('sw.js')]);

// Outside this folder: what the page imports or reads.
const OUTSIDE = [
    '../shared/css/variables.css',
    '../shared/css/base.css',
    '../shared/css/components.css',
    '../shared/js/utils.js',
    '../shared/js/constants.js',
    '../shared/img/TPS_Logo_3Stack-White.png',
    '../data/sentiment/manifest.json',
    '../data/science/NASA-district-Science-summary.csv',
    '../data/science/NASA-state-Science-summary.csv',
    '../data/science/metadata.json'
].map(here);

// Stored on install, so one online visit is enough.
const SHELL = [
    'index.html', // also answers a navigation to the folder itself (see cached() in respond)
    'css/page.css',
    'js/app.js',
    'js/views.js',
    'js/vault.js',
    'js/offline.js',
    'vendor/marked.esm.js',
    'vendor/purify.es.mjs',
    'event.json',
    'members.csv'
]
    .map(here)
    .concat(OUTSIDE);

// Set when the page reports a closed event: nothing more is stored while this worker runs.
let paused = false;

/** The cache key for a URL the worker handles (query dropped), or null to leave it to the network. */
function keyOf(request) {
    if (request.method !== 'GET') return null;
    const url = new URL(request.url);
    if (url.origin !== self.location.origin) return null;
    const key = url.origin + url.pathname;
    if (NEVER.has(key)) return null;
    return key.startsWith(SCOPE) || key.startsWith(SCIENCE_DATA) || OUTSIDE.includes(key) ? key : null;
}

const storable = (r) => r.ok && r.type === 'basic' && !r.redirected;

/** Deletes this worker's caches, all but `keep` when given. */
async function clearAll(keep) {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== keep).map((k) => caches.delete(k)));
}

self.addEventListener('install', (event) => {
    event.waitUntil(
        (async () => {
            const cache = await caches.open(CACHE);
            // One missing file must not stop the rest from being stored.
            await Promise.allSettled(
                SHELL.map(async (url) => {
                    // Revalidated, not re-downloaded: an unchanged file comes from the HTTP cache after a 304.
                    const r = await fetch(new Request(url, { cache: 'no-cache' }));
                    if (storable(r)) await cache.put(url, r);
                })
            );
            await self.skipWaiting();
        })()
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        (async () => {
            await clearAll(CACHE);
            await self.clients.claim();
        })()
    );
});

self.addEventListener('message', (event) => {
    if (event.data === 'doa-pause') {
        paused = true;
        event.waitUntil(clearAll());
    }
});

self.addEventListener('fetch', (event) => {
    const key = keyOf(event.request);
    if (!key) return;
    event.respondWith(respond(event, key));
});

async function respond(event, key) {
    const cache = await caches.open(CACHE);
    const navigate = event.request.mode === 'navigate';

    // Keep the worker alive until the copy is stored, even when the cached answer went out first.
    let stored;
    event.waitUntil(new Promise((resolve) => (stored = resolve)));
    const network = fetch(event.request).then(
        (r) => {
            stored(storable(r) && !paused ? cache.put(key, r.clone()).catch(() => {}) : null);
            return r;
        },
        (e) => {
            stored(null);
            throw e;
        }
    );
    network.catch(() => {}); // a failure after the cached copy went out is expected, not an error

    const cached = async () =>
        (await cache.match(key)) ?? (navigate ? (await cache.match(INDEX)) ?? (await cache.match(SCOPE)) : undefined);

    let timer;
    const late = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS)));
    try {
        const r = await Promise.race([network, late]);
        // A server error with a good copy on hand: the copy.
        if (r.status >= 500) return (await cached()) ?? r;
        return r;
    } catch {
        // Offline, or slow: the saved copy; with none, keep waiting for the network.
        return (await cached()) ?? network;
    } finally {
        clearTimeout(timer);
    }
}
