import { isoCalendar } from "../../../src/presentation/trend-model.ts";

// Display labels are derived only from cells in this binding. Never use them to find a column or a ref.
export function captions(tree, binding, dataset = 0) {
  const labels = new Map();
  if (!binding) return labels;
  const collect = node => {
    if (!node?.props) return;
    if ((node.props.dataset ?? 0) === dataset && (node.tag === "cell" || node.tag === "source")) {
      const {field, row, label} = node.props;
      if (binding.fields.includes(field) && Number.isInteger(row) && binding.rows[row] && typeof label === "string") {
        let name = label.trim();
        for (const value of binding.rows[row]) {
          const date = isoCalendar(value);
          if (!date) continue;
          for (const key of [date, date.slice(5)]) {
            if (name.startsWith(key)) name = name.slice(key.length).replace(/^[\s·:：]+/, "");
          }
        }
        if (name && name.length <= 48 && name !== field && !/\d{2}-\d{2}/.test(name)) {
          if (labels.has(field) && labels.get(field) !== name) labels.set(field, "");
          else labels.set(field, name);
        }
      }
    }
    node.children.forEach(collect);
  };
  collect(tree);
  for (const [j, field] of binding.fields.entries()) {
    if (!labels.has(field) && binding.rows.length && binding.rows.every(r => isoCalendar(r[j]))) labels.set(field, "日期");
  }
  // Ambiguous aliases must not make different fields appear identical.
  const names = binding.fields.map(f => labels.get(f) || f);
  binding.fields.forEach((f,i) => { if (names.indexOf(names[i]) !== names.lastIndexOf(names[i])) labels.delete(f); });
  return labels;
}

// Compare decimal digits before deriving floating-point screen coordinates.
function decimalText(value) {
  if (typeof value !== "string" && typeof value !== "number") return;
  const s = String(value);
  if (!/^-?\d{1,96}(?:\.\d{1,36})?$/.test(s)) return;
  const [integer, fraction = ""] = s.split(".");
  return integer + "." + fraction.replace(/0+$/, "");
}

// An exact ordered projection can label source rows and gaps. It never changes the requested geometry.
export function calendarSeries(p, binding, limits = []) {
  const rows = binding?.rows;
  if (!rows || rows.length < 2 || rows.length > 500 || !Array.isArray(p.labels) || !Array.isArray(p.values)
      || p.labels.length !== rows.length || p.values.length !== rows.length) return;
  const axes = binding.fields.flatMap((_,j) => {
    const days = rows.map(r => isoCalendar(r[j]));
    if (!days.every((day,i) => day && (!i || day > days[i-1]) &&
      (p.labels[i] === day || p.labels[i] === day.slice(5) || p.labels[i] === rows[i][j]))) return [];
    return [days];
  });
  const measures = binding.fields.filter((_,j) => rows.every((row,i) => {
    if (row[j] === null) return p.values[i] === null;
    const value = decimalText(row[j]);
    return value !== undefined && value === decimalText(p.values[i]);
  }));
  if (axes.length !== 1 || measures.length !== 1 || !p.values.some(v => v !== null)) return;
  const dates = axes[0];
  const incomplete = new Set();
  for (const note of limits) {
    for (const clause of note.split(/[。；;\n]/)) {
      const matches = new Set(clause.match(/\b\d{4}-\d\d-\d\d\b/g));
      if (matches.size === 1 && /不完整|仅到|尚未结束|incomplete|partial day/i.test(clause)) {
        const day = [...matches][0];
        if (dates.includes(day)) incomplete.add(day);
      }
    }
  }
  const steps = dates.slice(1).map((day,i) => (Date.parse(day)-Date.parse(dates[i])) / 86400000);
  const gaps = steps.includes(1) ? steps.map(n => n > 1) : [];
  return {dates, measure:measures[0], incomplete, gaps};
}
