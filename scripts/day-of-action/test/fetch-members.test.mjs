import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCSV } from '../../../docs/shared/js/utils.js';
import {
  HEADER, STATES, SPECIALS_2026, partyCode, parseClerkXml, pickHouse, houseRows, electedHouseRows,
  senateRows, sortRows, toCsv, summarize,
} from '../fetch-members.mjs';

const fixture = (name) => readFileSync(new URL(`fixtures/${name}`, import.meta.url), 'utf8');
const ELECT_119 = fixture('member-elect-119.xml'); // trimmed from unofficial-119-member-elect-data.xml
const DATA_119 = fixture('member-data-119.xml'); // trimmed from MemberData.xml (Nov 2026), has a vacancy

const LEGISLATORS = parseCSV(`last_name,first_name,nickname,type,state,district,senate_class,party,bioguide_id
King,Angus,,sen,ME,,1,Independent,K000383
Collins,Susan,,sen,ME,,2,Republican,C001035
Scott,Rick,,sen,FL,,1,Republican,S001217
Moody,Ashley,,sen,FL,,3,Republican,M001244
Sanders,Bernard,Bernie,sen,VT,,1,Independent,S000033
Welch,Peter,,sen,VT,,3,Democrat,W000800
Ossoff,Jon,,sen,GA,,2,Democrat,O000174
Warnock,Raphael,,sen,GA,,3,Democrat,W000790
Pappas,Chris,,rep,NH,1,,Democrat,P000614
`);

const ELECTED = parseCSV(`state,first,last,party,bioguide,status,source1,source2
ME,Troy,Jackson,D,,called,https://a.example/me,https://b.example/me
FL,Ashley,Moody,R,M001244,called,https://a.example/fl,https://b.example/fl
GA,,,,,undecided,https://a.example/ga,
`);

const byKey = (rows) => Object.fromEntries(rows.map((r) => [`${r.chamber}:${r.state}:${r.district}:${r.last}`, r]));

test('Clerk XML becomes House rows with two-digit districts and postal codes', () => {
  const parsed = parseClerkXml(ELECT_119);
  assert.equal(parsed.congress, 119);
  const rows = houseRows(parsed.members);
  assert.equal(rows.length, 5);
  const k = byKey(rows);
  // At-large seat; the Clerk's suffix (III) is not part of the name.
  assert.deepEqual(k['house:AK:00:Begich'], { chamber: 'house', state: 'AK', district: '00', first: 'Nicholas', last: 'Begich', party: 'R', bioguide: 'B001323', note: '' });
  // Delegate: statedistrict is AQ00 but the state is AS.
  assert.equal(k['house:AS:00:Radewagen'].first, 'Aumua Amata');
  assert.equal(k['house:PR:00:Hernández'].bioguide, 'H001103'); // Resident Commissioner, accented name
  assert.equal(k['house:NY:07:Velázquez'].party, 'D');
  assert.equal(k['house:GA:02:Bishop'].first, 'Sanford'); // suffix Jr. dropped
});

test('a vacant House seat is a row with blank names and note Vacant', () => {
  const rows = houseRows(parseClerkXml(DATA_119).members);
  const vacant = rows.find((r) => r.state === 'FL' && r.district === '20');
  assert.deepEqual(
    HEADER.map((h) => vacant[h]),
    ['house', 'FL', '20', '', '', '', '', 'Vacant'],
  );
  assert.match(vacant.footnote, /resignation of Sheila Cherfilus-McCormick/);
  assert.equal(rows.find((r) => r.state === 'CA').party, 'I');
});

test('party mapping', () => {
  for (const [p, c] of [['R', 'R'], ['D', 'D'], ['I', 'I'], ['Republican', 'R'], ['Democrat', 'D'], ['Independent', 'I']]) {
    assert.equal(partyCode(p), c);
  }
  assert.throws(() => partyCode('Libertarian'), /Unknown party/);
  assert.throws(() => partyCode(''), /Unknown party/);
});

test('pickHouse: every mode x members-elect present/absent x MemberData current/previous', () => {
  const ELECT_120 = ELECT_119.replace('<congress-num>119<', '<congress-num>120<'); // 5 seats
  const DATA_120 = DATA_119.replace('<congress-num>119<', '<congress-num>120<'); // 3 seats
  const cases = [
    // [sworn, members-elect, MemberData, expected seats or null, source, warning?]
    [false, ELECT_120, DATA_120, 5, /members-elect/],
    [false, ELECT_120, DATA_119, 5, /members-elect/],
    [false, null, DATA_120, 3, /MemberData/],
    [false, null, DATA_119, null],
    [true, ELECT_120, DATA_120, 3, /MemberData\.xml, the sitting House/],
    [true, ELECT_120, DATA_119, 5, /members-elect/, /MemberData\.xml is still for Congress 119, so the House list is still the pre-swearing-in members-elect list.*Run this again later/],
    [true, null, DATA_120, 3, /MemberData/],
    [true, null, DATA_119, null],
  ];
  for (const [sworn, elect, data, seats, source, warning] of cases) {
    const label = `sworn=${sworn} elect=${elect ? 'yes' : 'no'} data=${data === DATA_120 ? 120 : 119}`;
    const picked = pickHouse(120, elect, data, { sworn });
    if (seats === null) {
      assert.equal(picked.members, null, label);
      assert.match(picked.reason, /not yet published .*MemberData\.xml is still for Congress 119.*Run this again later/, label);
      continue;
    }
    assert.equal(picked.members.length, seats, label);
    assert.match(picked.source, source, label);
    if (warning) assert.match(picked.warning, warning, label);
    else assert.equal(picked.warning, undefined, label);
  }
  // --sworn with no MemberData.xml at all still falls back, and says why.
  assert.match(pickHouse(120, ELECT_120, null, { sworn: true }).warning, /MemberData\.xml was not found/);
});

test('summary names the House source and carries the --sworn fallback warning', () => {
  const ELECT_120 = ELECT_119.replace('<congress-num>119<', '<congress-num>120<');
  const picked = pickHouse(120, ELECT_120, DATA_119, { sworn: true });
  const house = { rows: houseRows(picked.members), source: picked.source, warning: picked.warning };
  const text = summarize({ congress: 120, house, senate: [], sworn: true }).join('\n');
  assert.match(text, /House: 5 seats from the Clerk members-elect list \(https:\/\/clerk\.house\.gov\/xml\/lists\/unofficial-120-member-elect-data\.xml\)\./);
  assert.match(text, /WARNING: --sworn was given, but MemberData\.xml is still for Congress 119, so the House list is still the pre-swearing-in members-elect list/);
});

test('pickHouse: members-elect file, MemberData fallback, and not yet posted', () => {
  const elect = pickHouse(119, ELECT_119, null);
  assert.equal(elect.members.length, 5);
  assert.match(elect.source, /members-elect/);

  const current = pickHouse(119, null, DATA_119);
  assert.equal(current.members.length, 3);
  assert.match(current.source, /MemberData/);

  // MemberData.xml for the 119th must not stand in for the 120th.
  const wrong = pickHouse(120, null, DATA_119);
  assert.equal(wrong.members, null);
  assert.match(wrong.reason, /not yet published .* Congress 120 \(MemberData\.xml is still for Congress 119\).*Run this again later/);

  // A members-elect file for another congress is ignored too.
  assert.equal(pickHouse(120, ELECT_119, null).members, null);

  const none = pickHouse(120, null, null);
  assert.equal(none.members, null);
  assert.match(none.reason, /not yet published/);
});

test('default Senate: continuing senators plus 2026 results', () => {
  const rows = senateRows(LEGISLATORS, ELECTED);
  const k = byKey(rows);
  assert.equal(rows.length, 8);
  // Class 2 incumbents and the FL class 3 special-election seat are replaced.
  assert.equal(k['senate:ME::Collins'], undefined);
  assert.equal(k['senate:GA::Ossoff'], undefined);
  assert.deepEqual(rows.filter((r) => r.state === 'FL').map((r) => [r.last, r.note]).sort(), [['Moody', 'unverified'], ['Scott', '']]);
  // Continuing senators keep their dataset details; nickname wins over first name.
  assert.deepEqual(k['senate:VT::Sanders'], { chamber: 'senate', state: 'VT', district: '', first: 'Bernie', last: 'Sanders', party: 'I', bioguide: 'S000033', note: '' });
  assert.equal(k['senate:ME::King'].note, '');
  assert.deepEqual(k['senate:ME::Jackson'], { chamber: 'senate', state: 'ME', district: '', first: 'Troy', last: 'Jackson', party: 'D', bioguide: '', note: 'unverified', status2026: 'called' });
  // Undecided seat: blank names, note says why.
  assert.deepEqual(k['senate:GA::'], { chamber: 'senate', state: 'GA', district: '', first: '', last: '', party: '', bioguide: '', note: 'undecided', status2026: 'undecided' });
  assert.ok(k['senate:GA::Warnock']);
  assert.equal(SPECIALS_2026.FL, '3');
});

test('unconfirmed seats are blank even if a name was typed, and bad statuses throw', () => {
  const unconfirmed = parseCSV('state,first,last,party,bioguide,status,source1,source2\nME,Troy,Jackson,D,,unconfirmed,https://a.example,\n');
  const row = senateRows(LEGISLATORS, unconfirmed).find((r) => r.state === 'ME' && r.note);
  assert.deepEqual([row.first, row.last, row.party, row.note], ['', '', '', 'unconfirmed']);

  const bad = parseCSV('state,first,last,party,bioguide,status,source1,source2\nME,Troy,Jackson,D,,probably,,\n');
  assert.throws(() => senateRows(LEGISLATORS, bad), /status "probably"/);
});

test('a confirmed seat keeps its name and gets a blank note; it still needs a name and party', () => {
  const confirmed = parseCSV('state,first,last,party,bioguide,status,source1,source2\nME,Troy,Jackson,D,,confirmed,https://a.example,https://b.example\n');
  const row = senateRows(LEGISLATORS, confirmed).find((r) => r.last === 'Jackson');
  assert.deepEqual(HEADER.map((h) => row[h]), ['senate', 'ME', '', 'Troy', 'Jackson', 'D', '', '']);
  assert.equal(toCsv([row]).split('\n')[1], 'senate,ME,,Troy,Jackson,D,,');

  const header = 'state,first,last,party,bioguide,status,source1,source2\n';
  assert.throws(() => senateRows(LEGISLATORS, parseCSV(`${header}ME,,,D,,confirmed,,\n`)), /ME is confirmed but has no name/);
  assert.throws(() => senateRows(LEGISLATORS, parseCSV(`${header}ME,Troy,Jackson,,,confirmed,,\n`)), /Unknown party/);
  assert.throws(() => senateRows(LEGISLATORS, parseCSV(`${header}ME,Troy,,D,,called,,\n`)), /ME is called but has no name/);
});

test('mixed senate-2026.csv: notes per status and the confirmed/unverified counts', () => {
  const mixed = parseCSV(`state,first,last,party,bioguide,status,source1,source2
ME,Troy,Jackson,D,,confirmed,https://a.example/me,https://b.example/me
FL,Ashley,Moody,R,M001244,called,https://a.example/fl,https://b.example/fl
GA,,,,,unconfirmed,https://a.example/ga,
`);
  const senate = senateRows(LEGISLATORS, mixed);
  const notes = Object.fromEntries(senate.filter((r) => r.status2026).map((r) => [r.state, r.note]));
  assert.deepEqual(notes, { ME: '', FL: 'unverified', GA: 'unconfirmed' });

  const text = summarize({ congress: 120, house: FULL_HOUSE, senate, sworn: false }).join('\n');
  assert.match(text, /2026 seats: 1 confirmed by staff, 1 still marked "unverified"\./);
  assert.match(text, /GA: 2026 seat is unconfirmed; the row has no name\./);

  const { legislators, elected } = fullSenate();
  for (const e of elected.slice(0, 20)) e.status = 'confirmed';
  const full = summarize({ congress: 120, house: FULL_HOUSE, senate: senateRows(legislators, elected), sworn: false }).join('\n');
  assert.match(full, /2026 seats: 20 confirmed by staff, 30 still marked "unverified"\./);
  assert.doesNotMatch(full, /WARNING/);
});

test('--sworn mode takes every senator from the dataset and ignores senate-2026.csv', () => {
  const rows = senateRows(LEGISLATORS, ELECTED, { sworn: true });
  assert.equal(rows.length, 8);
  assert.ok(rows.every((r) => r.note === ''));
  assert.deepEqual(rows.filter((r) => r.state === 'ME').map((r) => r.last).sort(), ['Collins', 'King']);
});

// 441 named House seats, so a summary's House lines carry no warning.
const FULL_HOUSE = { rows: Array.from({ length: 441 }, () => ({ state: 'XX', district: '00', last: 'Member', note: '' })), source: 'test list' };

// 100 synthetic senators: class 1 + class 2 everywhere, class 1 + class 3 in the special-election states.
function fullSenate() {
  const legislators = [];
  const elected = [];
  for (const state of STATES) {
    const other = SPECIALS_2026[state] ?? '2';
    legislators.push({ type: 'sen', state, senate_class: '1', first_name: 'A', nickname: '', last_name: `${state}one`, party: 'Democrat', bioguide_id: `${state}1` });
    legislators.push({ type: 'sen', state, senate_class: other, first_name: 'B', nickname: '', last_name: `${state}two`, party: 'Republican', bioguide_id: `${state}2` });
    elected.push({ state, first: 'C', last: `${state}new`, party: 'I', bioguide: '', status: 'called' });
  }
  return { legislators, elected };
}

test('summary: clean 100-seat Senate and the not-yet-posted House', () => {
  const { legislators, elected } = fullSenate();
  const senate = senateRows(legislators, elected);
  // As main() does: the Clerk has no list yet, so house-2026.csv stands in and the reason is a warning.
  const house = { ...FULL_HOUSE, source: '2026 results in house-2026.csv', warning: pickHouse(120, null, DATA_119).reason };
  const lines = summarize({ congress: 120, house, senate, sworn: false });
  const text = lines.join('\n');
  assert.match(text, /House: 441 seats from the 2026 results in house-2026\.csv\./);
  assert.match(text, /WARNING: The Clerk of the House has not yet published .*\. Run this again later\./);
  assert.match(text, /Senate: 100 seats/);
  assert.match(text, /2026 seats: 0 confirmed by staff, 50 still marked "unverified"\./);
  assert.match(text, /Party totals: D 50, R 0, I 50\./);
  assert.equal(lines.filter((l) => l.includes('WARNING')).length, 1, 'only the Clerk warning');
});

test('summary: seat-count, two-per-state, undecided and vacancy messages', () => {
  const { legislators, elected } = fullSenate();
  elected.find((e) => e.state === 'TX').status = 'undecided';
  const senate = senateRows(legislators, elected.filter((e) => e.state !== 'IA'));
  const text = summarize({ congress: 119, house: pickHouseRows(119, null, DATA_119), senate, sworn: false }).join('\n');
  assert.match(text, /WARNING: expected 100 Senate seats, found 99\./);
  assert.match(text, /WARNING: IA has 1 senator, expected 2\./);
  assert.match(text, /TX: 2026 seat is undecided; the row has no name\./);
  assert.match(text, /House: 3 seats from the Clerk MemberData\.xml/);
  assert.match(text, /WARNING: expected 441 House seats, found 3\./);
  assert.match(text, /Vacant: FL-20 \(Vacancy due to the resignation of Sheila Cherfilus-McCormick, April 21, 2026\.\)/);
});

function pickHouseRows(congress, elect, data) {
  const picked = pickHouse(congress, elect, data);
  return { rows: houseRows(picked.members), source: picked.source };
}

test('CSV: header, sort order, quoting and byte-identical output', () => {
  const rows = [
    { chamber: 'senate', state: 'NM', district: '', first: 'Martin', last: 'Heinrich', party: 'D', bioguide: 'H001046', note: '' },
    { chamber: 'senate', state: 'NM', district: '', first: 'Ben Ray', last: 'Luján', party: 'D', bioguide: 'L000570', note: 'unverified' },
    { chamber: 'house', state: 'NY', district: '10', first: 'Dan', last: 'Goldman', party: 'D', bioguide: 'G000599', note: '' },
    { chamber: 'house', state: 'NY', district: '07', first: 'Nydia', last: 'Velázquez', party: 'D', bioguide: 'V000081', note: '' },
    { chamber: 'house', state: 'AK', district: '00', first: 'Pat "PJ"', last: "O'Hara, Jr.", party: 'R', bioguide: '', note: '' },
    { chamber: 'senate', state: 'GA', district: '', first: '', last: '', party: '', bioguide: '', note: 'undecided' },
  ];
  const csv = toCsv(rows);
  assert.equal(csv, [
    'chamber,state,district,first,last,party,bioguide,note',
    `house,AK,00,"Pat ""PJ""","O'Hara, Jr.",R,,`,
    'house,NY,07,Nydia,Velázquez,D,V000081,',
    'house,NY,10,Dan,Goldman,D,G000599,',
    'senate,GA,,,,,,undecided',
    'senate,NM,,Martin,Heinrich,D,H001046,',
    'senate,NM,,Ben Ray,Luján,D,L000570,unverified',
    '',
  ].join('\n'));
  assert.equal(toCsv([...rows].reverse()), csv);
  assert.equal(toCsv(sortRows(rows)), csv);
  // Round-trips through the parser the page uses.
  assert.equal(parseCSV(csv)[0].last, "O'Hara, Jr.");
  assert.equal(parseCSV(csv)[0].first, 'Pat "PJ"');
});

test('house-2026.csv rows: named winners, blank seats, and bad districts throw', () => {
  const rows = electedHouseRows([
    { state: 'WA', district: '03', first: '', last: '', party: '' },
    { state: 'IA', district: '03', first: 'Sarah', last: 'Trone Garriott', party: 'D' },
  ]);
  assert.deepEqual(rows[0], { chamber: 'house', state: 'WA', district: '03', first: '', last: '', party: '', bioguide: '', note: '' });
  assert.equal(rows[1].last, 'Trone Garriott');
  assert.equal(rows[1].party, 'D');
  const text = summarize({ congress: 120, house: { rows, source: 'staff tracking sheet (house-2026.csv)' }, senate: [], sworn: false }).join('\n');
  assert.match(text, /No winner listed for 1 seats: WA-03/);
  assert.throws(() => electedHouseRows([{ state: 'AK', district: 'AL', first: 'A', last: 'B', party: 'R' }]), /expected two digits/);
});

test('a continuing senator who is leaving for a governorship becomes a blank seat', () => {
  const leg = parseCSV(`last_name,first_name,nickname,type,state,district,senate_class,party,bioguide_id
Klobuchar,Amy,,sen,MN,,1,Democrat,K000367
King,Angus,,sen,ME,,1,Independent,K000383`);
  const rows = senateRows(leg, []);
  assert.deepEqual(rows.find((r) => r.state === 'MN'), { chamber: 'senate', state: 'MN', district: '', first: '', last: '', party: '', bioguide: '', note: '' });
  assert.equal(rows.find((r) => r.state === 'ME').last, 'King');
  assert.equal(senateRows(leg, [], { sworn: true }).find((r) => r.state === 'MN').last, 'Klobuchar');
});
