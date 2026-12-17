/**
 * Bring in where the papers' authors worked, then rebuild the map's data.
 *
 * The locations are the one input that Science Mission Impact does not publish.
 * scripts/district_map/ in the sibling science-mission-citations project works
 * them out and writes dist/districts/paper_places.jsonl.gz. Rerun it, then this,
 * when build-data.mjs says papers are waiting to be located.
 *
 * Usage: node scripts/knowledge-map/import-places.mjs [dir]
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { PLACES, build, parsePlaces } from './build-data.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const input = resolve(process.argv[2] ?? join(ROOT, '../science-mission-citations/dist/districts'));

const packed = readFileSync(join(input, 'paper_places.jsonl.gz'));
const { header, places } = parsePlaces(gunzipSync(packed).toString('utf8'));
if (header.authorsToCheck) {
    throw new Error(`${header.authorsToCheck} papers' authors are unchecked: run fetch_openalex.py and compute_district_metrics.py again`);
}
mkdirSync(dirname(PLACES), { recursive: true });
writeFileSync(PLACES, packed);
console.log(`knowledge-map: author locations of ${places.size.toLocaleString('en-US')} papers imported`);
build();
