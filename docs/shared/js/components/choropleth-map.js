/**
 * Choropleth/Bubble Map Component
 * D3.js-based US map supporting both filled choropleth and bubble visualization modes
 *
 * IMPORTANT: Congressional District GeoJSON Compatibility
 * --------------------------------------------------------
 * Census Bureau GeoJSON files require preprocessing before use with D3.js:
 *
 * 1. COORDINATES: Census files may have 3D coords [lon,lat,elevation].
 *    D3's geoAlbersUsa projection requires 2D [lon,lat].
 *
 * 2. WINDING ORDER: Census files use RFC 7946 counterclockwise winding.
 *    D3.js expects clockwise exterior rings. Wrong winding = invisible polygons.
 *
 * Run `scripts/clean_census_geojson.py` on new Census Bureau files before use.
 * See that script for detailed documentation.
 */

import { COLORS, DATA_URLS, MAP_CONFIG, STATE_FIPS_MAP, FIPS_STATE_MAP } from '../constants.js';
import { escapeHtml, fetchJSON } from '../utils.js';

// Fixed logical coordinate space for Albers USA projection.
// SVG viewBox + preserveAspectRatio handles all viewport resizing smoothly
// without re-projecting polygons or invalidating zoom transforms.
const MAP_VIEWBOX_WIDTH = 960;
const MAP_VIEWBOX_HEIGHT = 580;

// Module-level shared tooltip for all map instances
let sharedTooltip = null;

export class ChoroplethMap {
    /**
     * Create a choropleth or bubble map
     * @param {string} containerId - ID of the container element
     * @param {Object} options - Configuration options
     * @param {string} options.colorScale - Color scale to use ('spending', 'cancellations', 'science', 'custom')
     * @param {string} options.level - Geographic level ('district', 'state')
     * @param {string} options.mapType - Map type: 'bubble' (default) or 'choropleth'
     * @param {Object} options.customColors - Custom color configuration {zero, low, high}
     * @param {boolean} options.showLegend - Whether to show the legend (default: true)
     * @param {string} options.legendTitle - Legend heading (default: 'Average Annual Spending')
     * @param {Function} options.legendValueFormat - Formats bubble-legend values (default: toLocaleString)
     * @param {boolean} options.interactive - Whether map is interactive
     * @param {boolean} options.preProjected - Whether the data is pre-projected (skip projection)
     * @param {boolean} options.showStateBoundaries - Whether to overlay state boundary outlines (DATA_URLS.states)
     * @param {string} options.ariaLabel - Accessible label for the map SVG
     */
    constructor(containerId, options = {}) {
        this.container = document.getElementById(containerId);
        this.options = {
            colorScale: options.colorScale || 'spending',
            level: options.level || 'district',
            mapType: options.mapType || 'bubble',
            customColors: options.customColors || null,
            interactive: options.interactive !== false,
            showLegend: options.showLegend !== false,
            legendTitle: options.legendTitle || 'Average Annual Spending',
            legendValueFormat: options.legendValueFormat || ((v) => v.toLocaleString()),
            maxRadius: options.maxRadius || 20,
            minRadius: options.minRadius || 3,
            preProjected: options.preProjected || false,
            showStateBoundaries: options.showStateBoundaries || false,
            ariaLabel: options.ariaLabel || 'Map of United States congressional districts'
        };

        this.svg = null;
        this.projection = null;
        this.path = null;
        this.tooltip = null;
        this.tooltipSize = null; // [width, height], measured once per show
        this.legendContainer = null;
        this.geojsonData = null;
        this.dataMap = {};
        this.hoverInfo = {};
        this.maxValue = 0;
        this.maxValueOverride = null;
        this.minValue = 0;

        this.width = MAP_VIEWBOX_WIDTH;
        this.height = MAP_VIEWBOX_HEIGHT;

        // Zoom-related properties
        this.zoom = null;
        this.currentZoomState = null;
        this.stateOutlineGroup = null;
        this.stateBoundaryGroup = null;
        this.onDistrictClick = null;
        this.onStateClick = null;

        // Mobile detection for tooltip and zoom behavior
        this._mobileQuery = window.matchMedia('(max-width: 767px)');
        this._mobileHandler = null;
        this.isMobileView = this._mobileQuery.matches;

        // Get color configuration
        this.colors = this.options.customColors ||
            COLORS.choropleth[this.options.colorScale] ||
            COLORS.choropleth.spending;

        // Get stepped color scale if available
        this.steppedScale = COLORS.choropleth[this.options.colorScale + 'Steps'] || null;
    }

    /**
     * Get stepped color for a value using the configured color scale
     * @param {number} value - The data value
     * @returns {string} Hex color code
     */
    getSteppedColor(value) {
        if (!value || value <= 0) {
            return this.colors.zero || '#f0f0f0';
        }

        if (!this.steppedScale) {
            return this.colors.high || '#037CC2';
        }

        for (const step of this.steppedScale) {
            if (value < step.threshold) {
                return step.color;
            }
        }
        return this.steppedScale[this.steppedScale.length - 1].color;
    }

    /**
     * Set callback for state click (triggers zoom to state)
     * @param {Function} callback - Function to call with stateAbbr
     */
    setStateClickHandler(callback) {
        this.onStateClick = callback;
    }

    /**
     * Extract feature ID from a GeoJSON feature
     * @param {Object} d - GeoJSON feature
     * @returns {string} Feature ID
     */
    getFeatureId(d) {
        return d.properties?.GEOID || d.id;
    }

    /**
     * Initialize the map with GeoJSON data
     *
     * Geometry must already be 2D with D3 winding (see the file header). Data
     * set with setData() before this resolves is drawn in the first render.
     *
     * @param {string|Object} geojsonSource - URL or GeoJSON FeatureCollection
     */
    async init(geojsonSource) {
        if (!this.container) {
            console.error('Map container not found');
            return;
        }

        if (typeof d3 === 'undefined') {
            console.error('D3.js is not loaded');
            this.showError('Map visualization library failed to load. Please refresh the page.');
            return;
        }

        // Fetch primary map geometry and optional state boundaries in parallel
        const primary = typeof geojsonSource === 'string'
            ? fetchJSON(geojsonSource)
            : geojsonSource;

        const states = this.options.showStateBoundaries
            ? fetchJSON(DATA_URLS.states).catch(error => {
                console.warn('Failed to load state boundaries:', error);
                return null;
            })
            : null;

        let stateGeoJSON;
        try {
            [this.geojsonData, stateGeoJSON] = await Promise.all([primary, states]);
        } catch (error) {
            console.error('Failed to load map data:', error);
            this.showError('Failed to load map data. Please try refreshing the page.');
            return;
        }

        this.createSvg();
        this.createTooltip();
        this.setupProjection();
        this.setupZoom();
        this.render();
        this.renderStateBoundaries(stateGeoJSON);
        this.setupMobileDetection();
    }

    /**
     * Render state boundary outlines
     *
     * Drawn as one unbound path so the parsed GeoJSON isn't retained on the DOM.
     *
     * @param {Object} stateGeoJSON - GeoJSON FeatureCollection of state boundaries
     */
    renderStateBoundaries(stateGeoJSON) {
        if (!this.stateBoundaryGroup || !stateGeoJSON?.features) return;

        this.stateBoundaryGroup.append('path')
            .attr('d', this.path(stateGeoJSON))
            .attr('fill', 'none')
            .attr('stroke', MAP_CONFIG.stateBorderColor)
            .attr('stroke-width', MAP_CONFIG.stateBorderWidth)
            .attr('stroke-linejoin', 'round')
            .attr('pointer-events', 'none');
    }

    /**
     * Create the SVG element using a fixed logical viewBox
     */
    createSvg() {
        this.container.innerHTML = '';
        this.container.classList.toggle('map-with-bubbles', this.options.mapType === 'bubble');

        this.svg = d3.select(this.container)
            .append('svg')
            .attr('viewBox', `0 0 ${this.width} ${this.height}`)
            .attr('preserveAspectRatio', 'xMidYMid meet')
            .attr('role', 'img')
            .attr('aria-label', this.options.ariaLabel)
            .attr('class', 'bubble-map-svg')
            .style('width', '100%')
            .style('height', 'auto')
            .style('display', 'block');

        // Layering: base map behind bubbles, state boundaries on top
        this.baseGroup = this.svg.append('g')
            .attr('class', 'base-map');

        this.bubbleGroup = this.svg.append('g')
            .attr('class', 'bubbles');

        this.stateBoundaryGroup = this.svg.append('g')
            .attr('class', 'state-boundaries');
    }

    /**
     * Create or reuse the shared tooltip element
     */
    createTooltip() {
        if (sharedTooltip && document.body.contains(sharedTooltip.node())) {
            this.tooltip = sharedTooltip;
            return;
        }

        sharedTooltip = d3.select('body')
            .append('div')
            .attr('class', 'map-tooltip')
            .style('opacity', 0)
            .style('position', 'absolute')
            .style('pointer-events', 'none');

        this.tooltip = sharedTooltip;
    }

    /**
     * Set up the D3 projection
     */
    setupProjection() {
        if (this.options.preProjected) {
            const bounds = d3.geoPath().bounds(this.geojsonData);
            const dx = bounds[1][0] - bounds[0][0];
            const dy = bounds[1][1] - bounds[0][1];
            const scale = 0.95 / Math.max(dx / this.width, dy / this.height);
            const translate = [
                (this.width - scale * (bounds[0][0] + bounds[1][0])) / 2,
                (this.height - scale * (bounds[0][1] + bounds[1][1])) / 2
            ];

            this.projection = d3.geoIdentity()
                .scale(scale)
                .translate(translate);
            this.path = d3.geoPath().projection(this.projection);
        } else {
            this.projection = d3.geoAlbersUsa()
                .fitSize([this.width, this.height], this.geojsonData);
            this.path = d3.geoPath().projection(this.projection);
        }
    }

    /**
     * Set data for the map and re-render (only stores it if called before init renders)
     * @param {Object} dataMap - Map of GEOID to value
     * @param {Object} hoverInfo - Map of GEOID to hover HTML
     * @param {number} maxValue - Maximum value for scaling
     * @param {number} minValue - Minimum value for scaling
     */
    setData(dataMap, hoverInfo = {}, maxValue = null, minValue = 0) {
        this.dataMap = dataMap;
        this.hoverInfo = hoverInfo;
        this.minValue = minValue;

        this.maxValueOverride = maxValue;

        this.render();
    }

    /**
     * Render whichever legend the current configuration calls for
     *
     * Choropleth maps get the stepped colour swatches, which derive entirely
     * from the construction-time scale and never change. Bubble maps get a size
     * legend, whose reference circles depend on the current maximum — so this
     * runs at the end of every render() rather than only at init(). Maps with
     * neither a stepped scale (choropleth) nor any positive value (bubble) show
     * nothing, as before.
     */
    updateLegend() {
        if (!this.options.showLegend) return;

        if (this.options.mapType === 'choropleth') {
            if (this.steppedScale) {
                this.renderLegend();
            }
        } else {
            this.renderBubbleLegend();
        }
    }

    /**
     * Create radius scale for bubbles
     * Uses sqrt scale for perceptually accurate area representation
     */
    createRadiusScale() {
        return d3.scaleSqrt()
            .domain([0, this.maxValue])
            .range([this.options.minRadius, this.options.maxRadius]);
    }

    /**
     * Render the map with base layer and optional bubbles or filled choropleth
     */
    render() {
        if (!this.geojsonData || !this.baseGroup) return;

        const self = this;

        if (this.options.mapType === 'choropleth') {
            // Compute expensive 169K-vertex path `d` and bind listeners only on enter;
            // subsequent setData() calls only update fill colors.
            this.baseGroup.selectAll('path.district')
                .data(this.geojsonData.features, d => this.getFeatureId(d))
                .join(enter => enter.append('path')
                    .attr('class', 'district')
                    .attr('d', this.path)
                    .attr('stroke', MAP_CONFIG.districtBorderColor)
                    .attr('stroke-width', MAP_CONFIG.districtBorderWidth)
                    .attr('fill-opacity', MAP_CONFIG.fillOpacity || 0.85)
                    .style('cursor', 'pointer')
                    .on('mouseover', function(event, d) {
                        if (self.options.interactive) {
                            self.handleChoroplethMouseOver(event, d, this);
                        }
                    })
                    .on('mousemove', function(event) {
                        if (self.options.interactive) {
                            self.handleMouseMove(event);
                        }
                    })
                    .on('mouseout', function(event, d) {
                        if (self.options.interactive) {
                            self.handleChoroplethMouseOut(event, d, this);
                        }
                    })
                    .on('click', function(event, d) {
                        if (!self.options.interactive) return;

                        const stateFips = d.properties?.STATEFP;
                        const stateAbbr = FIPS_STATE_MAP[stateFips];

                        if (self.onStateClick && stateAbbr && !self.currentZoomState) {
                            self.onStateClick(stateAbbr);
                        } else if (self.onDistrictClick) {
                            const districtCode = self.getDistrictCode(d);
                            if (districtCode) {
                                self.onDistrictClick(districtCode);
                            }
                        }
                    }))
                .attr('fill', d => {
                    const geoid = this.getFeatureId(d);
                    const value = this.dataMap[geoid] || 0;
                    return this.getSteppedColor(value);
                });

            this.bubbleGroup.selectAll('circle.bubble').remove();
        } else {
            // Base district paths are static in bubble mode — only project on enter
            this.baseGroup.selectAll('path.district')
                .data(this.geojsonData.features, d => this.getFeatureId(d))
                .join(enter => enter.append('path')
                    .attr('class', 'district')
                    .attr('d', this.path)
                    .attr('fill', this.colors.zero)
                    .attr('stroke', MAP_CONFIG.districtBorderColor)
                    .attr('stroke-width', MAP_CONFIG.districtBorderWidth)
                    .attr('fill-opacity', 1));

            // Filter before computing centroids: path.centroid() walks the
            // whole polygon ring, and only ~a quarter of districts carry data.
            const bubbleData = this.geojsonData.features
                .filter(feature => (this.dataMap[feature.properties.GEOID || feature.id] || 0) > 0)
                .map(feature => {
                    const geoid = feature.properties.GEOID || feature.id;
                    const value = this.dataMap[geoid];
                    const centroid = this.path.centroid(feature);
                    return { feature, geoid, value, centroid };
                })
                .filter(d => !isNaN(d.centroid[0]) && !isNaN(d.centroid[1]));

            bubbleData.sort((a, b) => b.value - a.value);
            // Albers USA omits some territories. Scale the key to the marks
            // actually on screen and leave it empty when none can be drawn.
            this.maxValue = bubbleData.length ? (this.maxValueOverride ?? bubbleData[0].value) : 0;
            const radiusScale = this.createRadiusScale();

            this.bubbleGroup.selectAll('circle.bubble')
                .data(bubbleData, d => d.geoid)
                .join('circle')
                .attr('class', 'bubble')
                .attr('cx', d => d.centroid[0])
                .attr('cy', d => d.centroid[1])
                .attr('r', d => radiusScale(d.value))
                .style('--bubble-radius', d => `${radiusScale(d.value)}px`)
                .attr('fill', this.colors.high)
                .attr('fill-opacity', 0.6)
                .attr('stroke', this.colors.high)
                .attr('stroke-width', 1)
                .attr('stroke-opacity', 0.8)
                .style('cursor', 'pointer')
                .on('mouseover', function(event, d) {
                    if (self.options.interactive) {
                        self.handleMouseOver(event, d, this);
                    }
                })
                .on('mousemove', function(event) {
                    if (self.options.interactive) {
                        self.handleMouseMove(event);
                    }
                })
                .on('mouseout', function(event, d) {
                    if (self.options.interactive) {
                        self.handleMouseOut(event, d, this);
                    }
                })
                .on('click', function(event, d) {
                    // Same contract as choropleth polygons: bubbles report
                    // their district through the registered click handler.
                    if (self.options.interactive && self.onDistrictClick) {
                        const districtCode = self.getDistrictCode(d.feature);
                        if (districtCode) {
                            self.onDistrictClick(districtCode);
                        }
                    }
                });
        }

        // The bubble legend's reference circles track this.maxValue, so the
        // legend is rebuilt alongside the marks it describes.
        this.updateLegend();
    }

    /**
     * Fill and show the tooltip (desktop only), measuring it once so
     * handleMouseMove can clamp without a layout read on every move
     */
    showTooltip(content, event) {
        if (this.isMobileView) return;

        this.tooltip
            .html(content)
            .style('opacity', 1);
        const node = this.tooltip.node();
        this.tooltipSize = [node.offsetWidth, node.offsetHeight];
        this.handleMouseMove(event);
    }

    /**
     * Handle mouse over event on bubble
     */
    handleMouseOver(event, d, element) {
        d3.select(element)
            .attr('fill-opacity', 0.9)
            .attr('stroke-width', 2);

        this.showTooltip(this.hoverInfo[d.geoid] || `Value: ${d.value}`, event);
    }

    /**
     * Handle mouse over event on choropleth polygon
     */
    handleChoroplethMouseOver(event, d, element) {
        const content = this.hoverInfo[this.getFeatureId(d)];
        if (!content) return;

        // non-scaling-stroke keeps stroke-width in screen pixels at all zoom levels
        d3.select(element)
            .attr('stroke', '#333')
            .attr('stroke-width', 1);

        this.showTooltip(content, event);
    }

    /**
     * Handle mouse out event on choropleth polygon
     *
     * A highlighted district keeps its outline: .highlighted styles it in CSS,
     * which overrides these presentation attributes.
     */
    handleChoroplethMouseOut(event, d, element) {
        d3.select(element)
            .attr('stroke', MAP_CONFIG.districtBorderColor)
            .attr('stroke-width', MAP_CONFIG.districtBorderWidth);

        this.tooltip.style('opacity', 0);
    }

    /**
     * Handle mouse move event, clamping tooltip inside the viewport
     */
    handleMouseMove(event) {
        if (this.isMobileView || !this.tooltipSize) return;

        const pad = 12;
        const offset = 15;
        const [tipWidth, tipHeight] = this.tooltipSize;

        const minLeft = window.scrollX + pad;
        const maxLeft = window.scrollX + window.innerWidth - tipWidth - pad;
        let left = event.pageX + offset;
        if (left > maxLeft) {
            left = Math.max(minLeft, event.pageX - tipWidth - offset);
        }

        const minTop = window.scrollY + pad;
        const maxTop = window.scrollY + window.innerHeight - tipHeight - pad;
        const top = Math.max(minTop, Math.min(maxTop, event.pageY - 10));

        this.tooltip
            .style('left', `${left}px`)
            .style('top', `${top}px`);
    }

    /**
     * Handle mouse out event on bubble
     */
    handleMouseOut(event, d, element) {
        d3.select(element)
            .attr('fill-opacity', 0.6)
            .attr('stroke-width', 1);

        this.tooltip.style('opacity', 0);
    }

    /**
     * Render the stepped color legend for choropleth maps
     */
    renderLegend() {
        if (!this.steppedScale || !this.container) return;

        // Choropleth legend is static for a given scale — skip rebuilding if present
        if (this.container.querySelector('.map-legend')) return;

        this.legendContainer = document.createElement('div');
        this.legendContainer.className = 'map-legend';

        const legendItems = this.steppedScale.map(step => `
            <div class="legend-item">
                <span class="legend-color" style="background-color: ${step.color}"></span>
                <span class="legend-label">${step.label}</span>
            </div>
        `).join('');

        this.legendContainer.innerHTML = `
            <div class="legend-title">${escapeHtml(this.options.legendTitle)}</div>
            <div class="legend-items">${legendItems}</div>
        `;

        this.container.appendChild(this.legendContainer);
    }

    /**
     * Reference values for the bubble size legend: 1, roughly half the maximum,
     * and the maximum.
     *
     * Deduplicated and sorted ascending, so a small maximum (1 or 2) collapses
     * to fewer circles instead of printing the same size twice.
     *
     * @returns {number[]} Ascending reference values, empty when there is no data
     */
    getBubbleLegendValues() {
        const max = this.maxValue;
        if (!(max > 0)) return [];

        // Derive references from the value range rather than assuming integer
        // counts — a dollar-valued bubble map gets sensible references too.
        // d3.ticks can return only values below max, so max itself (the
        // largest bubble actually drawn) is always included.
        const ticks = d3.ticks(0, max, 3).filter(v => v > 0 && v < max);
        return [...new Set([...ticks.slice(-2), max])].sort((a, b) => a - b);
    }

    /**
     * Render the size legend for bubble maps
     *
     * Circles are drawn with the same radius scale the map's bubbles use, so
     * they read as literal references rather than decoration. Recomputed on
     * every render because setData() can move the maximum.
     */
    renderBubbleLegend() {
        if (!this.container) return;

        const existingLegend = this.container.querySelector('.map-legend');
        if (existingLegend) {
            existingLegend.remove();
        }
        this.legendContainer = null;

        const values = this.getBubbleLegendValues();
        if (values.length === 0) return;

        const radiusScale = this.createRadiusScale();
        const format = this.options.legendValueFormat;

        const legendItems = values.map(value => {
            const r = radiusScale(value);
            // +2 keeps the 1px stroke inside the viewBox
            const size = Math.ceil(r * 2) + 2;
            return `
            <div class="legend-bubble-item">
                <svg width="${size}" height="${size}" style="width:${100 * size / this.width}cqw;height:auto" viewBox="0 0 ${size} ${size}" aria-hidden="true" focusable="false">
                    <circle cx="${size / 2}" cy="${size / 2}" r="${r}"
                        fill="${this.colors.high}" fill-opacity="0.6"
                        stroke="${this.colors.high}" stroke-width="1" stroke-opacity="0.8"></circle>
                </svg>
                <span>${format(value)}</span>
            </div>
        `;
        }).join('');

        this.legendContainer = document.createElement('div');
        this.legendContainer.className = 'map-legend map-legend--bubble';
        // The legend sits in flow beneath the SVG, so it cannot overlap the map
        // today — but it must never swallow a hover or click meant for a bubble
        // if the layout ever changes.
        this.legendContainer.style.pointerEvents = 'none';

        this.legendContainer.innerHTML = `
            <div class="legend-title">${escapeHtml(this.options.legendTitle)}</div>
            <div class="legend-bubbles">${legendItems}</div>
        `;

        this.container.appendChild(this.legendContainer);
    }

    /**
     * Set up mobile detection listener and sync zoom/tooltip behavior across resizes
     */
    setupMobileDetection() {
        this._mobileHandler = (e) => {
            this.isMobileView = e.matches;

            if (this.isMobileView && this.tooltip) {
                this.tooltip.style('opacity', 0);
            }

            // Dynamically attach/detach wheel/drag zoom when crossing the mobile breakpoint
            if (this.svg && this.zoom) {
                if (this.isMobileView) {
                    this.svg.on('.zoom', null);
                } else {
                    this.svg.call(this.zoom);
                }
            }
        };

        this._mobileQuery.addEventListener('change', this._mobileHandler);
    }

    /**
     * Show an error message in the container
     * @param {string} message - Error message
     */
    showError(message) {
        if (!this.container) return;
        this.container.innerHTML = `
            <div class="error-message">
                <p>${escapeHtml(message)}</p>
            </div>
        `;
    }

    /**
     * Set up D3 zoom behavior
     */
    setupZoom() {
        this.zoom = d3.zoom()
            .scaleExtent([1, 8])
            .on('zoom', (event) => {
                const { transform } = event;
                this.baseGroup.attr('transform', transform);
                this.bubbleGroup.attr('transform', transform).style('--map-zoom', transform.k);
                if (this.stateBoundaryGroup) {
                    this.stateBoundaryGroup.attr('transform', transform);
                }
            });

        // Only apply zoom behavior on non-mobile to prevent scroll hijacking
        if (!this.isMobileView) {
            this.svg.call(this.zoom);
        }
    }

    /**
     * Zoom to a specific state showing its congressional districts
     * @param {string} stateAbbr - Two-letter state abbreviation (e.g., 'CA')
     * @param {number} duration - Animation duration in ms (default: 750)
     */
    zoomToState(stateAbbr, duration = 750) {
        const stateFips = STATE_FIPS_MAP[stateAbbr];
        if (!stateFips || !this.geojsonData || !this.zoom) return;

        const stateFeatures = this.geojsonData.features.filter(
            f => f.properties.STATEFP === stateFips
        );

        if (stateFeatures.length === 0) return;

        this.currentZoomState = stateAbbr;

        const stateGeoJSON = { type: 'FeatureCollection', features: stateFeatures };
        const [[x0, y0], [x1, y1]] = this.path.bounds(stateGeoJSON);

        const padding = 0.9;
        const scale = Math.min(
            8,
            padding / Math.max((x1 - x0) / this.width, (y1 - y0) / this.height)
        );

        const transform = d3.zoomIdentity
            .translate(this.width / 2, this.height / 2)
            .scale(scale)
            .translate(-(x0 + x1) / 2, -(y0 + y1) / 2);

        this.svg.transition()
            .duration(duration)
            .call(this.zoom.transform, transform);

        // Render outline immediately (no setTimeout race with resetZoom)
        this.renderStateOutline(stateFeatures);
    }

    /**
     * Render an outline around the state boundary
     * @param {Array} features - GeoJSON features for the state's districts
     */
    renderStateOutline(features) {
        if (this.stateOutlineGroup) {
            this.stateOutlineGroup.remove();
            this.stateOutlineGroup = null;
        }

        // Skip outline for Alaska and Hawaii - geoAlbersUsa inset projection causes offset issues
        const stateFips = features[0]?.properties.STATEFP;
        if (stateFips === '02' || stateFips === '15') return;

        this.stateOutlineGroup = this.baseGroup.insert('g', ':first-child')
            .attr('class', 'state-outline');

        this.stateOutlineGroup.append('path')
            .attr('d', this.path({ type: 'FeatureCollection', features }))
            .attr('fill', 'none')
            .attr('stroke', '#333')
            .attr('stroke-width', 2)
            .attr('stroke-linejoin', 'round')
            .attr('pointer-events', 'none')
            .attr('opacity', 0)
            .transition()
            .duration(300)
            .attr('opacity', 0.8);
    }

    /**
     * Highlight a specific district
     * @param {string} districtCode - District code (e.g., 'CA-37')
     */
    highlightDistrict(districtCode) {
        if (!districtCode || !this.baseGroup) return;

        const parts = districtCode.split('-');
        if (parts.length !== 2) return;

        const stateAbbr = parts[0];
        const districtNum = parts[1].padStart(2, '0');
        const stateFips = STATE_FIPS_MAP[stateAbbr];
        if (!stateFips) return;

        const geoid = stateFips + districtNum;

        this.clearHighlight();

        this.baseGroup.selectAll('path.district')
            .filter(d => this.getFeatureId(d) === geoid)
            .raise()
            .classed('highlighted', true);
    }

    /**
     * Clear district highlight
     */
    clearHighlight() {
        this.baseGroup?.selectAll('path.district.highlighted')
            .classed('highlighted', false);
    }

    /**
     * Reset zoom to national view
     * @param {number} duration - Animation duration in ms (default: 750)
     */
    resetZoom(duration = 750) {
        if (!this.zoom || !this.svg) return;

        this.currentZoomState = null;

        if (this.stateOutlineGroup) {
            this.stateOutlineGroup
                .transition()
                .duration(duration / 2)
                .attr('opacity', 0)
                .remove();
            this.stateOutlineGroup = null;
        }

        this.clearHighlight();

        this.svg.transition()
            .duration(duration)
            .call(this.zoom.transform, d3.zoomIdentity);
    }

    /**
     * Set callback for district clicks (for bidirectional selection)
     * @param {Function} callback - Function to call with district code when clicked
     */
    setDistrictClickHandler(callback) {
        this.onDistrictClick = callback;
    }

    /**
     * Get district code from a feature
     * @param {Object} feature - GeoJSON feature
     * @returns {string|null} District code (e.g., 'CA-37')
     */
    getDistrictCode(feature) {
        const geoid = this.getFeatureId(feature);
        if (!geoid) return null;

        const stateFips = geoid.substring(0, 2);
        const districtNum = geoid.substring(2);
        const stateAbbr = FIPS_STATE_MAP[stateFips];

        if (!stateAbbr) return null;
        return `${stateAbbr}-${districtNum}`;
    }

    /**
     * Destroy the map and clean up listeners
     */
    destroy() {
        if (this._mobileHandler) {
            this._mobileQuery.removeEventListener('change', this._mobileHandler);
            this._mobileHandler = null;
        }
        if (this.tooltip) {
            this.tooltip.style('opacity', 0);
        }
        if (this.legendContainer) {
            this.legendContainer.remove();
            this.legendContainer = null;
        }
        if (this.container) {
            this.container.innerHTML = '';
        }
    }
}
