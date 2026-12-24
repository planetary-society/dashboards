/** Local reference tables. No live geocoder or external source checkout. */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NON_STATE_CODES, STATE_FIPS_MAP } from '../../docs/shared/js/constants.js';
import { parseCSVWithHeaders } from '../../docs/shared/js/utils.js';

export const REFERENCES = fileURLToPath(new URL('../../data/reference/institutions/', import.meta.url));
export const hash = bytes => createHash('sha256').update(bytes).digest('hex');

/** The reference files that decide which site a paper's affiliation resolves to. Districts are not among them. */
export const placementInputs = refs =>
    Object.fromEntries(['ads-crosswalk.csv', 'affiliation-corrections.csv'].map(file => [file, refs.fingerprints[file]]));

export function membershipHash(missions) {
    return hash(JSON.stringify([...missions.keys()].sort().map(id => [id, [...missions.get(id)].sort()])));
}

function table(text, fields, key, label) {
    const { headers, rows } = parseCSVWithHeaders(text);
    if (new Set(headers).size !== headers.length || fields.some(field => !headers.includes(field))) {
        throw new Error(`${label}: unexpected CSV columns`);
    }
    const result = new Map();
    for (const row of rows) {
        const id = key(row);
        if (!id || result.has(id)) throw new Error(`${label}: blank or duplicate key ${id}`);
        result.set(id, row);
    }
    return result;
}

// Schema 9 has no ADS city. A registry city is a geographic hint, not identity evidence.
const identity = ['name', 'country'];
/** Where a site can be mapped: the 50 states and D.C., not the territories. */
const isMappedState = abbr => abbr === 'DC' || (Boolean(STATE_FIPS_MAP[abbr]) && !NON_STATE_CODES.includes(abbr));
const organizationPattern = /^(?:A\d{5}|ror:0[a-z0-9]{6}\d{2})$/;

/** The directory by organization ID. A registry point adds the city that resolveAffiliation checks and a map location. */
export function parseDirectory(text, points = new Map()) {
    const directory = table(text, ['aff_id', 'institution_id', 'ror', ...identity], r => r.aff_id, 'ADS directory');
    for (const [id, row] of directory) {
        const parent = row.institution_id;
        if (!organizationPattern.test(id) || (id.startsWith('ror:') && row.ror !== 'https://ror.org/' + id.slice(4)) ||
            (parent && directory.get(parent)?.institution_id !== parent)) {
            throw new Error(`Invalid ADS directory link ${id} → ${parent}`);
        }
        const location = points.get(row.ror);
        if (location) {
            const [country, city, latitude, longitude] = location;
            row.country ||= country;
            row.city = city;
            row.point = { id, name: row.name, country, latitude, longitude, worldOnly: true };
        }
    }
    return directory;
}

export function loadReferences(root = REFERENCES) {
    const fingerprints = {};
    const read = path => {
        const bytes = readFileSync(join(root, path));
        fingerprints[path] = hash(bytes);
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    };
    const manifest = JSON.parse(read('manifest.json'));
    const { ipeds, congress, boundarySha256 } = manifest;
    if (manifest.schema !== 1 || !Number.isInteger(congress) || !/^[a-f0-9]{64}$/.test(boundarySha256) ||
        !/^ipeds\/hd\d{4}\.csv$/.test(ipeds.file)) throw new Error('Invalid institutional reference manifest');
    const districts = JSON.parse(read('districts.json'));
    if (districts.congress !== congress || districts.boundarySha256 !== boundarySha256) {
        throw new Error('Stale district lookup. Rebuild from the pinned full Census boundaries.');
    }
    const sites = new Map();
    function site(key, name, state, lon, lat) {
        const point = districts.sites[key];
        const fips = STATE_FIPS_MAP[state];
        const geoid = point?.[3];
        if (!name || !isMappedState(state) || !lon || !lat ||
            !(Math.abs(+lon) <= 180 && Math.abs(+lat) <= 90) || point?.length !== 4 ||
            point[0] !== state || point[1] !== +lon || point[2] !== +lat ||
            (geoid !== null && (!/^\d{4}$/.test(geoid) || !geoid.startsWith(fips)))) {
            throw new Error(`${key}: invalid site or stale district lookup. Check coordinates and rebuild districts.json.`);
        }
        sites.set(key, { id: key, name, state, country: 'US', longitude: +lon, latitude: +lat, geoid });
    }
    const schools = table(read(ipeds.file), ['UNITID', 'INSTNM', 'STABBR', 'LONGITUD', 'LATITUDE'], r => r.UNITID, ipeds.file);
    if (fingerprints[ipeds.file] !== ipeds.sha256) throw new Error('IPEDS checksum mismatch');
    for (const [id, r] of schools) {
        if (isMappedState(r.STABBR)) {
            site('ipeds:' + id, r.INSTNM, r.STABBR, r.LONGITUD, r.LATITUDE);
        }
    }
    const facilities = table(read('facilities.csv'), ['facility_id', 'name', 'state', 'latitude', 'longitude', 'source'],
        r => r.facility_id, 'facilities');
    for (const [id, r] of facilities) {
        if (!r.source) throw new Error(`Missing facility evidence for ${id}`);
        site('facility:' + id, r.name, r.state, r.longitude, r.latitude);
    }
    if (sites.size !== Object.keys(districts.sites).length) throw new Error('Orphaned sites in districts.json');
    const decisions = table(read('ads-crosswalk.csv'), ['aff_id', ...identity, 'city', 'parent_id', 'decision', 'site', 'reason'],
        r => r.aff_id, 'ADS crosswalk');
    for (const [id, r] of decisions) {
        const omit = ['excluded', 'unresolved'].includes(r.decision);
        if ((!omit && r.country !== 'US') || !organizationPattern.test(id) || !r.reason || !r.name || !organizationPattern.test(r.parent_id) ||
            (omit ? r.site !== '' : !sites.has(r.decision + ':' + r.site))) {
            throw new Error(`Invalid crosswalk decision for ${id}`);
        }
    }
    const corrections = table(read('affiliation-corrections.csv'), ['bibcode', 'aff_id', 'action', 'reason'],
        r => r.bibcode + '/' + r.aff_id, 'affiliation corrections');
    for (const [key, r] of corrections) {
        if (!r.bibcode || !organizationPattern.test(r.aff_id) || !['exclude', 'withhold'].includes(r.action) || !r.reason) {
            throw new Error(`Invalid affiliation correction ${key}`);
        }
    }
    // Only packaging needs the registry. The offline district build uses reviewed sites alone.
    let points;
    function rorLocations(digest) {
        if (!digest || digest !== manifest.ror?.archiveSha256) throw new Error('ROR release mismatch. Refresh the location reference.');
        if (!points) {
            const bytes = readFileSync(join(root, 'ror-locations.json.gz'));
            if (hash(bytes) !== manifest.ror.sha256) throw new Error('ROR locations checksum mismatch');
            points = new Map(Object.entries(JSON.parse(gunzipSync(bytes))));
        }
        return points;
    }
    return { congress, boundarySha256, fingerprints, sites, decisions, corrections, rorLocations };
}

/** A reporting parent never establishes where a subsidiary was located. */
export function resolveAffiliation(row, refs) {
    const entry = refs.decisions.get(row.aff_id);
    if (!entry) return { review: 'Unmatched' };
    if (entry.parent_id !== row.institution_id || (row.aff_id.startsWith('ror:') && entry.city !== row.city) ||
        identity.some(k => row[k] !== entry[k])) {
        return { review: 'Identity changed' };
    }
    if (!entry.site) return { omitted: entry.decision };
    const site = refs.sites.get(entry.decision + ':' + entry.site);
    // A site on a district line still has a place; it is reported, and earns no district when the map is built
    return site.geoid ? { site } : { site, review: 'Ambiguous boundary' };
}
