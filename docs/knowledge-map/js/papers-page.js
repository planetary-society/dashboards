/**
 * The bibliography of a district: every paper with an author who worked there,
 * of one mission or of every one
 *
 * Opened from a district's panel, in a new tab, at #districts/<code> or
 * #mission/<id>/districts/<code>. It lists as many papers as the panel counts,
 * newest first, oldest first or most cited first, BATCH at a time. With every
 * mission, each paper names its missions, and a menu narrows the list to one.
 */

import { escapeAttr, escapeHtml, formatCount, pluralCount } from '../../shared/js/utils.js';
import {
    PAPER_ORDERS,
    buildRoute,
    citeAuthors,
    districtLabel,
    districtName,
    doiUrl,
    formatAsOf,
    formatPubdate,
    missionCounts,
    noPapersText,
    paperUrl,
    sortPapers
} from './knowledge-data.js';
import { renderAuthors, toggleAuthors } from './paper-markup.js';

/** Papers drawn at a time; the largest district has more than 18,000 */
const BATCH = 200;

export class PapersPage {
    /**
     * @param {string} sectionId - ID of the page's section in index.html
     */
    constructor(sectionId) {
        const section = document.getElementById(sectionId);
        const find = id => section.querySelector(`#${id}`);
        this.title = find('papers-title');
        this.place = find('papers-district');
        this.back = find('papers-back');
        this.summary = find('papers-summary');
        this.sort = find('papers-sort');
        this.filter = find('papers-mission');
        this.filterLabel = find('papers-mission-label');
        this.list = find('papers-list');
        this.moreRow = find('papers-more-row');
        this.shownText = find('papers-shown');
        this.more = find('papers-more');
        this.source = find('papers-source');

        this.papers = []; // Every paper of the page
        this.ordered = []; // Those the menu chose, in the chosen order
        this.shown = 0;
        this.missionNames = null; // Mission id → name, with every mission

        this.sort.innerHTML = Object.entries(PAPER_ORDERS)
            .map(([value, label]) => `<option value="${value}">${escapeHtml(label)}</option>`).join('');
        this.sort.addEventListener('change', () => this.renderList());
        this.filter.addEventListener('change', () => this.renderList());
        this.more.addEventListener('click', () => this.showMore(true));
        this.list.addEventListener('click', toggleAuthors);
    }

    /** While the papers load */
    showLoading(mission = null, code = null) {
        this.setHeading(mission, code);
        this.setStatus('Loading papers…');
    }

    /** In place of the list, when there is none to show */
    showMessage(text) {
        this.setStatus(text);
    }

    /**
     * Show the bibliography
     * @param {Object} options
     * @param {Object|null} options.mission - Entry of metadata.json's `missions`;
     *   null for every mission
     * @param {string} options.code - District code (e.g. 'NV-02')
     * @param {Array<Object>} options.papers - districtPapers() output
     * @param {number} options.citations - The district's citations, for the summary
     * @param {string} options.asOf - ISO date of the citation counts
     * @param {Map<string, string>} [options.missionNames] - Mission id → name,
     *   to name each paper's missions when there is no one mission
     */
    show({ mission, code, papers, citations, asOf, missionNames = null }) {
        this.setHeading(mission, code);
        this.papers = papers;
        this.missionNames = mission ? null : missionNames;
        this.sort.value = Object.keys(PAPER_ORDERS)[0];
        this.sort.disabled = papers.length < 2;
        this.fillMissionMenu();

        const whose = mission ? escapeHtml(mission.name) : 'NASA science mission';
        const none = mission && noPapersText(mission);
        this.summary.innerHTML = papers.length
            ? `${pluralCount(papers.length, 'paper')} · ${pluralCount(citations, 'citation')}`
            : none ? escapeHtml(none) : `No ${whose} paper could be traced to an institution in this district.`;
        this.source.hidden = papers.length === 0;
        this.source.textContent = 'Each paper has at least one affiliation mapped to this district'
            + `${mission ? '' : '. A paper from several missions is listed once'}. `
            + `Citations are lifetime citations by refereed papers, as of ${formatAsOf(asOf)}.`;
        this.renderList();
        this.title.focus({ preventScroll: true });
    }

    /** The menu of missions, alphabetically, each with its papers here */
    fillMissionMenu() {
        const counts = this.missionNames ? missionCounts(this.papers) : new Map();
        const name = id => this.missionNames?.get(id) ?? id;
        this.filter.innerHTML = '<option value="">All missions</option>' + [...counts]
            .sort(([a], [b]) => name(a).localeCompare(name(b), 'en'))
            .map(([id, count]) => `<option value="${escapeAttr(id)}">${escapeHtml(name(id))} (${formatCount(count)})</option>`)
            .join('');
        this.filterLabel.hidden = counts.size < 2;
    }

    setHeading(mission, code) {
        this.title.textContent = code
            ? `${districtLabel(code)}${mission ? ` ${mission.name}` : ''} Papers`
            : 'Papers';
        this.place.textContent = code ? districtName(code) : '';
        this.back.href = `#${buildRoute(mission?.id, code)}`;
    }

    setStatus(text) {
        this.papers = [];
        this.ordered = [];
        this.summary.textContent = text;
        this.sort.disabled = true;
        this.filterLabel.hidden = true;
        this.moreRow.hidden = true;
        this.source.hidden = true;
        this.list.replaceChildren();
    }

    /** Start the list again, after a new order or mission */
    renderList() {
        const chosen = this.filter.value;
        const papers = chosen ? this.papers.filter(({ missions }) => missions?.includes(chosen)) : this.papers;
        this.ordered = sortPapers(papers, this.sort.value);
        this.shown = 0;
        this.list.replaceChildren();
        this.showMore(false);
    }

    /**
     * Draw the next batch
     * @param {boolean} asked - From the button: focus moves to the first new paper
     */
    showMore(asked) {
        const next = this.ordered.slice(this.shown, this.shown + BATCH);
        this.list.insertAdjacentHTML('beforeend', next.map(paper => this.renderPaper(paper)).join(''));
        if (asked) this.list.children[this.shown]?.querySelector('.km-title').focus({ preventScroll: true });
        this.shown += next.length;

        const total = this.ordered.length;
        const chosen = this.filter.value;
        this.moreRow.hidden = total <= BATCH && !chosen;
        const noun = `${chosen ? `${this.missionNames?.get(chosen) ?? chosen} ` : ''}paper${total === 1 ? '' : 's'}`;
        this.shownText.textContent = this.shown < total
            ? `Showing ${formatCount(this.shown)} of ${formatCount(total)} ${noun}`
            : `Showing ${total === 1 ? '' : 'all '}${formatCount(total)} ${noun}`;
        const rest = total - this.shown;
        this.more.hidden = rest === 0;
        this.more.textContent = `Show ${formatCount(Math.min(BATCH, rest))} more`;
    }

    renderPaper(paper) {
        const meta = [
            escapeHtml(citeAuthors(paper)),
            formatPubdate(paper),
            `<strong>${pluralCount(paper.citations, 'citation')}</strong>`,
            paper.doi ? `<a href="${escapeAttr(doiUrl(paper.doi))}" target="_blank" rel="noopener noreferrer">DOI: ${escapeHtml(paper.doi)}</a>` : ''
        ].filter(Boolean);
        const missions = this.missionNames && paper.missions?.length
            ? `<p class="km-meta km-paper-missions">${paper.missions.length > 1 ? 'Missions' : 'Mission'}: ${escapeHtml(paper.missions.map(id => this.missionNames.get(id) ?? id).join(', '))}</p>`
            : '';
        return `
            <li class="km-paper">
                <a class="km-title" href="${escapeAttr(paperUrl(paper.bibcode))}" target="_blank" rel="noopener noreferrer">${escapeHtml(paper.title)}</a>
                <p class="km-meta">${meta.join(' · ')}</p>
                ${missions}
                ${renderAuthors(paper)}
            </li>
        `;
    }
}
