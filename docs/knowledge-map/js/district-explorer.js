/**
 * Sidebar: every district in a table, then what one of them produced
 *
 * Extends the shared StateSelector, so the menu and map syncing behave as they
 * do on the NASA Science dashboard. Below the menu, a table lists every
 * district, alphabetically, with the chosen measure to sort by, as the
 * Cancellations Tracker lists its districts; choosing a state narrows it.
 * Each district links to its panel: its three most productive institutions and
 * its five most-cited papers, weighted by field, and a link to all its papers.
 * Everything comes from the page's view (see app.js), so with a mission chosen
 * it covers that mission's papers alone.
 */

import { StateSelector } from '../../shared/js/components/state-selector.js';
import { escapeAttr, escapeHtml, formatCount, groupBy, pluralCount } from '../../shared/js/utils.js';
import {
    buildRoute,
    districtLabel,
    districtName,
    formatAsOf,
    formatMetric,
    formatWeight,
    metricLabelHtml,
    noPapersText,
    paperUrl,
    papersRoute
} from './knowledge-data.js';
import { KnowledgeTable } from './knowledge-table.js';
import { renderAuthors, toggleAuthors } from './paper-markup.js';

/** The table's height; its header stays in view as it scrolls */
const TABLE_HEIGHT = 520;

export class DistrictExplorer extends StateSelector {
    /**
     * @param {string} containerId - ID of the container element
     * @param {Object} options - StateSelector's callbacks, plus:
     * @param {Object} options.metric - Entry of METRICS being mapped
     * @param {string} options.asOf - ISO date of the citation counts
     */
    constructor(containerId, options) {
        super(containerId, options);
        this.metric = options.metric;
        this.asOf = options.asOf;
        this.view = null;
        this.selectedDistrict = null;
        // The state whose table a district was opened from; null for every district
        this.returnState = null;
        this.table = null;
        // Set when the table was due while hidden: Grid.js sizes its columns
        // from the page, so it is drawn once the sidebar is in view
        this.tableDue = false;
    }

    /** The view's districts */
    get districts() {
        return this.view.rows;
    }

    /** @override */
    init(view) {
        this.view = view;
        super.init(view.rows);
        this.showTable();
        // Draws a table that fell due while its tab, or the whole map, was hidden
        new ResizeObserver(() => {
            if (this.tableDue && this.container.offsetWidth) this.refresh();
        }).observe(this.container);
    }

    /** @override Adds the panel's own buttons to the list's delegated clicks */
    render() {
        super.render();
        this.container.querySelector('#state-details').addEventListener('click', event => {
            if (event.target.closest('.km-back')) this.closeDistrict();
            else toggleAuthors(event);
        });
    }

    /** Use a newly chosen measure in whichever view is open */
    setMetric(metric) {
        this.metric = metric;
        this.refresh();
    }

    /** Show another view of the districts, keeping the place in it */
    setView(view) {
        this.view = view;
        this.districtsByState = groupBy(view.rows, 'state');
        this.refresh();
    }

    /** Redraw the open view in place */
    refresh() {
        if (this.selectedDistrict) this.renderDistrict(this.selectedDistrict);
        else this.showTable();
    }

    /**
     * Every district, alphabetically, in the chosen state if there is one; those
     * with no papers show 0. Each links to its panel, so it can also be opened
     * in a new tab.
     */
    showTable() {
        this.tableDue = !this.container.offsetWidth;
        if (this.tableDue) {
            this.setPanel('');
            return;
        }
        const { mission } = this.view;
        const rows = this.districts
            .filter(row => !this.selectedState || row.state === this.selectedState)
            .sort((a, b) => (a.district < b.district ? -1 : 1));
        if (rows.length === 0) {
            const where = this.selectedState ? escapeHtml(this.getStateName(this.selectedState)) : 'the United States';
            this.setPanel(`<p class="km-empty">No ${mission ? escapeHtml(mission.name) : 'NASA science mission'} paper could be traced to an institution in ${where}.</p>`);
            return;
        }

        this.setPanel('<div id="km-district-table" class="km-district-table"></div>');
        const metric = this.metric;
        this.table = new KnowledgeTable('km-district-table', {
            pagination: false, height: TABLE_HEIGHT, fixedHeader: true
        });
        this.table.render([
            {
                name: 'District',
                id: 'district',
                formatter: code => gridjs.html(
                    `<a href="#${escapeAttr(buildRoute(mission?.id, code))}" class="district-link">${escapeHtml(districtLabel(code))}</a>`
                )
            },
            {
                name: gridjs.html(metricLabelHtml(metric)),
                text: metric.label,
                id: metric.id,
                formatter: value => formatMetric(metric, value)
            }
        ], rows.map(row => [row.district, row[metric.id]]));
    }

    /** @override A state's districts, or straight to the district if it has one */
    selectState(stateAbbr) {
        this.selectedDistrict = null;
        super.selectState(stateAbbr);
        const districts = this.districtsByState[stateAbbr] ?? [];
        if (districts.length === 1) this.showDistrict(districts[0].district);
    }

    /** @override */
    renderStateDetails() {
        this.showTable();
    }

    /** @override From the map or a link */
    selectDistrictFromMap(code) {
        this.showDistrict(code);
    }

    /**
     * Open a district's panel, choosing its state first if need be
     * @param {string} code - District code (e.g. 'MD-04')
     */
    showDistrict(code) {
        if (!this.districts.some(row => row.district === code)) return;
        const stateAbbr = code.split('-')[0];
        // Back returns to the table this district was opened from
        if (!this.selectedDistrict) this.returnState = this.selectedState ?? null;
        // Set first: onStateSelect can then tell a step on the way here from a choice
        this.selectedDistrict = code;
        if (this.selectedState !== stateAbbr) super.selectState(stateAbbr);

        this.renderDistrict(code);
        this.options.onDistrictSelect(code);

        this.container.querySelector('.district-title').focus({ preventScroll: true });
        // Chosen from far down the table, or from the map above a stacked panel
        const panel = this.container.querySelector('#state-details');
        if (panel.getBoundingClientRect().top < 0 || this.isMobileDevice()) {
            panel.scrollIntoView({ block: 'start' });
        }
    }

    /** Whether Back returns to a state's table rather than every district's */
    returnsToState() {
        return Boolean(this.returnState) && (this.districtsByState[this.returnState]?.length ?? 0) > 1;
    }

    /** From a district back to the table it was opened from */
    closeDistrict() {
        const code = this.selectedDistrict;
        this.selectedDistrict = null;
        if (this.returnsToState()) this.selectState(this.returnState);
        else this.resetSelection();
        // Back to the district's link, once Grid.js has drawn the table, which
        // it does a moment later
        const focus = (tries = 40) => {
            const link = this.container.querySelector(`a.district-link[href$="#${code}"], a.district-link[href$="/${code}"]`);
            if (link) link.focus();
            else if (tries > 0 && !this.selectedDistrict) setTimeout(() => focus(tries - 1), 25);
        };
        focus();
    }

    /** @override */
    resetSelection() {
        this.selectedDistrict = null;
        super.resetSelection();
        this.showTable();
    }

    setPanel(html) {
        const panel = this.container.querySelector('#state-details');
        this.table?.destroy();
        this.table = null;
        panel.innerHTML = html;
        panel.style.display = 'block';
    }

    renderDistrict(code) {
        const row = this.districts.find(entry => entry.district === code);
        const { mission } = this.view;
        const summary = [pluralCount(row.papers, 'paper'), pluralCount(row.citations, 'citation')];
        if (this.metric.id !== 'papers' && this.metric.id !== 'citations') {
            summary.unshift(`${metricLabelHtml(this.metric)}: ${formatMetric(this.metric, row[this.metric.id])}`);
        }
        const back = this.returnsToState() ? `All ${this.getStateName(this.returnState)} districts` : 'All districts';

        this.setPanel(`
            <button type="button" class="back-btn km-back">
                <i class="bi bi-arrow-left" aria-hidden="true"></i>
                ${escapeHtml(back)}
            </button>
            <h2 class="district-title" tabindex="-1">${escapeHtml(districtLabel(code))}</h2>
            <p class="km-district-name">${escapeHtml(districtName(code))}</p>
            ${mission ? `<p class="km-only">${escapeHtml(mission.name)} papers only</p>` : ''}
            <p class="district-summary-stats">${summary.join(' · ')}</p>
            ${row.papers > 0 ? `
            <a class="btn btn-primary km-all-papers" href="#${escapeAttr(papersRoute(mission?.id, code))}" target="_blank" rel="noopener">
                View All ${escapeHtml(districtLabel(code))}${mission ? ` ${escapeHtml(mission.name)}` : ''} Papers
                <i class="bi bi-box-arrow-up-right" aria-hidden="true"></i><span class="sr-only"> (opens in a new tab)</span>
            </a>` : ''}
            ${this.renderDetails(row)}
        `);
    }

    renderDetails(row) {
        const { mission, details } = this.view;
        if (row.papers === 0) {
            const none = mission && noPapersText(mission);
            return `<p class="km-empty">${none ? escapeHtml(none) : `No ${mission ? escapeHtml(mission.name) : 'NASA science mission'} paper could be traced to an institution here.`}</p>`;
        }
        if (!details) {
            return '<div class="loading"><div class="loading-spinner"></div></div>';
        }
        const entry = details(row.geoid);
        if (!entry) {
            return '<p class="km-empty">This district’s institutions and papers could not be loaded. Please try refreshing the page.</p>';
        }
        return `
            <section aria-labelledby="km-institutions">
                <h3 id="km-institutions" class="km-subhead">Top institutions, by papers</h3>
                ${entry.institutions.length ? `
                <ol class="km-institutions">${entry.institutions.map(({ name, papers }) => `
                    <li>
                        <span class="km-institution">${escapeHtml(name)}</span>
                        <span class="km-count">${formatCount(papers)}</span>
                    </li>`).join('')}
                </ol>` : '<p class="km-empty">The papers name no institution here.</p>'}
            </section>
            <section aria-labelledby="km-papers">
                <h3 id="km-papers" class="km-subhead">Most-cited papers, weighted by field</h3>
                ${entry.papers.length ? `<ol class="km-papers">${entry.papers.map(paper => this.renderPaper(paper)).join('')}</ol>` : '<p class="km-empty">The records do not confirm who worked here on these papers.</p>'}
                <p class="km-source">Lifetime citations by refereed papers, as of ${formatAsOf(this.asOf)}.</p>
            </section>
        `;
    }

    renderPaper(paper) {
        return `
            <li class="km-paper">
                <a class="km-title" href="${escapeAttr(paperUrl(paper.bibcode))}" target="_blank" rel="noopener noreferrer">${escapeHtml(paper.title)}</a>
                <p class="km-meta">${paper.year} · <strong>${pluralCount(paper.citations, 'citation')}</strong> · ${formatWeight(paper.weight)}</p>
                ${renderAuthors(paper)}
            </li>
        `;
    }
}
