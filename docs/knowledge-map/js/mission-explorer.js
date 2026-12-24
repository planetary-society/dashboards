/**
 * Sidebar: choose one of the missions, then read what its papers show
 *
 * The choice filters the whole page, so this reports it through callbacks and
 * leaves the map, boxes and table to app.js. The panel covers all the mission's
 * papers, wherever their authors worked, as Science Mission Impact does.
 */

import { escapeAttr, escapeHtml, formatCount, pluralCount } from '../../shared/js/utils.js';
import {
    METRICS,
    districtLabel,
    formatAsOf,
    formatMetric,
    formatWeight,
    metricLabelHtml,
    noPapersText,
    paperUrl,
    topDistricts
} from './knowledge-data.js';

export class MissionExplorer {
    /**
     * @param {string} containerId - ID of the container element
     * @param {Object} options
     * @param {Array<Object>} options.missions - metadata.json `missions`
     * @param {Object} options.fields - metadata.json `fields`
     * @param {string} options.asOf - ISO date of the citation counts
     * @param {Function} options.onMissionSelect - Called with a mission ID
     * @param {Function} options.onDistrictSelect - Called with a district code
     * @param {Function} options.onReset - Called when the choice is cleared
     */
    constructor(containerId, options) {
        this.container = document.getElementById(containerId);
        this.options = options;
        this.select = null; // Tom Select, or null when falling back to the native menu
        this.view = null;
    }

    init() {
        const { missions, fields } = this.options;
        const groups = Object.entries(fields).map(([slug, { name }]) => ({
            slug,
            name,
            missions: missions
                .filter(mission => mission.division === slug)
                .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))
        }));

        this.container.innerHTML = `
            <div class="state-selector">
                <div class="state-selector-row">
                    <label for="mission-select" class="selector-label">Select a Mission</label>
                    <div class="state-select-wrapper">
                        <select id="mission-select" placeholder="Type or select..." autocomplete="off">
                            <option value="">Choose a mission...</option>
                            ${groups.map(group => `
                            <optgroup label="${escapeAttr(group.name)}">${group.missions.map(mission => `
                                <option value="${escapeAttr(mission.id)}">${escapeHtml(mission.name)}</option>`).join('')}
                            </optgroup>`).join('')}
                        </select>
                        <button type="button" class="reset-btn-inline" id="reset-mission" hidden>View All</button>
                    </div>
                </div>
                <div id="mission-details" class="state-details"></div>
            </div>
        `;
        this.container.querySelector('#reset-mission')
            .addEventListener('click', () => this.options.onReset());

        const details = this.container.querySelector('#mission-details');
        const activate = event => {
            if (event.type === 'keydown' && event.key !== 'Enter' && event.key !== ' ') return;
            const item = event.target.closest('.district-item[data-district]');
            if (!item) return;
            event.preventDefault();
            this.options.onDistrictSelect(item.dataset.district);
        };
        details.addEventListener('click', activate);
        details.addEventListener('keydown', activate);

        this.initSelect(groups);
        this.showNone();
    }

    /** Tom Select on the menu, matching full names too; the native menu without it */
    initSelect(groups) {
        const element = this.container.querySelector('#mission-select');
        if (typeof TomSelect === 'undefined') {
            element.addEventListener('change', ({ target }) => {
                if (target.value) this.options.onMissionSelect(target.value);
                else this.options.onReset();
            });
            return;
        }

        const missions = new Map(groups.flatMap(group => group.missions).map(mission => [mission.id, mission]));
        this.select = new TomSelect(element, {
            create: false,
            maxOptions: null,
            placeholder: 'Type or select a mission...',
            searchField: ['text', 'fullName'],
            controlInput: '<input type="search" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-lpignore="true" data-1p-ignore="true">',
            onInitialize() {
                for (const option of Object.values(this.options)) {
                    option.fullName = missions.get(option.value)?.fullName ?? '';
                }
            },
            render: {
                option: ({ value, text }, escape) => `
                    <div class="state-option">
                        <span class="state-name">${escape(text)}</span>
                        <span class="district-count">${pluralCount(missions.get(value)?.papers ?? 0, 'paper')}</span>
                    </div>`
            },
            onChange: value => {
                if (value) this.options.onMissionSelect(value);
            }
        });
        this.select.control_input?.setAttribute('aria-label', 'Select a mission');
    }

    /** Point the menu at a mission ('' for none) without reporting a choice */
    sync(id) {
        if (this.select) {
            if (!id) this.select.clear(true);
            else if (this.select.getValue() !== id) this.select.setValue(id, true);
            this.select.blur();
        } else {
            this.container.querySelector('#mission-select').value = id;
        }
        this.container.querySelector('#reset-mission').hidden = !id;
    }

    setPanel(html) {
        this.container.querySelector('#mission-details').innerHTML = html;
    }

    /** Before a mission is chosen */
    showNone() {
        this.view = null;
        this.sync('');
        this.setPanel(`
            <p class="km-empty">Choose one of ${formatCount(this.options.missions.length)} NASA science missions to
            show only its papers on the map, in the district panels, and in the data table.</p>
        `);
    }

    showLoading(mission) {
        this.view = null;
        this.sync(mission.id);
        this.setPanel('<div class="loading"><div class="loading-spinner"></div></div>');
    }

    showError(mission) {
        this.setPanel(`
            <p class="km-empty">The papers of ${escapeHtml(mission.name)} could not be loaded. Please try again.</p>
        `);
    }

    /**
     * Show a mission's measures, highest districts and most-cited papers
     * @param {Object} view - app.js's view of one mission
     * @param {Object} metric - Entry of METRICS being mapped
     */
    show(view, metric) {
        this.view = view;
        this.metric = metric;
        const { mission, totals, usPapers } = view;
        const division = this.options.fields[mission.division].name;
        this.sync(mission.id);

        this.setPanel(`
            <h2 class="district-title">${escapeHtml(mission.name)}</h2>
            <p class="km-district-name">${mission.fullName === mission.name ? '' : `${escapeHtml(mission.fullName)}<br>`}${escapeHtml(division)}, launched in ${mission.launchYear}</p>
            ${totals.papers === 0 ? `
            <p class="km-empty">${escapeHtml(noPapersText(mission))}</p>` : `
            <section aria-labelledby="km-mission-measures">
                <h3 id="km-mission-measures" class="km-subhead">Worldwide citation metrics</h3>
                <dl class="km-measures">${METRICS.map(entry => `
                    <div><dt>${metricLabelHtml(entry)}</dt><dd>${formatMetric(entry, totals[entry.id])}</dd></div>`).join('')}
                </dl>
                <p class="km-source">All ${pluralCount(totals.papers, 'paper')}, ${formatCount(usPapers)} of them mapped to districts in the 50 states and Washington, D.C.</p>
            </section>
            ${this.renderDistricts(view, metric)}
            <section aria-labelledby="km-mission-papers">
                <h3 id="km-mission-papers" class="km-subhead">Most-cited papers worldwide, weighted by field</h3>
                <ol class="km-papers">${view.topPapers.map(paper => this.renderPaper(paper)).join('')}</ol>
                <p class="km-source">Lifetime citations by refereed papers, as of ${formatAsOf(this.options.asOf)}.</p>
            </section>`}
            <p class="km-more-link"><a href="../science-mission-impact/${mission.division}/${escapeAttr(mission.id)}/lifetime/">More about ${escapeHtml(mission.name)}’s cost and research</a></p>
        `);
    }

    /** Redraw for a newly chosen measure */
    setMetric(metric) {
        if (this.view) this.show(this.view, metric);
    }

    renderDistricts({ rows }, metric) {
        const highest = topDistricts(rows, metric);
        return `
            <section aria-labelledby="km-mission-districts">
                <h3 id="km-mission-districts" class="km-subhead">${metricLabelHtml(metric)}: highest districts</h3>
                ${highest.length ? `
                <div class="district-list km-list">${highest.map(row => `
                    <div class="district-item" data-district="${escapeAttr(row.district)}" role="button" tabindex="0">
                        <span class="district-number">${escapeHtml(districtLabel(row.district))}</span>
                        <span class="district-spending">${formatMetric(metric, row[metric.id])}</span>
                    </div>`).join('')}
                </div>` : '<p class="km-empty">None.</p>'}
            </section>
        `;
    }

    renderPaper({ bibcode, title, year, citations, weight, districts }) {
        return `
            <li class="km-paper">
                <a class="km-title" href="${escapeAttr(paperUrl(bibcode))}" target="_blank" rel="noopener noreferrer">${escapeHtml(title)}</a>
                <p class="km-meta">${year} · <strong>${pluralCount(citations, 'citation')}</strong> · ${formatWeight(weight)}</p>
                <p class="km-authors-label">${districts
                    ? `Authors in ${pluralCount(districts, 'congressional district')}`
                    : 'No district assignment'}</p>
            </li>
        `;
    }
}
