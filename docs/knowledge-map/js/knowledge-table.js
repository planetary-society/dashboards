/**
 * The shared data table, for headers written as markup
 *
 * DataTable copies a column's name into the cell's data-label, which phones
 * print beside each value. A name given as markup (N<sub>50</sub>) would print
 * as "[object Object]", so such a column also carries `text`, its plain name.
 */

import { DataTable } from '../../shared/js/components/data-table.js';

export class KnowledgeTable extends DataTable {
    /** @override */
    processColumns(columns) {
        return super.processColumns(columns).map((processed, i) => {
            const { text } = columns[i];
            if (!text) return processed;
            const { attributes } = processed;
            return { ...processed, attributes: (...args) => ({ ...attributes(...args), 'data-label': text }) };
        });
    }
}
