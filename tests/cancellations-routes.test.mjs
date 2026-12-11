import test from 'node:test';
import assert from 'node:assert/strict';
import { CancellationsDashboard } from '../docs/cancellations/js/app.js';
import { DataTable } from '../docs/shared/js/components/data-table.js';
import { ChoroplethMap } from '../docs/shared/js/components/choropleth-map.js';
import { DATA_URLS } from '../docs/shared/js/constants.js';
import { congressFileUrl } from '../docs/shared/js/utils.js';

// Use the real route handler, loader and normalizers. Record panel renders at
// the DOM boundary so network ordering is deterministic without a browser.
function dashboard(t, respond) {
    const nodes = new Map();
    const document = {
        getElementById(id) {
            if (!nodes.has(id)) nodes.set(id, { classList: { toggle() {} }, dataset: {}, replaceChildren() {} });
            return nodes.get(id);
        }
    };
    globalThis.document = document;
    globalThis.window = { gridjs: {}, scrollTo() {} };
    t.after(() => {
        delete globalThis.document;
        delete globalThis.window;
    });
    const requests = [];
    t.mock.method(globalThis, 'fetch', async url => {
        requests.push(url);
        if (url === DATA_URLS.cancellationsMetadata) {
            return Response.json({ congress: 120, lastUpdated: '2027-01-03' });
        }
        return respond(url);
    });
    const app = new CancellationsDashboard();
    app.pageTabs = { activateTab(id) { this.currentTab = id; } };
    const renders = [];
    app.applyPanel = (id, data, release) => renders.push({ id, data, congress: release.congress });
    return { app, requests, renders, nodes };
}

const awardUrl = name => congressFileUrl(DATA_URLS[name], 120);
const districts = '119th_pop_district,119th_recipient_district,120th_pop_district,120th_recipient_district';
const awardsHeader = `award_id,recipient_name,${districts},action_date,total_obligated,total_potential_value\n`;
const claimCsv = `doge_award_id,recipient_name,${districts}\nCLAIM,Recipient,CA-01,CA-01,,CA-02\n`;

function gate() {
    let open;
    const promise = new Promise(resolve => { open = resolve; });
    return { promise, open };
}

test('a fast tab change wins over a slow confirmed feed and reuses its eventual result', async t => {
    const started = gate();
    const slow = gate();
    const { app, requests, renders } = dashboard(t, url => {
        if (url === awardUrl('terminations')) {
            started.open();
            return slow.promise;
        }
        if (url === awardUrl('descoped')) return new Response(awardsHeader);
        if (url === awardUrl('dogeClaims')) return new Response(claimCsv);
        assert.fail('Unexpected request ' + url);
    });
    await app.handleRoute('about');
    assert.deepEqual(requests, []);
    const first = app.handleRoute('cancellations');
    await started.promise;
    await app.handleRoute('doge');
    assert.equal(app.activePanel, 'doge');
    assert.deepEqual(renders.map(r => r.id), ['doge']);
    assert.equal(renders[0].data.rows[0]._district, 'CA-02');
    slow.open(new Response(awardsHeader + 'AWARD,Recipient,CA-01,CA-01,CA-02,CA-01,2027-01-03,12,15\n'));
    await first;
    assert.deepEqual(renders.map(r => r.id), ['doge']);
    await app.handleRoute('cancellations');
    assert.equal(renders[1].data.rows[0]._district, 'CA-02');
    assert.equal(renders[1].data.hasDescopedFile, true, 'header-only files are downloadable');
    assert.equal(renders[1].congress, 120);
    assert.deepEqual(requests, [DATA_URLS.cancellationsMetadata, awardUrl('terminations'), awardUrl('descoped'), awardUrl('dogeClaims')]);
});

test('a cold district loads just the three assignment files and reports a missing award feed in place', async t => {
    t.mock.method(console, 'error', () => {});
    let missing = true;
    const { app, requests, nodes } = dashboard(t, url => {
        if (url === awardUrl('terminations')) return missing ? new Response('', { status: 404 }) : new Response(awardsHeader);
        if (url === awardUrl('descoped')) return new Response(awardsHeader);
        if (url === awardUrl('dogeClaims')) return new Response(claimCsv);
        assert.fail('Unexpected request ' + url);
    });
    await app.handleRoute('CA-02');
    const status = nodes.get('district-summary-stats');
    assert.match(status.textContent, /Could not load awards for CA-02/);
    assert.equal(status.hidden, false);
    assert.deepEqual(requests, [DATA_URLS.cancellationsMetadata, awardUrl('terminations'), awardUrl('descoped'), awardUrl('dogeClaims')]);
    missing = false;
    await app.handleRoute('CA-02');
    assert.match(status.textContent, /1 DOGE claim/i);
    assert.equal(requests.filter(url => url === awardUrl('dogeClaims')).length, 1);
});

test('both award tables sort signed dollars and cents by the raw amount and preserve missing values', () => {
    const app = new CancellationsDashboard();
    let columns;
    const table = { render(definitions) { columns = DataTable.prototype.processColumns(definitions); } };
    for (const [render, ids] of [
        ['renderTerminationsTable', ['obligated']],
        ['renderDogeTable', ['savings', 'obligation']]
    ]) {
        app[render](table, { rows: [] });
        for (const id of ids) {
            const { sort, formatter } = columns.find(c => c.id === id);
            assert.deepEqual([9, 1200, -8.49, null, 9.2, 0].sort(sort.compare), [null, -8.49, 0, 9, 9.2, 1200]);
            assert.equal(sort.compare(9.2, 9), 1);
            assert.equal(sort.compare(3_000_000_000, 1), 1);
            assert.equal(sort.compare(null, -1), -1);
            assert.equal(formatter(1200), '$1,200');
            assert.notEqual(formatter(null), formatter(0));
        }
    }
});

test('the cancellations map shows district bubbles without a legend and routes bubble clicks', async t => {
    const { app } = dashboard(t, () => assert.fail('Unexpected fetch'));
    window.matchMedia = () => ({ matches: false });
    let route;
    app.router = { navigate(code) { route = code; } };
    const legend = t.mock.method(ChoroplethMap.prototype, 'renderBubbleLegend', () => {});
    const init = t.mock.method(ChoroplethMap.prototype, 'init', function (url) {
        assert.equal(url, congressFileUrl(DATA_URLS.districts, 120));
        assert.equal(this.options.mapType, 'bubble');
        assert.equal(this.options.showStateBoundaries, true);
        assert.equal(this.dataMap['0602'], 1);
        this.updateLegend();
        this.onDistrictClick('CA-02');
    });
    await app.initMap([{ _geoid: '0602', _district: 'CA-02' }], 120);
    assert.equal(init.mock.callCount(), 1);
    assert.equal(legend.mock.callCount(), 0);
    assert.equal(route, 'CA-02');
});
