import { html, nothing } from "lit";
import { resultColumnLabel } from "../../answer-evidence.js";
import { orderedIndices } from "../../result-order.js";

// Only authorized projections can supply field captions. A figure title is not a column label.
export function publishedTableLabels({ live, tables }) {
  const chinese = text => /\p{Script=Han}/u.test(text);
  const labels = new Map(), fieldLabels = new Map();
  for (const table of tables) {
    if (!table.captions) continue;
    const fields = new Map();
    table.fields.forEach((field, i) => {
      const caption = table.captions[i]?.trim();
      if (caption && chinese(caption)) fields.set(field, caption);
    });
    if (fields.size) fieldLabels.set(table.id, fields);
  }
  for (const block of live.web ?? []) for (const figure of block.figures) {
    const id = tables[figure.dataset]?.id, title = figure.title?.trim();
    if (id && title && (!labels.has(id) || (chinese(title) && !chinese(labels.get(id))))) labels.set(id, title);
  }
  return { labels, fieldLabels };
}

// Keep the original rows and their evidence coordinates in the same order as the chart.
export function tablePositions(rows, order, cells = row => row) {
  if (!order) return rows.map((_, i) => i);
  return Array.from(orderedIndices(rows.map(row => cells(row)[order.column]), order.direction));
}

export function tableCaptions(fields, captions) {
  const names = fields.map((name, i) => resultColumnLabel({ name, displayName: captions?.[i] }));
  return names.map((name, i) => names.indexOf(name) === names.lastIndexOf(name) || fields[i] === name
    ? name : name + "（" + fields[i] + "）");
}

export function tableHeading({ field, name, column, alignment, order, onSort }) {
  const current = order?.column === column ? order.direction : undefined;
  const next = !current ? "asc" : current === "asc" ? "desc" : undefined;
  const action = !next ? "清除排序" : next === "asc" ? "升序排列" : "降序排列";
  const aria = !current ? nothing : current === "asc" ? "ascending" : "descending";
  return html`<th scope="col" class=${alignment} aria-sort=${aria}>
    <button type="button" class="table-sort" title=${field + " · " + action} aria-label=${name + "，" + action}
      @click=${() => onSort(next && { column, direction: next })}>${name}<span aria-hidden="true">${!current ? "↕" : current === "asc" ? "↑" : "↓"}</span></button>
  </th>`;
}
