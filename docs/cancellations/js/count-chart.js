import { escapeHtml } from '../../shared/js/utils.js';
import { barPadding, ChartTooltip, labelIndices, renderYAxis, tooltipRow, topRoundedPath } from './chart-common.js';

const MARGIN = { top: 12, right: 8, bottom: 26, left: 34 };
const HEIGHT = 260;

/** A fixed count series whose layout follows its visible container. */
export class CountChart {
    constructor(prefix, items, { ariaLabel, countLabel, minLabelSpace, emptyMessage }) {
        this.container = document.getElementById(prefix + '-chart');
        if (!items.length) {
            const message = document.createElement('p');
            message.className = 'chart-empty';
            message.textContent = emptyMessage;
            this.container.replaceChildren(message);
            return;
        }

        let previousWidth = 0;
        const drawAtWidth = width => {
            width = Math.round(width);
            if (width <= 0 || width === previousWidth) return;
            previousWidth = width;
            this.draw(width, prefix, items, ariaLabel, countLabel, minLabelSpace);
        };
        drawAtWidth(this.container.getBoundingClientRect().width);
        this.observer = new ResizeObserver(([entry]) => drawAtWidth(entry.contentRect.width));
        this.observer.observe(this.container);
    }

    draw(width, prefix, items, ariaLabel, countLabel, minLabelSpace) {
        const innerWidth = Math.max(1, width - MARGIN.left - MARGIN.right);
        const innerHeight = HEIGHT - MARGIN.top - MARGIN.bottom;
        const x = d3.scaleBand()
            .domain(items.map(d => d.key))
            .range([0, innerWidth])
            .paddingInner(barPadding(innerWidth, items.length))
            .paddingOuter(0.1);
        const y = d3.scaleLinear()
            .domain([0, d3.max(items, d => d.count) || 1])
            .nice(4)
            .range([innerHeight, 0]);

        this.container.replaceChildren();
        const svg = d3.select(this.container).append('svg')
            .attr('class', prefix + '-chart-svg')
            .attr('viewBox', `0 0 ${width} ${HEIGHT}`)
            .attr('role', 'img')
            .attr('aria-label', ariaLabel)
            .style('display', 'block')
            .style('width', '100%');
        svg.append('desc').text(items.map(d => `${d.title}: ${d.count}`).join('. '));
        const plot = svg.append('g').attr('transform', `translate(${MARGIN.left},${MARGIN.top})`);
        renderYAxis(plot, y, innerWidth, prefix);

        const opacity = d => d.partial ? 0.45 : 0.9;
        const bars = plot.append('g').selectAll('path')
            .data(items.filter(d => d.count > 0)).join('path')
            .attr('class', d => prefix + '-bar' + (d.partial ? ' ' + prefix + '-bar--partial' : ''))
            .attr('d', d => {
                const height = Math.max(1.5, innerHeight - y(d.count));
                return topRoundedPath(x(d.key), innerHeight - height, x.bandwidth(), height);
            })
            .attr('fill', 'var(--red-500)')
            .attr('fill-opacity', opacity)
            .attr('stroke', d => d.partial ? 'var(--red-500)' : null)
            .attr('stroke-dasharray', d => d.partial ? '3 2' : null);

        const ticks = labelIndices(items.length, x.step(), minLabelSpace).map(i => items[i]);
        const labels = new Map(ticks.map(d => [d.key, d.label]));
        const axis = plot.append('g').attr('transform', `translate(0,${innerHeight})`)
            .call(d3.axisBottom(x).tickValues(ticks.map(d => d.key)).tickFormat(key => labels.get(key)).tickSize(3))
            .attr('font-size', 11).attr('color', 'var(--gray-600)');
        axis.select('.domain').remove();
        axis.selectAll('line').attr('stroke', 'var(--gray-300)');

        const tooltip = new ChartTooltip(this.container, 'timeline-tooltip');
        const left = d => Math.max(0, x(d.key) - (x.step() - x.bandwidth()) / 2);
        plot.append('g').selectAll('rect')
            .data(items).join('rect')
            .attr('class', prefix + '-hit-band')
            .attr('x', left)
            .attr('width', d => Math.min(x.step(), innerWidth - left(d)))
            .attr('height', innerHeight)
            .attr('fill', 'transparent')
            .on('mouseenter', (event, item) => {
                bars.attr('fill-opacity', d => opacity(d) + (d === item ? 0.1 : 0));
                tooltip.show(event, `<div class="timeline-tooltip-month">${escapeHtml(item.title)}</div>`
                    + tooltipRow(countLabel, String(item.count)));
            })
            .on('mousemove', event => tooltip.move(event))
            .on('mouseleave', () => {
                bars.attr('fill-opacity', opacity);
                tooltip.hide();
            });
    }
}
