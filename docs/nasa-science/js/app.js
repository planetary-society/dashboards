/**
 * NASA Science Spending Dashboard Application
 * Main entry point and dashboard-specific logic
 */

import { DATA_URLS } from '../../shared/js/constants.js';
import {
    parseCSV,
    formatCurrency,
    formatDate,
    fetchJSON,
    fetchText,
    escapeHtml,
    congressFileUrl
} from '../../shared/js/utils.js';
import { ValueBox, createScienceValueBoxes } from '../../shared/js/components/value-box.js';
import { TabNavigation } from '../../shared/js/components/tabs.js';
import { HashRouter } from '../../shared/js/components/hash-router.js';
import { ChoroplethMap } from '../../shared/js/components/choropleth-map.js';
import { DataTable } from '../../shared/js/components/data-table.js';
import { StateSelector } from '../../shared/js/components/state-selector.js';
import {
    extractFiscalYears,
    processScienceRows,
    fillMissingDistricts,
    computeScienceStats
} from './science-data.js';

class NASAScienceDashboard {
    constructor() {
        this.fiscalYears = []; // Descending (newest first)

        // Processed data
        this.districtData = [];
        this.stateData = [];
        this.lastUpdated = null; // ISO date from metadata.json
        this.congress = null; // Congress number from metadata.json (PDF filename prefix)
        this.tablesRendered = false;

        // Components
        this.districtMap = null;
        this.stateSelector = null;
        this.pageTabs = null;
        this.router = null;

        this.routeMap = {
            'maps': 'summary-tab',
            'data': 'data-tab',
            'about': 'about-tab'
        };
    }

    /**
     * Initialize the dashboard
     */
    async init() {
        let mapReady;
        try {
            this.initTabs();

            // Read metadata.json first (~50 bytes) to get the active Congress prefix
            // for the district boundaries, CSVs, and PDF links, plus lastUpdated.
            const metadata = await fetchJSON(DATA_URLS.scienceMetadata).catch(error => {
                console.warn('Could not fetch science metadata.json:', error);
                return null;
            });
            this.lastUpdated = metadata?.lastUpdated ?? null;
            this.congress = metadata?.congress ?? null;

            // Download the Congress-specific district GeoJSON and state outlines in
            // parallel with the CSVs so geometry never delays the headline numbers.
            mapReady = this.initMap(congressFileUrl(DATA_URLS.districts, this.congress));
            await this.loadData();

            this.renderValueBoxes();
            this.updateLastUpdated();

            // Wait for map geometry so absent districts can be filled with $0
            // for the sidebar list, hover tooltips, and Raw Data table.
            await mapReady;
            if (this.districtMap?.geojsonData?.features) {
                this.districtData = fillMissingDistricts(
                    this.districtData,
                    this.districtMap.geojsonData.features,
                    this.fiscalYears
                );
            }

            this.initStateSelector();

            // Render Raw Data tables lazily unless the user landed directly on #data
            if (this.pageTabs.getCurrentTab() === 'data-tab') {
                this.ensureTablesRendered();
            }

            this.districtMap.setData(...this.buildDistrictMapData());
        } catch (error) {
            console.error('Dashboard initialization failed:', error);
            // Let the map finish first so its render can't replace the message
            await mapReady;
            this.showError(error.message || 'Unable to load dashboard data.');
        }
    }

    /**
     * Initialize tab navigation with hash-based routing
     */
    initTabs() {
        this.pageTabs = new TabNavigation('page-tabs', {
            tabClass: 'page-tab',
            contentClass: 'tab-content',
            onTabChange: (tabId) => {
                const route = Object.entries(this.routeMap).find(([, t]) => t === tabId)?.[0];
                if (route && this.router) {
                    this.router.navigate(route, false);
                }
                if (tabId === 'data-tab') {
                    this.ensureTablesRendered();
                }
            }
        });
        this.pageTabs.init();

        this.router = new HashRouter({
            defaultRoute: 'maps',
            onRouteChange: (route) => {
                const tabId = this.routeMap[route] || this.routeMap['maps'];
                this.pageTabs.activateTab(tabId);
            }
        });
        this.router.init();
    }

    /**
     * Load CSV data from both district and state files
     */
    async loadData() {
        const [districtText, stateText] = await Promise.all([
            fetchText(congressFileUrl(DATA_URLS.scienceDistrict, this.congress)),
            fetchText(congressFileUrl(DATA_URLS.scienceState, this.congress))
        ]);

        const districtRaw = parseCSV(districtText);

        this.fiscalYears = extractFiscalYears(districtRaw[0]);
        if (this.fiscalYears.length === 0) {
            throw new Error('No fiscal year spending columns found in the dataset.');
        }

        const { districtData, stateData } =
            processScienceRows(districtRaw, parseCSV(stateText), this.fiscalYears);
        this.districtData = districtData;
        this.stateData = stateData;
    }

    /**
     * District averages and hover HTML keyed by GEOID, as setData() takes them
     * @returns {[Object, Object]} [dataMap, hoverInfo]
     */
    buildDistrictMapData() {
        const dataMap = {};
        const hoverInfo = {};

        for (const row of this.districtData) {
            dataMap[row.geoid] = row.average;
            hoverInfo[row.geoid] = `
                <b>${escapeHtml(row.district)}</b><br>
                Average Annual Obligations: ${formatCurrency(row.average, false)}
            `;
        }

        return [dataMap, hoverInfo];
    }

    /**
     * Render value boxes with summary statistics
     */
    renderValueBoxes() {
        const stats = computeScienceStats(this.districtData, this.stateData, this.fiscalYears);
        ValueBox.render('value-boxes', createScienceValueBoxes(stats));
        ValueBox.animateIn('value-boxes');
    }

    /**
     * Construct the district map, wire its clicks to the sidebar, and start
     * its geometry download
     * @returns {Promise<void>} Resolves when the map has rendered
     */
    initMap(districtsUrl = DATA_URLS.districts) {
        this.districtMap = new ChoroplethMap('unified-map', {
            colorScale: 'science',
            level: 'district',
            mapType: 'choropleth',
            showLegend: true,
            showStateBoundaries: true,
            ariaLabel: 'Choropleth map of average annual NASA Science spending by U.S. congressional district'
        });

        // The sidebar is built once the CSVs load; a click before then does nothing
        this.districtMap.setStateClickHandler((stateAbbr) => {
            this.stateSelector?.selectState(stateAbbr);
        });
        this.districtMap.setDistrictClickHandler((districtCode) => {
            this.stateSelector?.selectDistrictFromMap(districtCode);
            this.districtMap.highlightDistrict(districtCode);
        });

        return this.districtMap.init(districtsUrl);
    }

    /**
     * Lazily render Raw Data tables once data is loaded and the Data tab is visible
     */
    ensureTablesRendered() {
        if (this.tablesRendered || this.fiscalYears.length === 0) return;
        this.tablesRendered = true;

        this.renderSpendingTable('district-table', 'District', this.districtData);
        this.renderSpendingTable('state-table', 'State', this.stateData);
    }

    /**
     * Render a spending DataTable sorted by most recent fiscal year descending
     * @param {string} containerId - Table container element ID
     * @param {string} label - First column header; lowercased, the row key it shows
     * @param {Array<Object>} rows - District or state records
     */
    renderSpendingTable(containerId, label, rows) {
        const idKey = label.toLowerCase();
        const mostRecentFY = `fy${this.fiscalYears[0]}`;
        const sortedData = [...rows].sort((a, b) => b[mostRecentFY] - a[mostRecentFY]);

        const columns = [
            { name: label, id: idKey },
            ...this.fiscalYears.map(year => ({
                name: `FY ${year} ($)`,
                id: `fy${year}`,
                currency: true
            }))
        ];

        new DataTable(containerId, { pageSize: 20, pagination: true }).render(
            columns,
            sortedData.map(row => [
                row[idKey],
                ...this.fiscalYears.map(year => formatCurrency(row[`fy${year}`], false))
            ])
        );
    }

    /**
     * Initialize the state selector with map integration
     */
    initStateSelector() {
        this.stateSelector = new StateSelector('reports-table', {
            congress: this.congress,
            onStateSelect: (stateAbbr) => this.districtMap.zoomToState(stateAbbr),
            onDistrictSelect: (districtCode) => this.districtMap.highlightDistrict(districtCode),
            onReset: () => this.districtMap.resetZoom()
        });

        this.stateSelector.init(this.districtData, this.stateData);
    }

    /**
     * Update last updated date (from metadata.json) and fiscal year range
     */
    updateLastUpdated() {
        const lastUpdatedEl = document.getElementById('last-updated');
        if (lastUpdatedEl && this.lastUpdated) {
            // Local midnight, so the date doesn't shift a day west of UTC
            lastUpdatedEl.textContent = formatDate(`${this.lastUpdated}T00:00:00`, 'long');
            document.getElementById('last-updated-wrapper').hidden = false;
        }

        const fiscalYearRangeEl = document.getElementById('fiscal-year-range');
        if (fiscalYearRangeEl) {
            fiscalYearRangeEl.textContent = `${this.fiscalYears.at(-1)}-${this.fiscalYears[0]}`;
        }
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
    const dashboard = new NASAScienceDashboard();
    dashboard.init();
});
