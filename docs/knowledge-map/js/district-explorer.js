/**
 * Sidebar: choose a state, then a district, then read what it produced
 *
 * Extends the shared StateSelector, so the menu, list and map syncing behave as
 * they do on the NASA Science dashboard. The last step replaces that
 * dashboard's report download with a panel on the district: its three most
 * productive institutions and its five most-cited papers, weighted by field.
 * Everything comes from the page's view (see app.js), so with a mission chosen
 * it covers that mission's papers alone.
 */

import { StateSelector } from '../../shared/js/components/state-selector.js';
import { escapeAttr, escapeHtml, formatCount, groupBy, pluralCount } from '../../shared/js/utils.js';
import {
    districtLabel,
    districtName,
    formatAsOf,
    formatMetric,
    formatWeight,
    metricLabelHtml,
    paperUrl,
    topDistricts
} from './knowledge-data.js';

/** Authors listed for each institution before "Show all" */
const AUTHORS_SHOWN = 6;

/** "C. L. Bennett, G. Hinshaw", with no line break inside a name */
const nameList = authors => escapeHtml(authors.map(name => name.replaceAll(' ', '\u00a0')).join(', '));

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
    }

    /** The view's districts */
    get districts() {
        return this.view.rows;
    }

    /** @override */
    init(view) {
        this.view = view;
        super.init(view.rows);
        this.showNational();
    }

    /** @override Adds the panel's own buttons to the list's delegated clicks */
    render() {
        super.render();
        this.container.querySelector('#state-details').addEventListener('click', event => {
            if (event.target.closest('.km-back')) {
                this.closeDistrict();
                return;
            }
            const toggle = event.target.closest('.desc-toggle');
            if (toggle) {
                const open = toggle.closest('.km-paper').classList.toggle('km-paper--open');
                toggle.setAttribute('aria-expanded', String(open));
                toggle.textContent = open ? 'Show fewer authors' : toggle.dataset.label;
            }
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

    /** Markup for "Papers: ten highest districts (Kepler)" */
    heading(text) {
        const { mission } = this.view;
        return `${metricLabelHtml(this.metric)}: ${escapeHtml(text)}${mission ? ` (${escapeHtml(mission.name)})` : ''}`;
    }

    /** Redraw the open view in place */
    refresh() {
        if (this.selectedDistrict) this.renderDistrict(this.selectedDistrict);
        else if (this.selectedState) this.renderStateDetails(this.selectedState, this.districtsByState[this.selectedState]);
        else this.showNational();
    }

    /** The view before a state is chosen: the country's highest districts */
    showNational() {
        const rows = topDistricts(this.districts, this.metric);
        this.renderList(this.heading('ten highest districts'), rows);
    }

    /** @override A state's districts, or straight to the district if it has one */
    selectState(stateAbbr) {
        this.selectedDistrict = null;
        super.selectState(stateAbbr);
        const districts = this.districtsByState[stateAbbr] ?? [];
        if (districts.length === 1) this.showDistrict(districts[0].district);
    }

    /** @override */
    renderStateDetails(stateAbbr, districts = []) {
        const rows = [...districts].sort((a, b) => a.district.localeCompare(b.district));
        this.renderList(this.heading(`${this.getStateName(stateAbbr)} districts`), rows);
    }

    renderList(heading, rows) {
        this.setPanel(`
            <h2 class="km-subhead">${heading}</h2>
            ${rows.length ? `<div class="district-list km-list">${rows.map(row => this.renderDistrictItem(row)).join('')}</div>` : '<p class="km-empty">None.</p>'}
        `);
    }

    /** @override */
    renderDistrictItem(row) {
        const value = row[this.metric.id];
        return `
            <div class="district-item" data-district="${escapeAttr(row.district)}" role="button" tabindex="0">
                <span class="district-number">${escapeHtml(districtLabel(row.district))}</span>
                <span class="district-spending">${value > 0 ? formatMetric(this.metric, value) : 'None'}</span>
            </div>
        `;
    }

    /** @override From the list */
    selectDistrict(code) {
        this.showDistrict(code);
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
        // Set first: onStateSelect can then tell a step on the way here from a choice
        this.selectedDistrict = code;
        if (this.selectedState !== stateAbbr) super.selectState(stateAbbr);

        this.renderDistrict(code);
        this.options.onDistrictSelect(code);

        this.container.querySelector('.district-title').focus({ preventScroll: true });
        // Chosen from far down a list, or from the map above a stacked panel
        const panel = this.container.querySelector('#state-details');
        if (panel.getBoundingClientRect().top < 0 || this.isMobileDevice()) {
            panel.scrollIntoView({ block: 'start' });
        }
    }

    /** From a district back to its state's list, or the country's if it is the only one */
    closeDistrict() {
        const code = this.selectedDistrict;
        if (this.districtsByState[this.selectedState].length === 1) {
            this.resetSelection();
            return;
        }
        this.selectState(this.selectedState);
        this.container.querySelector(`.district-item[data-district="${code}"]`)?.focus();
    }

    /** @override */
    resetSelection() {
        this.selectedDistrict = null;
        super.resetSelection();
        this.showNational();
    }

    setPanel(html) {
        const panel = this.container.querySelector('#state-details');
        panel.innerHTML = html;
        panel.style.display = 'block';
    }

    renderDistrict(code) {
        const row = this.districts.find(entry => entry.district === code);
        const summary = [pluralCount(row.papers, 'paper'), pluralCount(row.citations, 'citation')];
        if (this.metric.id !== 'papers' && this.metric.id !== 'citations') {
            summary.unshift(`${metricLabelHtml(this.metric)}: ${formatMetric(this.metric, row[this.metric.id])}`);
        }

        this.setPanel(`
            ${this.districtsByState[row.state].length > 1 ? `
            <button type="button" class="back-btn km-back">
                <i class="bi bi-arrow-left" aria-hidden="true"></i>
                All ${escapeHtml(this.getStateName(row.state))} districts
            </button>` : ''}
            <h2 class="district-title" tabindex="-1">${escapeHtml(districtLabel(code))}</h2>
            <p class="km-district-name">${escapeHtml(districtName(code))}</p>
            ${this.view.mission ? `<p class="km-only">${escapeHtml(this.view.mission.name)} papers only</p>` : ''}
            <p class="district-summary-stats">${summary.join(' · ')}</p>
            ${this.renderDetails(row)}
        `);
    }

    renderDetails(row) {
        const { mission, details } = this.view;
        if (row.papers === 0) {
            return `<p class="km-empty">No ${mission ? escapeHtml(mission.name) : 'NASA science mission'} paper in this collection lists an author who worked here.</p>`;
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
                ${paper.local ? this.renderLocalAuthors(paper) : this.renderUnknownAuthors(paper)}
            </li>
        `;
    }

    renderUnknownAuthors({ authorCount, localInstitutions }) {
        return `
            <p class="km-empty">${localInstitutions.length ? `Local affiliation: ${escapeHtml(localInstitutions.join('; '))}. ` : ''}The
            records do not reliably show which of the ${formatCount(authorCount)} authors worked
            here, so none are named.</p>
        `;
    }

    renderLocalAuthors({ local, localCount, authorCount }) {
        const all = `Show all ${formatCount(localCount)} local authors`;
        const shortened = local.some(({ authors }) => authors.length > AUTHORS_SHOWN);
        return `
            <p class="km-authors-label">${formatCount(localCount)} of ${pluralCount(authorCount, 'author')} worked here:</p>
            <ul class="km-hosts">${local.map(({ institution, authors }) => {
                const rest = authors.slice(AUTHORS_SHOWN);
                return `
                <li>
                    <span class="km-host">${institution ? escapeHtml(institution) : 'Institution not named'}</span>
                    <span class="km-names">${nameList(authors.slice(0, AUTHORS_SHOWN))}${rest.length ? `<span class="km-more"> and ${formatCount(rest.length)} more</span><span class="km-rest">, ${nameList(rest)}</span>` : ''}</span>
                </li>`;
            }).join('')}
            </ul>
            ${shortened ? `<button type="button" class="desc-toggle" aria-expanded="false" data-label="${all}">${all}</button>` : ''}
        `;
    }
}
