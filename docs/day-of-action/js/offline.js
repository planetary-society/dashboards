/**
 * The page's side of the service worker (../sw.js): register it for this folder only, and
 * clear its cache when the event closes or changes. Every call is quiet on failure: without
 * a worker the page still works online and from its saved copy while the tab stays open.
 */

const BASE = new URL('../', import.meta.url);
const PREFIX = 'doa-';

/** Registers ../sw.js with this folder as its scope. Needs a secure context (https, or http://localhost). */
export function registerWorker() {
    try {
        if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
        navigator.serviceWorker
            .register(new URL('sw.js', BASE), { scope: BASE.pathname, updateViaCache: 'none' })
            .catch(() => {});
    } catch {
        /* not available */
    }
}

/**
 * Deletes the worker's cache. `pause` (a closed event) also tells the running worker to store
 * nothing more, so a request still in flight does not refill it.
 */
export async function forgetOffline({ pause = false } = {}) {
    try {
        if (pause) navigator.serviceWorker?.controller?.postMessage('doa-pause');
        const store = globalThis.caches;
        if (!store) return;
        const keys = await store.keys();
        await Promise.all(keys.filter((k) => k.startsWith(PREFIX)).map((k) => store.delete(k)));
    } catch {
        /* nothing to clear */
    }
}
