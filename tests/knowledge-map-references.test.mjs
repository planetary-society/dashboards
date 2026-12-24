import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { REFERENCES, loadReferences, membershipHash, resolveAffiliation } from '../scripts/knowledge-map/references.mjs';

test('the crosswalk resolves original sites, keeps branches separate and reopens changed identities', () => {
    const refs = loadReferences();
    const resolve = (id, edits) => {
        const row = refs.decisions.get(id);
        return resolveAffiliation({ ...row, institution_id: row.parent_id, ...edits }, refs);
    };
    assert.equal(resolve('ror:00ffy1726').site.id, 'facility:usgs-eros');
    assert.equal(resolve('ror:00ffy1726', { city: 'Reston' }).review, 'Identity changed');
    assert.equal(resolve('A01473').site.id, 'facility:scripps');
    assert.equal(resolve('A01471').site.id, 'facility:ucsd-main');
    assert.equal(resolve('A00952').omitted, 'excluded'); // Abu Dhabi has a US parent and inherited city
    assert.equal(resolve('A03987', { country: 'CA' }).review, 'Identity changed');
    assert.equal(resolve('A03987', { institution_id: 'A00000' }).review, 'Identity changed');
    refs.sites.get('facility:goddard').geoid = null;
    assert.equal(resolve('A03987').review, 'Ambiguous boundary');
});

test('the registry must match the release and checksum before supplying map points', t => {
    const root = mkdtempSync(join(tmpdir(), 'ror-reference-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    cpSync(REFERENCES, root, { recursive: true });
    const { ror } = JSON.parse(readFileSync(join(root, 'manifest.json')));
    const refs = loadReferences(root);
    assert.throws(() => refs.rorLocations('wrong'), /release mismatch/);
    writeFileSync(join(root, 'ror-locations.json.gz'), 'altered');
    assert.throws(() => refs.rorLocations(ror.archiveSha256), /checksum mismatch/);
});

test('stale facility coordinates and changed IPEDS bytes fail validation', t => {
    const root = mkdtempSync(join(tmpdir(), 'site-reference-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    cpSync(REFERENCES, root, { recursive: true });
    const lookup = join(root, 'districts.json');
    const cache = JSON.parse(readFileSync(lookup, 'utf8'));
    cache.sites['facility:goddard'][1] += 1;
    writeFileSync(lookup, JSON.stringify(cache));
    assert.throws(() => loadReferences(root), /stale district lookup/);
    const { ipeds } = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
    writeFileSync(join(root, ipeds.file), '\n', { flag: 'a' });
    assert.throws(() => loadReferences(root), /IPEDS checksum mismatch/);
});

test('the placement fingerprint ignores ordering but detects papers switching missions', () => {
    const key = membershipHash(new Map([['b', ['one', 'two']], ['a', ['three']]]));
    assert.equal(key, membershipHash(new Map([['a', ['three']], ['b', ['two', 'one']]])));
    assert.notEqual(key, membershipHash(new Map([['a', ['two']], ['b', ['three', 'one']]])));
});
