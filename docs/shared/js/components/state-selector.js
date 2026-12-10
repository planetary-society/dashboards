/**
 * State Selector Component
 * Provides autocomplete state selection with district drill-down for economic impact reports
 */

import { STATE_NAMES } from '../constants.js';
import {
    groupBy,
    formatCurrency,
    impactReportUrl,
    hasImpactReport
} from '../utils.js';

export class StateSelector {
    /**
     * Create a state selector component
     * @param {string} containerId - ID of the container element
     * @param {Object} options - Configuration options
     * @param {Function} options.onStateSelect - Callback when state is selected (stateAbbr, districts)
     * @param {Function} options.onDistrictSelect - Callback when district is selected (districtCode)
     * @param {Function} options.onReset - Callback when selection is reset
     */
    constructor(containerId, options = {}) {
        this.container = document.getElementById(containerId);
        this.options = {
            onStateSelect: options.onStateSelect || (() => {}),
            onDistrictSelect: options.onDistrictSelect || (() => {}),
            onReset: options.onReset || (() => {}),
            congress: options.congress ?? null
        };

        this.districtsByState = {};
        this.stateByAbbr = {};

        this.stateSelect = null; // Tom Select instance (or null when falling back to native <select>)
        this.selectedState = null;
    }

    /**
     * Initialize with data
     * @param {Array} districtData - Array of district data objects
     * @param {Array} [stateData=[]] - Optional array of state data objects for statewide totals
     */
    init(districtData, stateData = []) {
        if (!this.container) return;

        this.districtsByState = groupBy(districtData, 'state');
        this.stateByAbbr = Object.fromEntries(stateData.map(row => [row.state, row]));

        this.render();
        this.initStateSelect();
    }

    /**
     * Render the component HTML and attach delegated listeners
     */
    render() {
        this.container.innerHTML = `
            <div class="state-selector">
                <div class="state-selector-row">
                    <label for="state-select" class="selector-label">
                        Select Your State
                    </label>
                    <div class="state-select-wrapper">
                        <select id="state-select" placeholder="Type or select..." autocomplete="off">
                            <option value="">Choose a state...</option>
                        </select>
                        <button type="button" class="reset-btn-inline" id="reset-selection"
                                style="display: none;">
                            View All
                        </button>
                    </div>
                </div>

                <div id="state-details" class="state-details" style="display: none;">
                    <!-- Populated when state is selected -->
                </div>
            </div>
        `;

        this.populateStateOptions();

        this.container.querySelector('#reset-selection')
            .addEventListener('click', () => this.resetSelection());

        // One delegated handler for district clicks and keyboard activation
        const activate = (e) => {
            if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return;
            if (e.target.closest('.district-download')) return;
            const item = e.target.closest('.district-item[data-district]');
            if (item) {
                e.preventDefault();
                this.selectDistrict(item.dataset.district);
            }
        };
        const detailsEl = this.container.querySelector('#state-details');
        detailsEl.addEventListener('click', activate);
        detailsEl.addEventListener('keydown', activate);
    }

    /**
     * Populate state dropdown options
     */
    populateStateOptions() {
        const select = this.container.querySelector('#state-select');
        const states = Object.keys(this.districtsByState).sort();

        states.forEach(state => {
            const option = document.createElement('option');
            option.value = state;
            option.textContent = this.getStateName(state);
            select.appendChild(option);
        });
    }

    /**
     * Initialize Tom Select on the state dropdown, falling back to native <select> if unavailable
     */
    initStateSelect() {
        const selectEl = this.container.querySelector('#state-select');

        if (typeof TomSelect === 'undefined') {
            selectEl.addEventListener('change', (e) => {
                if (e.target.value) {
                    this.selectState(e.target.value);
                } else {
                    this.resetSelection();
                }
            });
            return;
        }

        this.stateSelect = new TomSelect(selectEl, {
            create: false,
            sortField: { field: 'text', direction: 'asc' },
            maxOptions: 60,
            placeholder: 'Type or select a state...',
            controlInput: '<input type="search" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-lpignore="true" data-1p-ignore="true">',
            render: {
                option: (data, escape) => {
                    const districtCount = this.districtsByState[data.value]?.length || 0;
                    return `<div class="state-option">
                        <span class="state-name">${escape(data.text)}</span>
                        <span class="district-count">${districtCount} district${districtCount !== 1 ? 's' : ''}</span>
                    </div>`;
                },
                item: function(data, escape) {
                    return `<div class="state-item">${escape(data.text)}</div>`;
                }
            },
            onChange: (value) => {
                if (value) {
                    this.selectState(value);
                }
            }
        });

        const inputEl = this.stateSelect.control_input;
        if (inputEl) {
            inputEl.setAttribute('autocomplete', 'off');
            inputEl.setAttribute('name', 'state-search-' + Date.now());
        }
    }

    /**
     * Point the dropdown at a state ('' to clear) without firing its change handler
     * @private
     */
    _syncDropdown(value) {
        if (!this.stateSelect) {
            this.container.querySelector('#state-select').value = value;
        } else if (!value) {
            this.stateSelect.clear(true);
        } else if (this.stateSelect.getValue() !== value) {
            this.stateSelect.setValue(value, true);
        }
    }

    /**
     * Handle state selection (from the dropdown or the map)
     * @param {string} stateAbbr - Two-letter state abbreviation
     */
    selectState(stateAbbr) {
        this.selectedState = stateAbbr;
        this._syncDropdown(stateAbbr);

        const districts = this.districtsByState[stateAbbr] || [];

        this.container.querySelector('#reset-selection').style.display = 'inline-flex';

        this.renderStateDetails(stateAbbr, districts);

        if (this.stateSelect) {
            this.stateSelect.blur();
        }

        if (this.isMobileDevice()) {
            setTimeout(() => {
                this.container.querySelector('#state-details')
                    .scrollIntoView({ behavior: 'smooth', block: 'start' });
            }, 150);
        }

        this.options.onStateSelect(stateAbbr, districts);
    }

    /**
     * Render state details panel
     * @param {string} stateAbbr - State abbreviation
     * @param {Array} districts - Array of district data for this state
     */
    renderStateDetails(stateAbbr, districts) {
        const detailsEl = this.container.querySelector('#state-details');

        // At-large-only states get just the statewide report, which covers the one district
        const isAtLargeOnly = districts.length === 1 &&
            districts[0].district.split('-')[1] === '00';

        const districtNum = d => parseInt(d.district.split('-')[1], 10) || 0;
        const sortedDistricts = [...districts].sort((a, b) => districtNum(a) - districtNum(b));

        const stateRow = this.stateByAbbr[stateAbbr];
        const stateSpendingHtml = stateRow
            ? `<span class="district-spending">${formatCurrency(stateRow.average, true)}/yr</span>`
            : '';
        const hasStateReport = stateRow ? hasImpactReport(stateRow) : true;

        detailsEl.innerHTML = `
            <div class="district-list-header">
                <div class="district-item district-item--state">
                    <div class="district-info">
                        <span class="district-number">Statewide</span>
                        ${stateSpendingHtml}
                    </div>
                    ${hasStateReport
                        ? `<a href="${impactReportUrl(stateAbbr, undefined, undefined, this.options.congress)}" target="_blank" rel="noopener noreferrer" class="district-download">
                            <i class="bi bi-download" aria-hidden="true"></i>
                            Download
                          </a>`
                        : `<span class="district-insufficient">Insufficient data</span>`
                    }
                </div>
            </div>
            ${isAtLargeOnly ? '' : `
            <div class="district-list">
                ${sortedDistricts.map(d => this.renderDistrictItem(d)).join('')}
            </div>`}
        `;

        detailsEl.style.display = 'block';
    }

    /**
     * Render a single district item
     * @param {Object} district - District data object
     * @returns {string} HTML string
     */
    renderDistrictItem(district) {
        const num = district.district.split('-')[1].padStart(2, '0');
        const stateAbbr = district.state;
        const reportUrl = impactReportUrl(stateAbbr, num, undefined, this.options.congress);
        const displayCode = num === '00' ? `${stateAbbr} At-Large` : `${stateAbbr}-${num}`;
        const hasReport = hasImpactReport(district);

        return `
            <div class="district-item" data-district="${district.district}" role="button" tabindex="0">
                <div class="district-info">
                    <span class="district-number">${displayCode}</span>
                    <span class="district-spending">${formatCurrency(district.average, true)}/yr</span>
                </div>
                ${hasReport
                    ? `<a href="${reportUrl}" target="_blank" rel="noopener noreferrer" class="district-download"
                         title="Download report for ${displayCode}">
                        <i class="bi bi-download" aria-hidden="true"></i>
                        Download
                      </a>`
                    : `<span class="district-insufficient">Insufficient data</span>`
                }
            </div>
        `;
    }

    /**
     * Update selected visual state and scroll item into view
     * @private
     */
    _markSelectedDistrict(districtCode) {
        this.container.querySelectorAll('.district-item[data-district]').forEach(el => {
            el.classList.toggle('selected', el.dataset.district === districtCode);
        });

        const selectedEl = this.container.querySelector(`.district-item[data-district="${districtCode}"]`);
        if (selectedEl) {
            selectedEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
    }

    /**
     * Handle district selection from the sidebar list
     * @param {string} districtCode - District code (e.g., 'CA-37')
     */
    selectDistrict(districtCode) {
        this._markSelectedDistrict(districtCode);
        this.options.onDistrictSelect(districtCode);
    }

    /**
     * Programmatically select a district (for bidirectional map sync)
     * @param {string} districtCode - District code (e.g., 'CA-37')
     */
    selectDistrictFromMap(districtCode) {
        const stateAbbr = districtCode.split('-')[0];

        if (this.selectedState !== stateAbbr) {
            this.selectState(stateAbbr);
        }

        // renderStateDetails() is synchronous, so the DOM is already ready
        this._markSelectedDistrict(districtCode);
    }

    /**
     * Reset selection to initial state
     */
    resetSelection() {
        this.selectedState = null;
        this._syncDropdown('');

        this.container.querySelector('#state-details').style.display = 'none';
        this.container.querySelector('#reset-selection').style.display = 'none';

        this.options.onReset();
    }

    /**
     * Get full state name from abbreviation
     * @param {string} abbr - State abbreviation
     * @returns {string} Full state name
     */
    getStateName(abbr) {
        return STATE_NAMES[abbr] || abbr;
    }

    /**
     * Check if current viewport is mobile/tablet
     * @returns {boolean}
     */
    isMobileDevice() {
        return window.matchMedia('(max-width: 1024px)').matches;
    }

    /**
     * Destroy the component and clean up
     */
    destroy() {
        if (this.stateSelect) {
            this.stateSelect.destroy();
            this.stateSelect = null;
        }
        if (this.container) {
            this.container.innerHTML = '';
        }
    }
}
