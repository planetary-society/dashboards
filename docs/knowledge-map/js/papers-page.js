/**
 * The bibliography of one mission in one district
 *
 * Opened from a district's panel, in a new tab, at
 * #mission/<id>/districts/<code>. It lists every one of the mission's papers
 * with an author who worked in the district, as many as the panel counts,
 * newest first, oldest first or most cited first.
 */

import { escapeAttr, escapeHtml, pluralCount } from '../../shared/js/utils.js';
import {
    PAPER_ORDERS,
    buildRoute,
    citeAuthors,
    districtLabel,
    districtName,
    doiUrl,
    formatAsOf,
    formatPubdate,
    paperUrl,
    sortPapers
} from './knowledge-data.js';
import { renderAuthors, toggleAuthors } from './paper-markup.js';

export class PapersPage {
    /**
     * @param {string} sectionId - ID of the page's section in index.html
     */
    constructor(sectionId) {
        const section = document.getElementById(sectionId);
        this.title = section.querySelector('#papers-title');
        this.place = section.querySelector('#papers-district');
        this.back = section.querySelector('#papers-back');
        this.summary = section.querySelector('#papers-summary');
        this.sort = section.querySelector('#papers-sort');
        this.list = section.querySelector('#papers-list');
        this.source = section.querySelector('#papers-source');
        this.papers = [];

        this.sort.innerHTML = Object.entries(PAPER_ORDERS)
            .map(([value, label]) => `<option value="${value}">${escapeHtml(label)}</option>`).join('');
        this.sort.addEventListener('change', () => this.renderList());
        this.list.addEventListener('click', toggleAuthors);
    }

    /** While the mission's papers load */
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
     * @param {Object} options.mission - Entry of metadata.json's `missions`
     * @param {string} options.code - District code (e.g. 'NV-02')
     * @param {Array<Object>} options.papers - districtPapers() output
     * @param {number} options.citations - The district's citations, for the summary
     * @param {string} options.asOf - ISO date of the citation counts
     */
    show({ mission, code, papers, citations, asOf }) {
        this.setHeading(mission, code);
        this.papers = papers;
        this.sort.disabled = papers.length < 2;
        this.summary.innerHTML = papers.length
            ? `${pluralCount(papers.length, 'paper')} · ${pluralCount(citations, 'citation')}`
            : `No ${escapeHtml(mission.name)} paper lists an author who worked in this district.`;
        this.source.hidden = papers.length === 0;
        this.source.textContent = `Each paper lists at least one author who worked in the district. `
            + `Citations are lifetime citations by refereed papers, as of ${formatAsOf(asOf)}.`;
        this.renderList();
        this.title.focus({ preventScroll: true });
    }

    setHeading(mission, code) {
        this.title.textContent = mission && code
            ? `${districtLabel(code)} ${mission.name} Papers`
            : 'Papers';
        this.place.textContent = code ? districtName(code) : '';
        this.back.href = `#${buildRoute(mission?.id, code)}`;
    }

    setStatus(text) {
        this.papers = [];
        this.summary.textContent = text;
        this.sort.disabled = true;
        this.source.hidden = true;
        this.list.replaceChildren();
    }

    renderList() {
        this.list.innerHTML = sortPapers(this.papers, this.sort.value)
            .map(paper => this.renderPaper(paper)).join('');
    }

    renderPaper(paper) {
        const meta = [
            escapeHtml(citeAuthors(paper)),
            formatPubdate(paper),
            `<strong>${pluralCount(paper.citations, 'citation')}</strong>`,
            paper.doi ? `<a href="${escapeAttr(doiUrl(paper.doi))}" target="_blank" rel="noopener noreferrer">DOI: ${escapeHtml(paper.doi)}</a>` : ''
        ].filter(Boolean);
        return `
            <li class="km-paper">
                <a class="km-title" href="${escapeAttr(paperUrl(paper.bibcode))}" target="_blank" rel="noopener noreferrer">${escapeHtml(paper.title)}</a>
                <p class="km-meta">${meta.join(' · ')}</p>
                ${renderAuthors(paper)}
            </li>
        `;
    }
}
