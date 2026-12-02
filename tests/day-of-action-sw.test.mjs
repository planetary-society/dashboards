// The Day of Action service worker is a classic worker, so it cannot import DATA_URLS: it lists the
// files the page reads by hand. These checks read sw.js and app.js as text and fail when a path the
// page fetches is missing from the worker, which would quietly drop it from the offline copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DATA_URLS } from '../docs/shared/js/constants.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const SW = read('../docs/day-of-action/sw.js');
const APP = read('../docs/day-of-action/js/app.js');

/** The quoted string literals in one `const NAME = [ … ]` array of sw.js. */
function listed(name) {
    const body = new RegExp(`const ${name} = \\[([\\s\\S]*?)\\]`).exec(SW)?.[1];
    assert.ok(body, `sw.js has no ${name} list`);
    return [...body.matchAll(/'([^']+)'/g)].map((m) => m[1]);
}

test('sw.js stores every shared data file the page reads', () => {
    const outside = listed('OUTSIDE');
    const used = [...new Set([...APP.matchAll(/DATA_URLS\.(\w+)/g)].map((m) => m[1]))];
    assert.ok(used.length >= 3, 'app.js reads the sentiment manifest and both science CSVs');
    for (const key of used) {
        assert.ok(DATA_URLS[key], `DATA_URLS.${key} exists`);
        assert.ok(outside.includes(DATA_URLS[key]), `sw.js OUTSIDE lists ${DATA_URLS[key]}`);
    }
});

test('sw.js stores the page\'s own files, never data.json', () => {
    const urls = /const URLS = \{([^}]*)\}/.exec(APP)?.[1];
    assert.ok(urls, 'app.js has a URLS object');
    const own = [...urls.matchAll(/'([^']+)'/g)].map((m) => m[1]);
    assert.deepEqual(own.sort(), ['data.json', 'event.json', 'members.csv']);
    const shell = listed('SHELL');
    for (const file of own.filter((f) => f !== 'data.json')) assert.ok(shell.includes(file), `sw.js SHELL lists ${file}`);
    assert.ok(!shell.includes('data.json'), 'the page keeps its own copy of data.json');
    assert.match(SW, /const NEVER = new Set\(\[here\('data\.json'\)/);
});
