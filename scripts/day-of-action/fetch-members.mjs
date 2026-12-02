// Builds docs/day-of-action/members.csv: each state's senators and each
// district's representative in the Congress named in event.json.
//
//   node scripts/day-of-action/fetch-members.mjs [--congress N] [--sworn] [--out PATH]
//
// House (default): the Clerk's members-elect XML for that Congress, else
// MemberData.xml if it is already for that Congress, else the winners in
// house-2026.csv (NBC News results data, cross-checked against Wikipedia; a row with no
// name is a seat not yet decided).
// House (--sworn): MemberData.xml (the sitting House) if it is for that Congress,
// else the members-elect XML with a warning that it predates the swearing-in.
// Senate (default): senators from legislators-current.csv whose seats were not
// on the 2026 ballot, plus the winners hand-entered in senate-2026.csv.
// Senate (--sworn, after Jan 3 once the dataset has caught up): the dataset alone.
//
// senate-2026.csv `status` (names and party required for the first two):
//   called      - two sources agree on the winner; members.csv note "unverified"
//   confirmed   - a staff member has checked the called result; note left blank
//   undecided   - runoff, recount or otherwise unresolved; names blank, note "undecided"
//   unconfirmed - only one source, or sources disagree; names blank, note "unconfirmed"
//
// Everything above main() is pure so the tests can run it without the network.

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { XMLParser } from 'fast-xml-parser';
import { parseCSV, pluralCount } from '../../docs/shared/js/utils.js';
import { NON_STATE_CODES, STATE_FIPS_MAP } from '../../docs/shared/js/constants.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SENATE_2026 = fileURLToPath(new URL('senate-2026.csv', import.meta.url));
const HOUSE_2026 = fileURLToPath(new URL('house-2026.csv', import.meta.url));
const EVENT_JSON = `${ROOT}docs/day-of-action/event.json`;
const MEMBERS_CSV = `${ROOT}docs/day-of-action/members.csv`;

const CLERK = 'https://clerk.house.gov/xml/lists';
const memberElectUrl = (congress) => `${CLERK}/unofficial-${congress}-member-elect-data.xml`;
const MEMBER_DATA_URL = `${CLERK}/MemberData.xml`;
const LEGISLATORS_URL = 'https://unitedstates.github.io/congress-legislators/legislators-current.csv';
// clerk.house.gov refuses requests without a browser User-Agent.
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

export const HEADER = ['chamber', 'state', 'district', 'first', 'last', 'party', 'bioguide', 'note'];
const HOUSE_SEATS = 441; // 435 districts + 6 non-voting delegates
const SENATE_SEATS = 100;
// Seats on the 2026 ballot besides Class 2: state -> senate_class of the special election.
export const SPECIALS_2026 = { FL: '3', OH: '3' };
// Continuing senators elected governor in 2026 (bioguide ids): their seats are blank until appointees are named.
const LEAVING_2027 = new Set(['K000367', 'B001243']); // Klobuchar (MN), Blackburn (TN)
const NON_STATES = new Set(NON_STATE_CODES);
export const STATES = Object.keys(STATE_FIPS_MAP).filter((s) => !NON_STATES.has(s)).sort();

const PARTY = { R: 'R', D: 'D', I: 'I', Republican: 'R', Democrat: 'D', Independent: 'I' };
export function partyCode(party) {
  const code = PARTY[party];
  if (!code) throw new Error(`Unknown party "${party}"; expected R, D or I`);
  return code;
}

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  parseTagValue: false, // keep "00" and bioguide ids as strings
  isArray: (name) => name === 'member' || name === 'footnote',
});

/** Clerk MemberData XML (members-elect or sitting) -> { congress, members }. */
export function parseClerkXml(xml) {
  const doc = xmlParser.parse(xml).MemberData;
  if (!doc?.['title-info']) throw new Error('Not a Clerk MemberData XML file');
  return { congress: Number(doc['title-info']['congress-num']), members: doc.members?.member ?? [] };
}

/**
 * Pick the House list for the target congress. Either XML may be null (404).
 * Default: members-elect first. --sworn: the sitting House (MemberData.xml) first,
 * because the Clerk leaves members-elect files up for years and they never
 * pick up vacancies or special-election winners.
 * Returns { members, source, warning? } or { members: null, reason }.
 */
export function pickHouse(congress, memberElectXml, memberDataXml, { sworn = false } = {}) {
  const elect = [memberElectXml, `Clerk members-elect list (${memberElectUrl(congress)})`];
  const sitting = [memberDataXml, `Clerk MemberData.xml, the sitting House (${MEMBER_DATA_URL})`];
  for (const [xml, source] of sworn ? [sitting, elect] : [elect, sitting]) {
    if (!xml) continue;
    const parsed = parseClerkXml(xml);
    if (parsed.congress !== congress) continue;
    if (sworn && source === elect[1]) {
      const has = memberDataXml ? `is still for Congress ${parseClerkXml(memberDataXml).congress}` : 'was not found';
      return { members: parsed.members, source, warning: `--sworn was given, but MemberData.xml ${has}, so the House list is still the pre-swearing-in members-elect list (no later vacancies or special-election winners). Run this again later.` };
    }
    return { members: parsed.members, source };
  }
  const current = memberDataXml ? ` (MemberData.xml is still for Congress ${parseClerkXml(memberDataXml).congress})` : '';
  return { members: null, reason: `The Clerk of the House has not yet published the list of members-elect for Congress ${congress}${current}. Run this again later.` };
}

export function houseRows(members) {
  return members.map((m) => {
    const info = m['member-info'];
    // Use the postal code, not statedistrict: the Clerk codes American Samoa as AQ00.
    const row = { chamber: 'house', state: info.state['@_postal-code'], district: m.statedistrict.slice(-2) };
    if (!info.bioguideID) {
      return { ...row, first: '', last: '', party: '', bioguide: '', note: 'Vacant', footnote: (info.footnote ?? []).join(' ') };
    }
    return { ...row, first: info.firstname, last: info.lastname, party: partyCode(info.party), bioguide: info.bioguideID, note: '' };
  });
}

/** elected: parsed house-2026.csv, used until the Clerk publishes its list. */
export function electedHouseRows(elected) {
  return elected.map((e) => {
    if (!/^\d\d$/.test(e.district)) throw new Error(`house-2026.csv: ${e.state} has district "${e.district}"; expected two digits`);
    const named = Boolean(e.first && e.last);
    return { chamber: 'house', state: e.state, district: e.district, first: named ? e.first : '', last: named ? e.last : '', party: named ? partyCode(e.party) : '', bioguide: '', note: '' };
  });
}

const senatorRow = (l) => ({
  chamber: 'senate', state: l.state, district: '',
  first: l.nickname || l.first_name, last: l.last_name,
  party: partyCode(l.party), bioguide: l.bioguide_id, note: '',
});

const STATUSES = ['called', 'confirmed', 'undecided', 'unconfirmed']; // see the header comment

/** legislators: parsed legislators-current.csv; elected: parsed senate-2026.csv. */
export function senateRows(legislators, elected, { sworn = false } = {}) {
  const senators = legislators.filter((l) => l.type === 'sen');
  if (sworn) return senators.map(senatorRow);
  const onBallot2026 = (l) => l.senate_class === '2' || SPECIALS_2026[l.state] === l.senate_class;
  const rows = senators.filter((l) => !onBallot2026(l)).map((l) => (LEAVING_2027.has(l.bioguide_id)
    ? { chamber: 'senate', state: l.state, district: '', first: '', last: '', party: '', bioguide: '', note: '' }
    : senatorRow(l)));
  for (const e of elected) {
    if (!STATUSES.includes(e.status)) throw new Error(`senate-2026.csv: ${e.state} has status "${e.status}"; expected ${STATUSES.join(', ')}`);
    const named = e.status === 'called' || e.status === 'confirmed';
    if (named && !(e.first && e.last)) throw new Error(`senate-2026.csv: ${e.state} is ${e.status} but has no name`);
    rows.push({
      chamber: 'senate', state: e.state, district: '',
      first: named ? e.first : '', last: named ? e.last : '',
      party: named ? partyCode(e.party) : '', bioguide: named ? e.bioguide : '',
      note: { called: 'unverified', confirmed: '' }[e.status] ?? e.status,
      status2026: e.status, // not written to the CSV; lets the summary count confirmed seats
    });
  }
  return rows;
}

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
export function sortRows(rows) {
  return [...rows].sort((a, b) => cmp(a.chamber, b.chamber) || cmp(a.state, b.state) || cmp(a.district, b.district)
    || a.last.localeCompare(b.last, 'en') || a.first.localeCompare(b.first, 'en'));
}

const quote = (v) => (/[",\r\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
export function toCsv(rows) {
  return [HEADER, ...sortRows(rows).map((r) => HEADER.map((h) => r[h] ?? ''))]
    .map((r) => r.map((v) => quote(String(v))).join(',')).join('\n') + '\n';
}

/** Plain-English summary lines. house is { rows, source, warning? }. */
export function summarize({ congress, house, senate, sworn }) {
  const lines = [`Roster for Congress ${congress}.`];

  lines.push(`House: ${house.rows.length} seats from the ${house.source}.`);
  if (house.warning) lines.push(`  WARNING: ${house.warning}`);
  if (house.rows.length !== HOUSE_SEATS) lines.push(`  WARNING: expected ${HOUSE_SEATS} House seats, found ${house.rows.length}.`);
  for (const r of house.rows.filter((r) => r.note === 'Vacant')) {
    lines.push(`  Vacant: ${r.state}-${r.district}${r.footnote ? ` (${r.footnote})` : ''}`);
  }
  const unnamed = house.rows.filter((r) => !r.last && r.note !== 'Vacant');
  if (unnamed.length) lines.push(`  No winner listed for ${unnamed.length} seats: ${unnamed.map((r) => `${r.state}-${r.district}`).join(' ')}`);

  lines.push(`Senate: ${senate.length} seats, ${sworn ? 'all from the legislators dataset (--sworn)' : 'continuing senators from the legislators dataset plus 2026 results from senate-2026.csv'}.`);
  if (senate.length !== SENATE_SEATS) lines.push(`  WARNING: expected ${SENATE_SEATS} Senate seats, found ${senate.length}.`);
  const perState = Object.fromEntries(STATES.map((s) => [s, 0]));
  for (const r of senate) perState[r.state] = (perState[r.state] ?? 0) + 1;
  for (const [state, n] of Object.entries(perState).sort()) {
    if (n !== 2) lines.push(`  WARNING: ${state} has ${pluralCount(n, 'senator')}, expected 2.`);
  }
  for (const r of senate.filter((r) => r.note === 'undecided' || r.note === 'unconfirmed')) {
    lines.push(`  ${r.state}: 2026 seat is ${r.note}; the row has no name.`);
  }
  const from2026 = (s) => senate.filter((r) => r.status2026 === s).length;
  if (!sworn) lines.push(`  2026 seats: ${from2026('confirmed')} confirmed by staff, ${from2026('called')} still marked "unverified".`);
  const party = (p) => senate.filter((r) => r.party === p).length;
  lines.push(`  Party totals: D ${party('D')}, R ${party('R')}, I ${party('I')}.`);
  return lines;
}

async function fetchText(url) {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } }).catch((err) => {
    throw new Error(`${url}: ${err.cause?.message ?? err.message}`);
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.text();
}

export async function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: { congress: { type: 'string' }, sworn: { type: 'boolean', default: false }, out: { type: 'string', default: MEMBERS_CSV } },
  });
  const congress = Number(values.congress ?? JSON.parse(await readFile(EVENT_JSON, 'utf8')).congress);
  if (!Number.isInteger(congress)) throw new Error('No congress number: pass --congress N or set "congress" in event.json');

  const [memberElectXml, memberDataXml, legislatorsCsv] = await Promise.all([
    fetchText(memberElectUrl(congress)),
    fetchText(MEMBER_DATA_URL),
    fetchText(LEGISLATORS_URL),
  ]);
  const picked = pickHouse(congress, memberElectXml, memberDataXml, { sworn: values.sworn });
  const house = picked.members
    ? { rows: houseRows(picked.members), source: picked.source, warning: picked.warning }
    : { rows: electedHouseRows(parseCSV(await readFile(HOUSE_2026, 'utf8'))), source: '2026 results in house-2026.csv', warning: picked.reason };

  if (!legislatorsCsv) throw new Error(`${LEGISLATORS_URL}: not found`);
  const elected = values.sworn ? [] : parseCSV(await readFile(SENATE_2026, 'utf8'));
  const senate = senateRows(parseCSV(legislatorsCsv), elected, { sworn: values.sworn });

  await writeFile(values.out, toCsv([...house.rows, ...senate]));
  console.log([...summarize({ congress, house, senate, sworn: values.sworn }), `Wrote ${values.out}`].join('\n'));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
