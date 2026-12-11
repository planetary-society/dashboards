/**
 * NASA Cancellations Dashboard
 *
 * Two independent panels over two independent datasets:
 *
 *   cancellations — terminations.csv + descoped.csv: NASA awards whose federal
 *                   record shows a termination action, plus awards NASA cut
 *                   back without ending, tagged apart by `_status` (the
 *                   default, high-confidence panel)
 *   doge          — doge_claims.csv: every cancellation DOGE claimed, checked
 *                   against the award's federal transaction history
 *
 * The panels are datasets, not filters of one dataset: most DOGE claims also
 * appear among the confirmed terminations, so their counts must never be
 * summed. That rule shapes the UI — counts live in each panel's own value
 * boxes next to the noun they count, never in the panel-bar tab labels where a
 * screenshot would show two addable numbers side by side. The overlap itself is
 * explained in the About tab.
 *
 * Routes load their own award data and keep rendered tables and charts for
 * later visits. Pure data logic and display models also serve the static bake.
 *
 * Routes: #cancellations (default) · #doge · #about · bare district codes
 * (#CA-37). District pages are dataset-independent — one URL means one thing —
 * showing both datasets for the district as labelled groups. Legacy routes
 * (#summary, #raw-data, #cancelled, #suspicious, #reversed) redirect with
 * history.replaceState so the Back button is never trapped.
 */

import {
    parseCSV,
    formatCurrency,
    congressFileUrl,
    parseIsoDateUTC,
    prefixFileUrl,
    fetchJSON,
    fetchText,
    groupBy,
    escapeHtml,
    truncateText,
    pluralCount
} from '../../shared/js/utils.js';
import { DATA_URLS } from '../../shared/js/constants.js';
import { ChoroplethMap } from '../../shared/js/components/choropleth-map.js';
import { DataTable } from '../../shared/js/components/data-table.js';
import { ValueBox } from '../../shared/js/components/value-box.js';
import { TabNavigation, CardTabs } from '../../shared/js/components/tabs.js';
import { HashRouter } from '../../shared/js/components/hash-router.js';
import {
    MISSING,
    placeLine,
    renderAwardLink,
    sortGroupedCounts,
    sortAwardsByActionDateDesc
} from './panel-common.js';
import {
    normalizeAwards,
    splitByStatus,
    terminationStats,
    monthlyCounts,
    usaspendingUrl
} from './terminations.js';
import {
    normalizeDogeClaims,
    dogeStats,
    outcomeMix
} from './doge-claims.js';
import { parseFyAwards } from './fy-awards.js';
import {
    PANEL_META,
    panelHeadline,
    createPanelValueBoxes,
    terminationBadgeModel,
    claimBadgeModel,
    districtSummaryLine,
    districtEmptyNote,
    terminationCardModel,
    claimCardModel,
    renderOutcomeBar,
    renderOutcomeLegend,
    renderOutcomeDefinitions
} from './panel-views.js';
import { CountChart } from './count-chart.js';
import { formatIsoDayLong, formatIsoMonthLong, formatIsoMonthShort } from './chart-common.js';

/** Matches district codes such as CA-37 or NY-01 */
const DISTRICT_CODE_RE = /^[A-Z]{2}-\d+$/;

/** Characters shown before a table description truncates */
const TABLE_DESCRIPTION_CHARS = 140;

/** Characters shown before an award card's description clamps */
const CARD_DESCRIPTION_CHARS = 400;

const MONEY_COLUMN = {
    formatter: value => value == null ? MISSING : formatCurrency(value, false),
    currency: true
};

const libraryUrls = {
    gridjs: 'https://cdn.jsdelivr.net/npm/gridjs@6.2.0/dist/gridjs.production.min.js',
    d3: 'https://cdn.jsdelivr.net/npm/d3@7'
};
const libraryRequests = new Map();

function loadLibrary(name) {
    if (window[name]) return Promise.resolve();
    if (!libraryRequests.has(name)) {
        const request = new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = libraryUrls[name];
            script.onload = resolve;
            script.onerror = () => {
                script.remove();
                reject(new Error(`Could not load ${name}`));
            };
            document.head.append(script);
        }).catch(error => {
            libraryRequests.delete(name);
            throw error;
        });
        libraryRequests.set(name, request);
    }
    return libraryRequests.get(name);
}

/**
 * Fetch a CSV the page can do without, degrading to an empty file
 *
 * A release predating the optional descoped list can still show terminations.
 *
 * @param {string} url - CSV URL
 * @returns {Promise<string>} File text, or '' when it could not be read
 */
async function fetchOptionalText(url) {
    try {
        return await fetchText(url);
    } catch (error) {
        console.warn(`Optional data file unavailable (${url}):`, error.message);
        return '';
    }
}

/**
 * Render a badge view-model as a table cell
 *
 * Both panels' status cells come through here from the badge models in
 * panel-views.js, which the award cards and the baked static pages read too —
 * so one award wears the same badge wherever it appears.
 *
 * @param {{label: string, className: string}} badge - Badge view-model
 * @param {string} [date] - Optional date, rendered as a subline beneath it
 * @returns {string} HTML for the cell
 */
function renderBadgeCell(badge, date) {
    return `<span class="${badge.className}">${escapeHtml(badge.label)}</span>`
        + (date ? `<span class="cell-subline">${escapeHtml(date)}</span>` : '');
}

/**
 * Two-line recipient cell text: NAME, then CITY, ST — all caps
 *
 * Plain text with a newline separator so Grid.js sorts by name and search
 * matches both lines; the formatter turns the newline into markup.
 *
 * @param {string} name - Recipient name
 * @param {string} place - placeLine() result
 * @returns {string} 'NAME\nCITY, ST', or MISSING when nameless
 */
function recipientCellText(name, place) {
    const line1 = String(name || '').trim().toUpperCase();
    if (!line1) return MISSING;

    return place ? `${line1}\n${place}` : line1;
}

/**
 * Grid.js formatter for stacked two-line cells ('MAIN\nsubline')
 *
 * The data stays plain text (sortable by the first line, searchable on both);
 * this renders the newline as a muted second line.
 *
 * @param {string} cell - Cell data
 * @returns {*} Grid.js HTML cell
 */
function stackedCellFormatter(cell) {
    if (!cell || cell === MISSING) return cell;

    const [main, subline] = String(cell).split('\n');
    return gridjs.html(
        escapeHtml(main)
        + (subline ? `<br><span class="cell-subline">${escapeHtml(subline)}</span>` : '')
    );
}

export class CancellationsDashboard {
    constructor() {
        this.activePanel = 'cancellations';
        this.routeVersion = 0;
        this.panelRequests = new Map();
        this.renderedPanels = new Set();
    }

    async init() {
        this.initAwardCardInteractions();
        this.initTabs();
    }

    // Keep one release for the lifetime of the page. Every assignment URL and
    // the boundary URL come from this same Congress, including after navigation.
    getRelease() {
        this.releaseRequest ??= fetchJSON(DATA_URLS.cancellationsMetadata).then(release => {
            if (!Number.isSafeInteger(release.congress) || release.congress < 1) {
                throw new Error('Missing or invalid Congress in cancellations metadata');
            }
            if (release.lastUpdated) {
                document.getElementById('last-updated').textContent = formatIsoDayLong(release.lastUpdated);
            }
            return release;
        }).catch(error => {
            this.releaseRequest = null;
            throw error;
        });
        return this.releaseRequest;
    }

    loadPanel(id, congress) {
        if (!this.panelRequests.has(id)) {
            const request = this.fetchPanel(id, congress).catch(error => {
                this.panelRequests.delete(id);
                throw error;
            });
            this.panelRequests.set(id, request);
        }
        return this.panelRequests.get(id);
    }

    async fetchPanel(id, congress) {
        if (id === 'doge') {
            const csv = await fetchText(congressFileUrl(DATA_URLS.dogeClaims, congress));
            const doge = normalizeDogeClaims(parseCSV(csv), congress);
            return { rows: doge.rows, stats: dogeStats(doge.rows) };
        }
        const [terminated, descoped] = await Promise.all([
            fetchText(congressFileUrl(DATA_URLS.terminations, congress)),
            fetchOptionalText(congressFileUrl(DATA_URLS.descoped, congress))
        ]);
        const awards = normalizeAwards(parseCSV(terminated), parseCSV(descoped), congress);
        return {
            rows: awards.rows,
            terminated: awards.terminated,
            hasDescopedFile: Boolean(descoped),
            stats: { ...terminationStats(awards.terminated, awards.columns), descoped: awards.descoped.length }
        };
    }

    initTabs() {
        this.router = new HashRouter({
            defaultRoute: 'cancellations',
            onRouteChange: route => this.handleRoute(route)
        });
        this.pageTabs = new TabNavigation('page-tabs', {
            tabClass: 'page-tab',
            onTabChange: id => this.router.navigate(id)
        });
        this.pageTabs.init();
        document.getElementById('back-to-summary').addEventListener('click', () => {
            this.router.navigate(this.activePanel);
        });
        this.router.init();
    }

    async handleRoute(route) {
        const district = DISTRICT_CODE_RE.test(route);
        if (!district && route !== 'about' && !Object.hasOwn(PANEL_META, route)) {
            this.router.navigate('cancellations', { replace: true });
            return;
        }
        const version = ++this.routeVersion;
        const section = district ? 'district-summary' : route === 'about' ? 'about-tab' : 'summary-tab';
        for (const id of ['summary-tab', 'about-tab', 'district-summary']) {
            document.getElementById(id).classList.toggle('active', id === section);
        }
        document.getElementById('page-tabs').hidden = district;
        if (!district && this.pageTabs.currentTab !== route) this.pageTabs.activateTab(route);
        if (route === 'about') return;

        const status = document.getElementById(district ? 'district-summary-stats' : 'panel-status');
        const content = document.getElementById('panel-content');
        if (district) {
            window.scrollTo(0, 0);
            document.getElementById('district-title').textContent = `Congressional District ${route}`;
            document.getElementById('district-groups').replaceChildren();
            document.getElementById('district-static-link').hidden = true;
        } else {
            this.activePanel = route;
            content.hidden = true;
        }
        status.textContent = 'Loading awards…';
        status.hidden = false;

        try {
            const release = await this.getRelease();
            if (version !== this.routeVersion) return;
            if (district) {
                const [awards, claims] = await Promise.all([
                    this.loadPanel('cancellations', release.congress),
                    this.loadPanel('doge', release.congress)
                ]);
                if (version === this.routeVersion) this.renderDistrictPage(route, awards, claims);
            } else {
                const theme = document.getElementById('grid-theme');
                if (!theme.href) theme.href = theme.dataset.href;
                const [panel] = await Promise.all([
                    this.loadPanel(route, release.congress), loadLibrary('gridjs')
                ]);
                if (version !== this.routeVersion) return;
                content.hidden = false;
                this.applyPanel(route, panel, release);
                status.hidden = true;
            }
        } catch (error) {
            if (version !== this.routeVersion) return;
            if (!district) content.hidden = true;
            const label = district ? `awards for ${route}` : PANEL_META[route].label;
            status.textContent = `Could not load ${label}. Please refresh to try again.`;
            console.error(`Error loading ${label}`, error);
        }
    }

    applyPanel(panelId, panel, release) {
        const meta = PANEL_META[panelId];
        for (const id of ['main-content-row', 'timeline-card', 'fy-card']) {
            document.getElementById(id).hidden = !meta.hasMap;
        }
        for (const id of Object.keys(PANEL_META)) {
            document.getElementById(id + '-table').hidden = id !== panelId;
        }
        if (this.displayedPanel !== panelId) {
            this.renderValueBoxes(panelId, panel);
            this.renderOutcomePanel(panelId, panel);
            document.getElementById('panel-table-heading').textContent = meta.tableHeading;
            this.updateDownloads(meta, panel, release.congress);
            this.displayedPanel = panelId;
        }

        if (!this.renderedPanels.has(panelId)) {
            const table = new DataTable(panelId + '-table', { pageSize: 25, pagination: true, className: 'table' });
            if (meta.hasMap) {
                this.renderTerminationsTable(table, panel);
                this.initSummaryTables(panel);
            } else {
                this.renderDogeTable(table, panel);
            }
            this.renderedPanels.add(panelId);
        }
        if (meta.hasMap) {
            this.showMapAndTimeline(panel, release.congress);
            this.showFyChart(release);
        }
        this.announcePanel(meta, panel);
    }

    renderValueBoxes(panelId, panel) {
        ValueBox.render('value-boxes', createPanelValueBoxes(panelId, panel.stats));
        ValueBox.animateIn('value-boxes');
    }

    /**
     * DOGE claims-vs-outcomes card (hidden on every other panel)
     */
    renderOutcomePanel(panelId, panel) {
        const card = document.getElementById('outcome-card');
        if (!card) return;

        if (panelId !== 'doge') {
            card.hidden = true;
            return;
        }
        card.hidden = false;

        const body = document.getElementById('outcome-body');
        if (body) {
            const mix = outcomeMix(panel.rows);
            body.innerHTML =
                renderOutcomeBar(mix)
                + renderOutcomeLegend(mix)
                + renderOutcomeDefinitions();
        }
    }

    initSummaryTables(panel) {
        const rendered = new Set();
        const show = id => {
            if (!document.getElementById(id).offsetWidth || rendered.has(id)) return;
            const byDistrict = id === 'districts-panel';
            const key = byDistrict ? '_district' : '_recipient';
            const groups = groupBy(panel.rows.filter(row => row[key]), key);
            const pairs = Object.entries(groups).map(([name, rows]) => [
                byDistrict ? name : recipientCellText(name, placeLine(rows[0])), rows.length
            ]);
            const column = byDistrict ? {
                name: 'District', id: 'district',
                formatter: cell => DISTRICT_CODE_RE.test(cell)
                    ? gridjs.html(`<a href="#${cell}" class="district-link">${cell}</a>`)
                    : cell
            } : {
                name: 'Recipient', id: 'recipient', width: '70%', formatter: stackedCellFormatter
            };
            const table = new DataTable(byDistrict ? 'districts-table' : 'recipients-table', {
                pagination: false, height: 400, fixedHeader: true
            });
            table.render([column, { name: PANEL_META.cancellations.unitLabel, id: 'count' }], sortGroupedCounts(pairs));
            rendered.add(id);
        };
        const tabs = new CardTabs('table-tabs', { onTabChange: show });
        tabs.init();
        show(tabs.currentTab);
        // The rollups also become visible when a narrow screen is widened.
        this.summaryResize = new ResizeObserver(() => show(tabs.currentTab));
        this.summaryResize.observe(document.getElementById('table-tabs'));
    }

    async showMapAndTimeline(panel, congress) {
        if (this.timeline) return;
        try {
            await loadLibrary('d3');
            if (this.router.getCurrentRoute() !== 'cancellations' || this.timeline) return;
            this.initTimeline(panel.terminated);
            await this.initMap(panel.rows, congress);
        } catch (error) {
            console.warn('Chart library unavailable:', error.message);
            document.getElementById('choropleth-map').textContent = 'District map unavailable.';
            document.getElementById('timeline-chart').textContent = 'Monthly chart unavailable.';
        }
    }

    initTimeline(terminated) {
        const { months } = monthlyCounts(terminated);
        const items = months.map(({ month, count }) => ({
            key: month, count, label: formatIsoMonthShort(month), title: formatIsoMonthLong(month)
        }));
        this.timeline = new CountChart('timeline', items, {
            ariaLabel: 'Confirmed termination actions by month', countLabel: 'Actions',
            minLabelSpace: 46, emptyMessage: 'No dated actions in this view.'
        });
    }

    async showFyChart(release) {
        if (this.fyChart) return;
        const asOf = release.files?.cancellations_for_convenience_awards_by_fiscal_year?.lastUpdated;
        const dateLabel = document.getElementById('fy-as-of');
        const sourceDate = parseIsoDateUTC(asOf) === null ? '' : formatIsoDayLong(asOf);
        dateLabel.textContent = sourceDate ? `Series updated ${sourceDate}.` : 'Source date unavailable.';
        const container = document.getElementById('fy-chart');
        try {
            if (!sourceDate) throw new Error('Missing fiscal-year source date');
            this.fyRequest ??= fetchText(prefixFileUrl(DATA_URLS.fyAwards, asOf))
                .then(csv => parseFyAwards(parseCSV(csv), { asOf }));
            const [series] = await Promise.all([this.fyRequest, loadLibrary('d3')]);
            if (this.router.getCurrentRoute() !== 'cancellations' || this.fyChart) return;
            const partial = series.find(item => item.partial);
            if (partial) dateLabel.textContent += ` FY ${partial.fy} is partial.`;
            const items = series.map(({ fy, count, partial }) => ({
                key: fy, label: String(fy), count, partial,
                title: `FY ${fy}` + (partial ? ` (partial as of ${sourceDate})` : '')
            }));
            this.fyChart = new CountChart('fy', items, {
                ariaLabel: 'NASA awards terminated for convenience by fiscal year, all NASA. ' + dateLabel.textContent,
                countLabel: 'Awards terminated', minLabelSpace: 34,
                emptyMessage: 'Fiscal-year award counts are unavailable.'
            });
        } catch (error) {
            this.fyRequest = null;
            if (this.router.getCurrentRoute() === 'cancellations') {
                container.textContent = 'Fiscal-year award counts are unavailable.';
                console.warn('Fiscal-year chart unavailable:', error.message);
            }
        }
    }

    async initMap(rows, congress) {
        const map = new ChoroplethMap('choropleth-map', {
            colorScale: 'cancellations', level: 'district', showStateBoundaries: true,
            showLegend: false,
            ariaLabel: 'Affected NASA awards by U.S. congressional district, sized by award count'
        });
        map.setDistrictClickHandler(code => this.router.navigate(code));
        const counts = {};
        const hoverInfo = {};
        for (const [geoid, awards] of Object.entries(groupBy(rows.filter(row => row._geoid), '_geoid'))) {
            counts[geoid] = awards.length;
            hoverInfo[geoid] = `<strong>${escapeHtml(awards[0]._district)}</strong><br>${pluralCount(awards.length, 'affected award')}`;
        }
        map.setData(counts, hoverInfo);
        try {
            await map.init(congressFileUrl(DATA_URLS.districts, congress));
            if (map.svg) {
                const caption = document.getElementById('map-congress');
                caption.textContent = `District boundaries for Congress ${congress}`;
                caption.hidden = false;
            }
        } catch (error) {
            console.error('Cancellations map unavailable:', error);
            map.showError('District boundaries are unavailable. Please try refreshing the page.');
        }
    }

    /**
     * Cell conventions for both panel tables:
     *  - purely presentational cells (badges, pills) carry HTML in the data
     *    array with a pass-through formatter — they are never sorted/searched
     *  - the Award ID stays PLAIN data so Grid.js sorts and searches the bare
     *    id; its link URL rides in a hidden data-carrier column, located by
     *    id (never by a hardcoded index)
     */
    renderTerminationsTable(table, panel) {
        const columns = [
            {
                name: 'Award ID',
                id: 'award_id',
                formatter: (cell, row) => gridjs.html(
                    renderAwardLink(cell, row.cells[urlColumn].data)
                )
            },
            {
                name: 'Recipient',
                id: 'recipient',
                width: '22%',
                formatter: stackedCellFormatter
            },
            {
                name: 'Status',
                id: 'status',
                formatter: (cell) => gridjs.html(cell)
            },
            { name: 'District', id: 'district', hideOnMobile: true },
            { name: 'Obligated', id: 'obligated', hideOnMobile: true, ...MONEY_COLUMN },
            { name: 'url', id: 'url', hidden: true },
            {
                name: 'Description',
                id: 'description',
                hideOnMobile: true,
                width: '30%'
            }
        ];
        const urlColumn = columns.findIndex((c) => c.id === 'url');

        const data = sortAwardsByActionDateDesc(panel.rows).map((row) => [
            row.award_id,
            recipientCellText(row._recipient, placeLine(row)),
            renderBadgeCell(terminationBadgeModel(row), row.action_date),
            row._district || MISSING,
            row._obligated,
            usaspendingUrl(row),
            truncateText(row.transaction_description || row.award_description || '', TABLE_DESCRIPTION_CHARS)
        ]);

        table.render(columns, data);
    }

    renderDogeTable(table, panel) {
        const columns = [
            {
                name: 'Recipient',
                id: 'recipient',
                width: '22%',
                formatter: stackedCellFormatter
            },
            { name: 'Claimed savings', id: 'savings', ...MONEY_COLUMN },
            {
                // What the federal record shows, on the same four-way rubric as
                // the summary bar. DOGE's own label for the award is not a
                // second status column — it sits on the award's card, where the
                // two accounts can be read against each other.
                name: 'Status',
                id: 'status',
                formatter: (cell) => gridjs.html(cell)
            },
            {
                name: 'Award ID',
                id: 'awardId',
                hideOnMobile: true,
                formatter: (cell, row) => gridjs.html(
                    cell === MISSING ? cell : renderAwardLink(cell, row.cells[urlColumn].data)
                )
            },
            { name: 'url', id: 'url', hidden: true },
            { name: 'Current obligation', id: 'obligation', hideOnMobile: true, ...MONEY_COLUMN },
            {
                name: 'Description',
                id: 'description',
                hideOnMobile: true,
                width: '25%'
            }
        ];
        const urlColumn = columns.findIndex((c) => c.id === 'url');

        const data = panel.rows.map((row) => [
            recipientCellText(row._recipient, placeLine(row)),
            row._savings || null,
            renderBadgeCell(claimBadgeModel(row), row.latest_action_date),
            row.generated_award_id ? (row.doge_award_id || row.generated_award_id) : MISSING,
            usaspendingUrl(row),
            row._obligation,
            truncateText(row.latest_description || '', TABLE_DESCRIPTION_CHARS)
        ]);

        table.render(columns, data);
    }

    updateDownloads(meta, panel, congress) {
        const links = meta.downloads
            .filter(({ url }) => url !== DATA_URLS.descoped || panel.hasDescopedFile)
            .map(({ label, url }) => {
                const link = document.createElement('a');
                link.textContent = label;
                link.href = congressFileUrl(url, congress);
                link.download = '';
                return link;
            });
        document.getElementById('panel-downloads').replaceChildren(...links);
    }

    announcePanel(meta, panel) {
        const announcer = document.getElementById('panel-announcer');
        if (announcer) {
            announcer.textContent = `Showing ${meta.label} — ${panelHeadline(this.activePanel, panel.stats)}`;
        }
    }

    /* ------------------------------------------------------------------ *
     *  District pages (dataset-independent)
     * ------------------------------------------------------------------ */

    /**
     * Render one district's page: both datasets, as labelled groups
     *
     * One URL means one thing: a #CA-37 link shows the same page no matter
     * which panel the sharer was on.
     */
    renderDistrictPage(districtCode, awards, claims) {
        const statsEl = document.getElementById('district-summary-stats');
        const staticLink = document.getElementById('district-static-link');
        const container = document.getElementById('district-groups');
        const inDistrict = panel => panel.rows.filter(row => row._district === districtCode);
        const groupSpecs = [
            ['cancellations', inDistrict(awards), row => this.renderTerminationCard(row)],
            ['doge', inDistrict(claims), row => this.renderClaimCard(row)]
        ];

        if (statsEl) {
            // The cancellations group is the union, so its two halves are split
            // back apart here — the sentence counts terminations and descoped
            // awards separately even though one list shows both.
            const { terminated, descoped } = splitByStatus(groupSpecs[0][1]);

            statsEl.textContent = districtSummaryLine(
                terminated.length,
                groupSpecs[1][1].length,
                descoped.length
            );
        }

        // The bake generates a static page for every district with data in
        // either dataset, so an empty district (a hand-typed hash) has no
        // page to link to.
        if (staticLink) {
            const hasData = groupSpecs[0][1].length + groupSpecs[1][1].length > 0;
            staticLink.href = `districts/${districtCode}/`;
            staticLink.hidden = !hasData;
        }

        container.innerHTML = groupSpecs.map(([panelId, rows, renderCard]) =>
            this.renderDistrictGroup(
                PANEL_META[panelId].label,
                rows.length
                    ? rows.map(renderCard).join('')
                    : `<p class="district-group-note">${escapeHtml(districtEmptyNote(panelId))}</p>`
            )
        ).join('');
    }

    renderDistrictGroup(heading, bodyHtml) {
        return `
            <section class="district-group">
                <h3 class="district-group-heading">${escapeHtml(heading)}</h3>
                <div class="award-cards-grid">${bodyHtml}</div>
            </section>
        `;
    }

    /**
     * Award card body shared by both datasets
     * @param {Array<[string, string]>} fields - [label, valueHtml] pairs
     * @param {string} description - Full description text ('' to omit)
     * @param {string} badgeHtml - Status/outcome HTML for the header
     * @param {string} title - Card heading (recipient name, caps)
     * @param {string} [subtitle] - Location line under the heading
     * @returns {string} HTML
     */
    renderAwardCard(fields, description, badgeHtml, title, subtitle = '') {
        const fieldHtml = fields
            .filter(([, value]) => value)
            .map(([label, value]) => `
                <div class="award-field">
                    <span class="award-label">${escapeHtml(label)}</span>
                    <span class="award-value">${value}</span>
                </div>
            `)
            .join('');

        // Description is one more field row (award-field carries the card's
        // padding), clamped with a toggle when long — the full text stays in
        // the DOM so it is findable and copyable without a round trip.
        const clamped = description.length > CARD_DESCRIPTION_CHARS;
        const descriptionHtml = description
            ? `
                <div class="award-field award-field--full">
                    <span class="award-label">Description</span>
                    <span class="award-value${clamped ? ' desc-clamp' : ''}">${escapeHtml(description)}</span>
                    ${clamped ? '<button type="button" class="desc-toggle">Show more</button>' : ''}
                </div>
            `
            : '';

        const subtitleHtml = subtitle
            ? `<p class="award-recipient-place">${escapeHtml(subtitle)}</p>`
            : '';

        return `
            <article class="award-card">
                <div class="award-card-header">
                    <div class="award-card-title">
                        <h4 class="award-recipient">${escapeHtml(title)}</h4>
                        ${subtitleHtml}
                    </div>
                    ${badgeHtml}
                </div>
                <div class="award-card-body">${fieldHtml}${descriptionHtml}</div>
            </article>
        `;
    }

    renderTerminationCard(row) {
        return this.renderCardFromModel(terminationCardModel(row));
    }

    renderClaimCard(row) {
        return this.renderCardFromModel(claimCardModel(row));
    }

    /**
     * Turn a card view-model (panel-views.js) into award-card markup
     *
     * The model carries data, not markup; the only rendering decisions made
     * here are the ones the model cannot know: linked values become anchors,
     * blank values drop their field row.
     *
     * @param {Object} model - terminationCardModel()/claimCardModel() result
     * @returns {string} HTML for the card
     */
    renderCardFromModel({ title, subtitle, badge, fields, description }) {
        return this.renderAwardCard(
            fields.map(({ label, text, url }) => [
                label,
                url ? renderAwardLink(text, url) : text ? escapeHtml(text) : ''
            ]),
            description,
            `<span class="${badge.className}">${escapeHtml(badge.label)}</span>`,
            title,
            subtitle
        );
    }

    /**
     * Wire the award-card description toggles (delegated, registered once)
     */
    initAwardCardInteractions() {
        const container = document.getElementById('district-groups');
        if (!container) return;

        container.addEventListener('click', (e) => {
            const btn = e.target.closest('.desc-toggle');
            if (!btn) return;

            const clamp = btn.parentElement?.querySelector('.desc-clamp');
            if (!clamp) return;

            btn.textContent = clamp.classList.toggle('expanded') ? 'Show less' : 'Show more';
        });
    }

}

globalThis.document?.addEventListener('DOMContentLoaded', () => {
    new CancellationsDashboard().init();
});
