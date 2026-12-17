/**
 * District map whose measure can change
 *
 * The shared ChoroplethMap fixes its color steps and legend when it is built.
 * This swaps both, and sets districts with no papers apart in gray.
 */

import { ChoroplethMap } from '../../shared/js/components/choropleth-map.js';
import { escapeHtml } from '../../shared/js/utils.js';
import { colorSteps, metricLabelHtml } from './knowledge-data.js';

const NO_VALUE = '#d4d4d8';

export class MetricMap extends ChoroplethMap {
    /**
     * @param {string} containerId - ID of the container element
     * @param {Object} metric - Entry of METRICS to start with
     */
    constructor(containerId, metric) {
        super(containerId, {
            customColors: { zero: NO_VALUE },
            level: 'district',
            mapType: 'choropleth',
            showStateBoundaries: true
        });
        this.setMetric(metric);
    }

    /**
     * Change the colors, legend and label; setData() then redraws the map
     * @param {Object} metric - Entry of METRICS
     * @param {number[]} [breaks] - Color breaks, if not the measure's own
     */
    setMetric(metric, breaks) {
        this.steppedScale = colorSteps(metric, breaks);
        this.options.legendTitle = metric.label;
        this.legendTitleHtml = metricLabelHtml(metric);
        this.options.ariaLabel = `Map of NASA science mission research by U.S. congressional district: ${metric.label}`;
        this.svg?.attr('aria-label', this.options.ariaLabel);
    }

    /** @override The shared legend, rebuilt each render and with a swatch for no value */
    renderLegend() {
        if (!this.container) return;
        this.container.querySelector('.map-legend')?.remove();

        const swatches = [{ color: NO_VALUE, label: 'None' }, ...this.steppedScale];
        this.legendContainer = document.createElement('div');
        this.legendContainer.className = 'map-legend';
        this.legendContainer.innerHTML = `
            <div class="legend-title">${this.legendTitleHtml}</div>
            <div class="legend-items">${swatches.map(({ color, label }) => `
                <div class="legend-item">
                    <span class="legend-color" style="background-color: ${color}"></span>
                    <span class="legend-label">${escapeHtml(label)}</span>
                </div>`).join('')}
            </div>
        `;
        this.container.appendChild(this.legendContainer);
    }

    /**
     * @override Puerto Rico and the other territories are outside the Albers USA
     * projection, so there is nothing to zoom to: show the whole country.
     */
    zoomToState(stateAbbr, duration) {
        const features = (this.geojsonData?.features ?? [])
            .filter(feature => this.getDistrictCode(feature)?.startsWith(`${stateAbbr}-`));
        const bounds = features.length
            ? this.path.bounds({ type: 'FeatureCollection', features }).flat()
            : [];
        if (bounds.length && bounds.every(Number.isFinite)) {
            super.zoomToState(stateAbbr, duration);
        } else {
            this.resetZoom(duration);
        }
    }
}
