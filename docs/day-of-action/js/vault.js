/**
 * Day of Action vault
 *
 * Encrypts and opens `data.json`. Each registrant's email derives a lookup id
 * and a key to their own record; that record holds the key to the shared
 * content. Runs unchanged in browsers (unlock) and Node (build), so it uses
 * only WebCrypto and plain JS: no imports, no Node globals, no DOM.
 */

export const VERSION = 1;

const subtle = globalThis.crypto.subtle;
const utf8 = (text) => new TextEncoder().encode(text);
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const LENGTH_BYTES = 4;

export function normalizeEmail(email) {
    return String(email).normalize('NFC').trim().toLowerCase();
}

export async function deriveCredentials(email, { salt, iterations }) {
    const password = await subtle.importKey('raw', utf8(normalizeEmail(email)), 'PBKDF2', false, ['deriveBits']);
    // One 512-bit block: an attacker cannot test the id without paying for the key too.
    const bits = new Uint8Array(
        await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-512', salt: utf8(salt), iterations }, password, 512),
    );
    return { seed: bits.slice(0, 16), key: bits.slice(16, 48) };
}

async function hmacSha256(keyBytes, message) {
    const key = await subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return new Uint8Array(await subtle.sign('HMAC', key, utf8(message)));
}

export async function lookupId(seed, buildSalt) {
    return hex((await hmacSha256(seed, buildSalt)).slice(0, 16));
}

/** Bytes `seal` frames for `value` before padding: its length prefix plus its JSON as UTF-8. */
export const framedLength = (value) => LENGTH_BYTES + utf8(JSON.stringify(value)).length;

export async function seal(keyBytes, value, { padTo } = {}) {
    const json = utf8(JSON.stringify(value));
    const used = LENGTH_BYTES + json.length;
    const plain = new Uint8Array(padTo ? Math.ceil(used / padTo) * padTo : used);
    new DataView(plain.buffer).setUint32(0, json.length);
    plain.set(json, LENGTH_BYTES);

    const key = await subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt']);
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, plain));
    const out = new Uint8Array(NONCE_BYTES + cipher.length);
    out.set(nonce);
    out.set(cipher, NONCE_BYTES);
    return toBase64(out);
}

export async function open(keyBytes, sealed) {
    const bytes = fromBase64(sealed);
    const key = await subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['decrypt']);
    const plain = new Uint8Array(
        await subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, NONCE_BYTES) }, key, bytes.slice(NONCE_BYTES)),
    );
    if (plain.length < LENGTH_BYTES) throw new Error('sealed value too short');
    const length = new DataView(plain.buffer).getUint32(0);
    if (LENGTH_BYTES + length > plain.length) throw new Error('sealed length prefix out of range');
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plain.subarray(LENGTH_BYTES, LENGTH_BYTES + length)));
}

export async function sealPeople(entries, { buildSalt, padTo = 512, bucket = 25 }) {
    const people = {};
    for (const { seed, key, record } of entries) {
        const id = await lookupId(seed, buildSalt);
        if (id in people) throw new Error('two registrants share a lookup id');
        people[id] = await seal(key, record, { padTo });
    }
    // Dummies match a real record that fits in padTo: nonce + padded plaintext + tag.
    const dummyBytes = NONCE_BYTES + padTo + TAG_BYTES;
    const total = Math.ceil(entries.length / bucket) * bucket;
    while (Object.keys(people).length < total) {
        const id = hex(randomBytes(16));
        if (!(id in people)) people[id] = toBase64(randomBytes(dummyBytes));
    }
    return Object.fromEntries(Object.keys(people).sort().map((id) => [id, people[id]]));
}

export async function unlock(data, credentials) {
    if (!data || data.closed || !data.people) return null;
    const id = await lookupId(credentials.seed, data.buildSalt);
    if (!Object.hasOwn(data.people, id)) return null;
    try {
        const record = await open(credentials.key, data.people[id]);
        const content = await open(fromBase64(record.k), data.content);
        return { record, content };
    } catch {
        return null;
    }
}

export function canonicalJson(value) {
    return JSON.stringify(value, (_, v) =>
        v && typeof v === 'object' && !Array.isArray(v)
            ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]]))
            : v,
    );
}

export async function sha256Hex(text) {
    return hex(new Uint8Array(await subtle.digest('SHA-256', utf8(text))));
}

export async function deriveStateKey(secretBytes) {
    return hmacSha256(secretBytes, 'doa-state-v1');
}

export function randomBytes(n) {
    const bytes = new Uint8Array(n);
    // getRandomValues refuses more than 65,536 bytes per call.
    for (let i = 0; i < n; i += 65536) globalThis.crypto.getRandomValues(bytes.subarray(i, i + 65536));
    return bytes;
}

export function toBase64(bytes) {
    let binary = '';
    // Chunked so fromCharCode's argument list stays well under the call-stack limit.
    for (let i = 0; i < bytes.length; i += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary);
}

export function fromBase64(text) {
    return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}
