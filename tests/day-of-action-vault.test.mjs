import test from 'node:test';
import assert from 'node:assert/strict';
import { pbkdf2Sync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
    VERSION,
    normalizeEmail,
    deriveCredentials,
    lookupId,
    seal,
    open,
    sealPeople,
    unlock,
    canonicalJson,
    sha256Hex,
    deriveStateKey,
    randomBytes,
    toBase64,
    fromBase64,
} from '../docs/day-of-action/js/vault.js';

const MODULE_PATH = 'docs/day-of-action/js/vault.js';
const SALT = 'tps-doa-test';
const FAST = { salt: SALT, iterations: 1000 };
const HEX_ID = /^[0-9a-f]{32}$/;

/**
 * Change one base64 character in the middle of a sealed string
 * @param {string} sealed - Sealed text
 * @returns {string} Same length, one ciphertext character different
 */
function tamper(sealed) {
    const i = Math.floor(sealed.length / 2);
    return sealed.slice(0, i) + (sealed[i] === 'A' ? 'B' : 'A') + sealed.slice(i + 1);
}

/**
 * Build a small open data.json with the given registrants
 * @param {string[]} emails - Registered emails
 * @param {string} buildSalt - Build salt for the ids
 * @returns {Promise<{data: Object, contentKey: Uint8Array, content: Object}>}
 */
async function buildData(emails, buildSalt) {
    const contentKey = randomBytes(32);
    const content = { updates: [{ title: 'Hello' }], builtAt: '2027-03-01T12:00:00Z' };
    const entries = await Promise.all(
        emails.map(async (email, i) => ({
            ...(await deriveCredentials(email, FAST)),
            record: { k: toBase64(contentKey), people: [{ firstName: `P${i}`, state: 'CA' }] },
        })),
    );
    const data = {
        v: VERSION,
        buildSalt,
        state: await seal(randomBytes(32), {}),
        content: await seal(contentKey, content),
        people: await sealPeople(entries, { buildSalt }),
    };
    return { data, contentKey, content };
}

// --- module hygiene ----------------------------------------------------------

test('vault.js imports nothing from Node and never touches Buffer', () => {
    const source = readFileSync(MODULE_PATH, 'utf8');
    assert.doesNotMatch(source, /node:/);
    assert.doesNotMatch(source, /\bBuffer\b/);
    assert.doesNotMatch(source, /^\s*import\b/m);
});

// --- normalizeEmail and deriveCredentials ------------------------------------

test('normalizeEmail ignores surrounding space, case and Unicode composition', () => {
    const composed = 'José@Example.org';
    const decomposed = '  JOSÉ@example.ORG \n';
    assert.equal(normalizeEmail(composed), 'josé@example.org');
    assert.equal(normalizeEmail(decomposed), normalizeEmail(composed));
});

test('deriveCredentials matches PBKDF2-SHA-512 at full strength, split 16/32', async () => {
    const email = 'Someone@Example.org ';
    const salt = 'tps-doa-2027';
    const iterations = 600000;
    const expected = pbkdf2Sync('someone@example.org', salt, iterations, 64, 'sha512');
    const { seed, key } = await deriveCredentials(email, { salt, iterations });
    assert.ok(seed instanceof Uint8Array && key instanceof Uint8Array);
    assert.deepEqual(seed, new Uint8Array(expected.subarray(0, 16)));
    assert.deepEqual(key, new Uint8Array(expected.subarray(16, 48)));
});

test('deriveCredentials gives the same result for equivalent spellings of an email', async () => {
    const a = await deriveCredentials('José@example.org', FAST);
    const b = await deriveCredentials(' josé@EXAMPLE.org', FAST);
    assert.deepEqual(a, b);
});

// --- seal / open -------------------------------------------------------------

test('seal then open returns the value', async () => {
    const key = randomBytes(32);
    const value = { name: 'Ada', n: [1, 2, 3], nested: { ok: true, text: 'café \u{1F680}' } };
    assert.deepEqual(await open(key, await seal(key, value)), value);
    assert.deepEqual(await open(key, await seal(key, value, { padTo: 512 })), value);
});

test('open throws on a wrong key', async () => {
    const sealed = await seal(randomBytes(32), { a: 1 });
    await assert.rejects(open(randomBytes(32), sealed));
});

test('open throws when one character of the sealed text changes', async () => {
    const key = randomBytes(32);
    const sealed = await seal(key, { a: 1 }, { padTo: 64 });
    await assert.rejects(open(key, tamper(sealed)));
});

test('open throws on malformed base64', async () => {
    await assert.rejects(open(randomBytes(32), 'not base64 at all!*'));
});

test('open throws when the length prefix runs past the plaintext', async () => {
    const keyBytes = randomBytes(32);
    const plain = new Uint8Array(8);
    new DataView(plain.buffer).setUint32(0, 1000);
    const nonce = randomBytes(12);
    const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt']);
    const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, plain));
    const sealed = toBase64(new Uint8Array([...nonce, ...cipher]));
    await assert.rejects(open(keyBytes, sealed), /length prefix/);
});

test('seal pads records of different sizes to the same length', async () => {
    const key = randomBytes(32);
    const short = await seal(key, { a: 1 }, { padTo: 512 });
    const long = await seal(key, { a: 'x'.repeat(300) }, { padTo: 512 });
    assert.equal(short.length, long.length);
    assert.equal(fromBase64(short).length, 12 + 512 + 16);
});

test('seal pads an oversized record to the next multiple of padTo', async () => {
    const key = randomBytes(32);
    const sealed = await seal(key, { a: 'x'.repeat(600) }, { padTo: 512 });
    assert.equal(fromBase64(sealed).length, 12 + 1024 + 16);
});

test('seal without padTo adds only the length prefix', async () => {
    const sealed = await seal(randomBytes(32), 'abc');
    assert.equal(fromBase64(sealed).length, 12 + 4 + '"abc"'.length + 16);
});

test('seal uses a fresh nonce every call', async () => {
    const key = randomBytes(32);
    assert.notEqual(await seal(key, { a: 1 }), await seal(key, { a: 1 }));
});

// --- lookupId ----------------------------------------------------------------

test('lookupId is stable for one buildSalt and changes with a new one', async () => {
    const { seed } = await deriveCredentials('a@example.org', FAST);
    const first = await lookupId(seed, 'salt-one');
    assert.match(first, HEX_ID);
    assert.equal(await lookupId(seed, 'salt-one'), first);
    assert.notEqual(await lookupId(seed, 'salt-two'), first);
});

// --- sealPeople ----------------------------------------------------------------

/**
 * Fake registrant entries without paying for PBKDF2
 * @param {number} n - Entry count
 * @returns {Array<{seed: Uint8Array, key: Uint8Array, record: Object}>}
 */
function fakeEntries(n) {
    return Array.from({ length: n }, (_, i) => ({
        seed: randomBytes(16),
        key: randomBytes(32),
        record: { k: toBase64(randomBytes(32)), people: [{ firstName: 'P'.repeat(i + 1) }] },
    }));
}

test('sealPeople rounds the entry count up to the bucket', async () => {
    for (const [real, total] of [[13, 25], [25, 25], [26, 50], [0, 0]]) {
        const people = await sealPeople(fakeEntries(real), { buildSalt: 'b' });
        assert.equal(Object.keys(people).length, total, `${real} real entries`);
    }
});

test('sealPeople output gives no way to tell real entries from dummies', async () => {
    const entries = fakeEntries(13);
    const people = await sealPeople(entries, { buildSalt: 'b' });
    const ids = Object.keys(people);
    assert.deepEqual(ids, [...ids].sort());
    const lengths = new Set(Object.values(people).map((v) => v.length));
    assert.equal(lengths.size, 1);
    for (const id of ids) {
        assert.match(id, HEX_ID);
        assert.match(people[id], /^[A-Za-z0-9+/]+=*$/);
    }
    const realIds = await Promise.all(entries.map((e) => lookupId(e.seed, 'b')));
    for (const [i, id] of realIds.entries()) {
        assert.deepEqual(await open(entries[i].key, people[id]), entries[i].record);
    }
});

test('sealPeople throws when two registrants share an id', async () => {
    const [entry] = fakeEntries(1);
    await assert.rejects(sealPeople([entry, { ...entry }], { buildSalt: 'b' }), /share a lookup id/);
});

// --- unlock ------------------------------------------------------------------

test('unlock opens the record and content for a registered email', async () => {
    const { data, contentKey, content } = await buildData(['a@example.org', 'B@example.org'], 'build-1');
    const result = await unlock(data, await deriveCredentials(' b@EXAMPLE.org', FAST));
    assert.deepEqual(result.content, content);
    assert.deepEqual(fromBase64(result.record.k), contentKey);
    assert.equal(result.record.people[0].firstName, 'P1');
});

test('unlock returns null for an unregistered email', async () => {
    const { data } = await buildData(['a@example.org'], 'build-1');
    assert.equal(await unlock(data, await deriveCredentials('c@example.org', FAST)), null);
});

test('unlock returns null when the file is closed', async () => {
    const credentials = await deriveCredentials('a@example.org', FAST);
    assert.equal(await unlock({ v: VERSION, closed: true, state: 'x' }, credentials), null);
});

test('unlock returns null when the ids were made under a different buildSalt', async () => {
    const credentials = await deriveCredentials('a@example.org', FAST);
    const { data: oldData } = await buildData(['a@example.org'], 'build-1');
    const { data: newData } = await buildData(['a@example.org'], 'build-2');
    assert.ok(await unlock(oldData, credentials));
    assert.ok(await unlock(newData, credentials));
    assert.equal(await unlock({ ...newData, people: oldData.people }, credentials), null);
});

test('unlock returns null for credentials derived with another event salt', async () => {
    const { data } = await buildData(['a@example.org'], 'build-1');
    const credentials = await deriveCredentials('a@example.org', { salt: 'tps-doa-other', iterations: 1000 });
    assert.equal(await unlock(data, credentials), null);
});

test('unlock returns null when the content will not open', async () => {
    const { data } = await buildData(['a@example.org'], 'build-1');
    data.content = tamper(data.content);
    assert.equal(await unlock(data, await deriveCredentials('a@example.org', FAST)), null);
});

// --- canonicalJson, digests, keys, base64 -----------------------------------

test('canonicalJson ignores key insertion order at every level and keeps array order', () => {
    const a = { b: 1, a: { d: [{ y: 1, x: 2 }, 3], c: null } };
    const b = { a: { c: null, d: [{ x: 2, y: 1 }, 3] }, b: 1 };
    assert.equal(canonicalJson(a), canonicalJson(b));
    assert.equal(canonicalJson(a), '{"a":{"c":null,"d":[{"x":2,"y":1},3]},"b":1}');
    assert.notEqual(canonicalJson([1, 2]), canonicalJson([2, 1]));
});

test('sha256Hex hashes UTF-8 text', async () => {
    assert.equal(await sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('deriveStateKey is deterministic and 32 bytes', async () => {
    const secret = new TextEncoder().encode('build secret');
    const key = await deriveStateKey(secret);
    assert.equal(key.length, 32);
    assert.deepEqual(await deriveStateKey(secret), key);
    assert.notDeepEqual(await deriveStateKey(new TextEncoder().encode('other')), key);
});

test('randomBytes fills requests larger than one getRandomValues call', () => {
    const bytes = randomBytes(200_000);
    assert.equal(bytes.length, 200_000);
    assert.ok(bytes.some((b) => b !== 0));
    assert.ok(bytes.subarray(150_000).some((b) => b !== 0));
});

test('sealPeople with a large padTo gives dummies the same length as real entries', async () => {
    const entries = fakeEntries(3);
    const people = await sealPeople(entries, { buildSalt: 'b', padTo: 131072 });
    assert.equal(Object.keys(people).length, 25);
    const lengths = new Set(Object.values(people).map((v) => v.length));
    assert.equal(lengths.size, 1);
    assert.equal(fromBase64(people[await lookupId(entries[0].seed, 'b')]).length, 12 + 131072 + 16);
});

test('base64 helpers round-trip large inputs', () => {
    const bytes = new Uint8Array(200_000).map((_, i) => i % 256);
    const text = toBase64(bytes);
    assert.equal(text.length, Math.ceil(200_000 / 3) * 4);
    assert.deepEqual(fromBase64(text), bytes);
});
