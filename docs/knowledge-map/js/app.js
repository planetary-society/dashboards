/**
 * NASA Knowledge Generation Map
 * Main entry point and dashboard-specific logic
 *
 * The page always shows a view: every mission together, or one mission. A view
 * holds the districts' measures and what their panels list, so the map, boxes,
 * sidebar and table read one object whichever it is.
 *
 * Routes: #maps (default) · #data · #about · bare district codes (#MD-04) ·
 * #mission/kepler · #mission/kepler/MD-04
 */

import { DATA_URLS, STATE_NAMES } from '../../shared/js/constants.js';
import {
    congressFileUrl,
    escapeHtml,
    fetchJSON,
    fetchText,
    formatCount,
    parseCSV
} from '../../shared/js/utils.js';
import { ValueBox } from '../../shared/js/components/value-box.js';
import { CardTabs, TabNavigation } from '../../shared/js/components/tabs.js';
import { HashRouter } from '../../shared/js/components/hash-router.js';
import { DataTable } from '../../shared/js/components/data-table.js';
import {
    METRICS,
    buildRoute,
    createKnowledgeValueBoxes,
    districtEntry,
    districtLabel,
    districtsToCsv,
    formatAsOf,
    formatMetric,
    measureDistricts,
    measurePapers,
    metricLabelHtml,
    missionPapers,
    packagePaper,
    papersByDistrict,
    parseRoute,
    processDistrictRows,
    rankByField,
    roundBreaks
} from './knowledge-data.js';
import { MetricMap } from './metric-map.js';
import { DistrictExplorer } from './district-explorer.js';
import { MissionExplorer } from './mission-explorer.js';

const TABS = { maps: 'summary-tab', data: 'data-tab', about: 'about-tab' };
const MISSION_PAPERS_LISTED = 5;

class KnowledgeMapDashboard {
    constructor() {
        this.metadata = null; // metadata.json: as-of date, Congress, missions, cutoffs
        this.metric = METRICS[0];
        this.national = null; // The view of every mission together
        this.view = null; // The view on the page
        this.missionViews = new Map(); // Mission id → promise of its view
        this.mission = null; // The mission chosen, whose view may still be loading
        this.tableView = null; // The view the Raw Data table shows

        // Components
        this.map = null;
        this.districtExplorer = null;
        this.missionExplorer = null;
        this.pageTabs = null;
        this.exploreTabs = null;
        this.router = null;
    }

    /**
     * Initialize the dashboard
     */
    async init() {
        let mapReady;
        try {
            this.initTabs();
            this.initMetricTabs();

            // metadata.json names the Congress, which picks the other files
            this.metadata = await fetchJSON(DATA_URLS.knowledgeMetadata);
            const { congress } = this.metadata;
            this.renderMetricNote();

            mapReady = this.initMap(congressFileUrl(DATA_URLS.districts, congress));
            this.metricsUrl = congressFileUrl(DATA_URLS.knowledgeDistrictMetrics, congress);
            // The panels' lists are the largest file, so nothing waits for them
            const details = fetchJSON(congressFileUrl(DATA_URLS.knowledgeDistrictDetails, congress))
                .catch(error => {
                    console.error('Could not load district details:', error);
                    return {};
                });

            const rows = processDistrictRows(parseCSV(await fetchText(this.metricsUrl)));
            this.national = { mission: null, rows, details: null, usPapers: this.metadata.papersWithUsAuthors };
            this.view = this.national;
            this.renderValueBoxes();
            this.fillPageText();

            await mapReady;
            this.updateMap();
            this.initExplorers();

            // The link may have named a tab, mission or district before there was data
            this.handleRoute(this.router.getCurrentRoute());

            const loaded = await details;
            this.national.details = geoid => loaded[geoid];
            if (this.view === this.national) this.districtExplorer.setView(this.national);
        } catch (error) {
            console.error('Dashboard initialization failed:', error);
            // Let the map finish first so its render can't replace the message
            await mapReady;
            this.showError(error.message || 'Unable to load dashboard data.');
        }
    }

    // --- Tabs and routes ----------------------------------------------------

    /**
     * Initialize tab navigation with hash-based routing
     */
    initTabs() {
        this.pageTabs = new TabNavigation('page-tabs', {
            onTabChange: tabId => {
                const tab = Object.keys(TABS).find(key => TABS[key] === tabId);
                // The Map tab returns to the mission and district open there
                this.router?.navigate(tab === 'maps' ? this.route() : tab, false);
                if (tab === 'data') this.ensureTableRendered();
            }
        });
        this.pageTabs.init();

        this.exploreTabs = new CardTabs('explore-tabs');
        this.exploreTabs.init();

        this.router = new HashRouter({
            defaultRoute: 'maps',
            onRouteChange: route => this.handleRoute(route)
        });
        this.router.init();
    }

    /** The hash of what the map shows now */
    route() {
        return buildRoute(this.mission?.id, this.districtExplorer?.selectedDistrict);
    }

    syncRoute() {
        if (this.pageTabs.getCurrentTab() === TABS.maps) this.router.navigate(this.route(), false);
    }

    /**
     * Show the tab, mission and district that a hash names
     */
    handleRoute(route) {
        const { tab, mission, district } = parseRoute(route);

        // Data and About leave the map as it was, to come back to
        if (tab === 'maps' && this.districtExplorer) {
            if (mission !== (this.mission?.id ?? null)) {
                const known = this.metadata.missions.some(({ id }) => id === mission);
                if (known) this.selectMission(mission);
                else if (this.mission) this.resetMission();
            }
            const open = this.districtExplorer.selectedDistrict;
            if (district && district !== open) this.openDistrict(district);
            // Browser Back, from a district to the state or mission it was opened from
            if (!district && open) this.districtExplorer.closeDistrict();
            if (!district && this.mission) this.exploreTabs.activateTab('explore-mission');
        }
        if (this.pageTabs.getCurrentTab() !== TABS[tab]) this.pageTabs.activateTab(TABS[tab]);
        else if (tab === 'data') this.ensureTableRendered();
    }

    // --- Map and measures ---------------------------------------------------

    /**
     * Build the measure menu above the map
     */
    initMetricTabs() {
        document.getElementById('metric-tabs').innerHTML = METRICS.map((metric, i) => `
            <button type="button" class="card-tab${i === 0 ? ' active' : ''}" data-tab="${metric.id}">${metricLabelHtml(metric)}</button>
        `).join('');

        new CardTabs('metric-tabs', {
            onTabChange: id => {
                this.metric = METRICS.find(metric => metric.id === id);
                this.renderMetricNote();
                this.updateMap();
                this.districtExplorer?.setMetric(this.metric);
                this.missionExplorer?.setMetric(this.metric);
            }
        }).init();
    }

    /**
     * Say what the chosen measure counts
     */
    renderMetricNote() {
        if (!this.metadata) return;
        document.getElementById('metric-note').innerHTML =
            this.metric.note(this.metadata.lastUpdated);
    }

    /**
     * Construct the map, wire its clicks to the sidebar, and start its download
     * @param {string} districtsUrl - Congress-numbered district boundaries
     * @returns {Promise<void>} Resolves when the map has rendered
     */
    initMap(districtsUrl) {
        this.map = new MetricMap('unified-map', this.metric);
        // The sidebar is built once the CSV loads; a click before then does nothing
        this.map.setStateClickHandler(state => {
            if (!this.districtExplorer) return;
            this.exploreTabs.activateTab('explore-district');
            this.districtExplorer.selectState(state);
        });
        this.map.setDistrictClickHandler(code => this.openDistrict(code));
        return this.map.init(districtsUrl);
    }

    /**
     * Color the map by the chosen measure
     */
    updateMap() {
        if (!this.map || !this.view) return;
        const { metric, view } = this;
        const mission = view.mission ? ` (${escapeHtml(view.mission.name)})` : '';
        const values = {};
        const hoverInfo = {};
        for (const row of view.rows) {
            const value = row[metric.id];
            values[row.geoid] = value;
            hoverInfo[row.geoid] = `
                <b>${escapeHtml(districtLabel(row.district))}</b>${mission}<br>
                ${metricLabelHtml(metric)}: ${value > 0 ? formatMetric(metric, value) : 'None'}
            `;
        }
        // One mission's numbers would all fall in the lightest of the usual steps
        this.map.setMetric(metric, view.mission ? roundBreaks(Object.values(values)) : undefined);
        this.map.setData(values, hoverInfo);
    }

    // --- Exploring ----------------------------------------------------------

    /**
     * Build the two sidebar explorers, by district and by mission
     */
    initExplorers() {
        const { missions, fields, lastUpdated } = this.metadata;
        this.districtExplorer = new DistrictExplorer('district-explorer', {
            metric: this.metric,
            asOf: lastUpdated,
            onStateSelect: state => {
                this.map.clearHighlight();
                this.map.zoomToState(state);
                // On the way to a district, whose own hash follows
                if (!this.districtExplorer.selectedDistrict) this.syncRoute();
            },
            onDistrictSelect: code => {
                this.map.highlightDistrict(code);
                this.syncRoute();
            },
            onReset: () => {
                this.map.resetZoom();
                this.syncRoute();
            }
        });
        this.districtExplorer.init(this.view);

        this.missionExplorer = new MissionExplorer('mission-explorer', {
            missions,
            fields,
            asOf: lastUpdated,
            onMissionSelect: id => this.selectMission(id),
            onDistrictSelect: code => this.openDistrict(code),
            onReset: () => this.resetMission()
        });
        this.missionExplorer.init();
        document.getElementById('mission-filter-reset')
            .addEventListener('click', () => this.resetMission());
    }

    /** Open a district's panel, from the map, a mission's list or a link */
    openDistrict(code) {
        if (!this.districtExplorer) return;
        this.exploreTabs.activateTab('explore-district');
        this.districtExplorer.showDistrict(code);
    }

    /**
     * Show only one mission's papers, across the page
     * @param {string} id - Mission ID
     */
    async selectMission(id) {
        const mission = this.metadata.missions.find(entry => entry.id === id);
        if (!mission || this.mission === mission) return;
        this.mission = mission;
        this.exploreTabs.activateTab('explore-mission');
        this.missionExplorer.showLoading(mission);
        this.syncRoute();

        if (!this.missionViews.has(id)) this.missionViews.set(id, this.loadMission(mission));
        try {
            const view = await this.missionViews.get(id);
            // Another choice may have been made while this one loaded
            if (this.mission === mission) this.setView(view);
        } catch (error) {
            console.error(`Could not load ${id}:`, error);
            this.missionViews.delete(id);
            if (this.mission !== mission) return;
            this.resetMission();
            this.missionExplorer.showError(mission);
        }
    }

    /** Go back to every mission together */
    resetMission() {
        this.mission = null;
        this.missionExplorer.showNone();
        this.setView(this.national);
        this.syncRoute();
    }

    /**
     * Load one mission's view. Its papers come from the file Science Mission
     * Impact publishes, so the two dashboards cannot disagree about citations;
     * where the authors worked comes from this one's data.
     * @param {Object} mission - Entry of metadata.json's `missions`
     * @returns {Promise<Object>}
     */
    async loadMission(mission) {
        const { fields, lastUpdated } = this.metadata;
        let papers = [];
        if (mission.papers > 0) {
            const [published, located] = await Promise.all([
                fetchJSON(`${DATA_URLS.missionImpactPapers}${mission.id}.json`),
                fetchJSON(`${DATA_URLS.knowledgeMissions}${mission.id}.json`)
            ]);
            papers = missionPapers(mission, published, located);
        }
        const byDistrict = papersByDistrict(papers);
        const entries = new Map();
        return {
            mission,
            rows: measureDistricts(this.national.rows, byDistrict, fields, lastUpdated, mission.division),
            details: geoid => {
                if (!entries.has(geoid)) {
                    entries.set(geoid, districtEntry(byDistrict.get(geoid) ?? [], geoid, fields));
                }
                return entries.get(geoid);
            },
            usPapers: papers.filter(paper => paper.places.length).length,
            totals: measurePapers(papers, fields, lastUpdated, mission.division),
            topPapers: rankByField(papers, fields)
                .slice(0, MISSION_PAPERS_LISTED)
                .map(({ paper, weight }) => ({
                    ...packagePaper(paper, weight),
                    districts: new Set(paper.places.map(([geoid]) => geoid)).size
                }))
        };
    }

    /**
     * Put a view on the page
     */
    setView(view) {
        this.view = view;
        this.updateMap();
        this.renderValueBoxes();
        this.districtExplorer.setView(view);
        if (view.mission) this.missionExplorer.show(view, this.metric);

        const name = view.mission?.name ?? '';
        document.getElementById('mission-filter').hidden = !view.mission;
        document.getElementById('mission-filter-name').textContent = name;
        document.getElementById('table-mission').textContent = name && `: ${name}`;
        if (this.pageTabs.getCurrentTab() === TABS.data) this.ensureTableRendered();
    }

    // --- Boxes, table and text ----------------------------------------------

    renderValueBoxes() {
        const { mission, rows, usPapers, totals } = this.view;
        const second = mission
            ? { title: 'citations, all papers', value: formatCount(totals.citations), icon: 'chat-quote' }
            : { title: 'NASA science missions', value: formatCount(this.metadata.missions.length), icon: 'rocket-takeoff' };
        ValueBox.render('value-boxes', createKnowledgeValueBoxes(rows, usPapers, second));
    }

    /**
     * Render the Raw Data table when its tab is open and the view has changed
     */
    ensureTableRendered() {
        if (!this.view || this.tableView === this.view) return;
        this.tableView = this.view;
        const { mission, rows } = this.view;

        const columns = [
            {
                name: 'District',
                id: 'district',
                formatter: code => gridjs.html(
                    `<a class="district-link" href="#${buildRoute(mission?.id, code)}">${districtLabel(code)}</a>`
                )
            },
            { name: 'State', id: 'state' },
            ...METRICS.map(metric => ({
                name: gridjs.html(metricLabelHtml(metric)),
                id: metric.id,
                formatter: value => formatMetric(metric, value)
            }))
        ];
        new DataTable('district-table', { pageSize: 20, search: true }).render(
            columns,
            [...rows]
                .sort((a, b) => b[METRICS[0].id] - a[METRICS[0].id])
                .map(row => [row.district, STATE_NAMES[row.state], ...METRICS.map(({ id }) => row[id])])
        );

        const link = document.getElementById('csv-download');
        if (link.href.startsWith('blob:')) URL.revokeObjectURL(link.href);
        link.href = mission
            ? URL.createObjectURL(new Blob([districtsToCsv(rows)], { type: 'text/csv' }))
            : this.metricsUrl;
        link.download = mission ? `${mission.id}-by-district.csv` : '';
    }

    /**
     * Put the data's dates and counts into the page's own text
     */
    fillPageText() {
        const { lastUpdated, missions, papers, papersWithUsAuthors, papersWithoutAffiliations } = this.metadata;
        const text = {
            'as-of': formatAsOf(lastUpdated),
            missions: formatCount(missions.length),
            papers: formatCount(papers),
            placed: formatCount(papersWithUsAuthors),
            unplaced: formatCount(papersWithoutAffiliations)
        };
        document.querySelectorAll('[data-fill]').forEach(el => {
            el.textContent = text[el.dataset.fill];
        });
        document.getElementById('last-updated-wrapper').hidden = false;
    }

    /**
     * Show error message in the map container
     * @param {string} message
     */
    showError(message) {
        const mapContainer = document.getElementById('unified-map');
        if (mapContainer) {
            mapContainer.innerHTML = `
                <div class="error-message">
                    <p><strong>Error loading dashboard:</strong></p>
                    <p>${escapeHtml(message)}</p>
                    <p>Please try refreshing the page.</p>
                </div>
            `;
        }
    }
}

document.addEventListener('DOMContentLoaded', () => {
    const dashboard = new KnowledgeMapDashboard();
    dashboard.init();
});
