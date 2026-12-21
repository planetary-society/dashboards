/**
 * The markup of a paper's local authors, shared by the district panel and the
 * bibliography of one mission in one district
 */

import { escapeHtml, formatCount, pluralCount } from '../../shared/js/utils.js';

/** Authors listed for each institution before "Show all" */
const AUTHORS_SHOWN = 6;

/** "C. L. Bennett, G. Hinshaw", with no line break inside a name */
const nameList = authors => escapeHtml(authors.map(name => name.replaceAll(' ', ' ')).join(', '));

/**
 * Who worked in the district, by host institution; or, where the records do
 * not say, only where
 * @param {Object} paper - With `local`, `localCount` and `authorCount`, or
 *   `localInstitutions` where `local` is null (knowledge-data's packageAuthors())
 */
export function renderAuthors(paper) {
    return paper.local ? renderLocalAuthors(paper) : renderUnknownAuthors(paper);
}

function renderUnknownAuthors({ authorCount, localInstitutions }) {
    return `
        <p class="km-empty">${localInstitutions.length ? `Local affiliation: ${escapeHtml(localInstitutions.join('; '))}. ` : ''}The
        records do not reliably show which of the ${authorCount == null ? '' : `${formatCount(authorCount)} `}authors worked
        here, so none are named.</p>
    `;
}

function renderLocalAuthors({ local, localCount, authorCount }) {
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

/**
 * Open or close a paper's full author list, for a delegated click handler
 * @param {Event} event
 * @returns {boolean} Whether the click was on a "Show all" button
 */
export function toggleAuthors(event) {
    const toggle = event.target.closest('.desc-toggle');
    if (!toggle) return false;
    const open = toggle.closest('.km-paper').classList.toggle('km-paper--open');
    toggle.setAttribute('aria-expanded', String(open));
    toggle.textContent = open ? 'Show fewer authors' : toggle.dataset.label;
    return true;
}
