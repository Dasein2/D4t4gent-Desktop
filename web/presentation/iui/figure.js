// Trusted Open Intelligent UI host component. Only the authorized projection is
// supplied here. Switching views is local and never changes the result or SQL.
import { plotFocus } from "../../plot-focus.js";
import { resultTitle, resultColumnLabel } from "../../answer-evidence.js";

const labels = {
  line: "折线图", bar: "柱状图", area: "面积图", pie: "饼图", donut: "环形图",
  heatmap: "热力图", scatter: "散点图", funnel: "漏斗图", metric: "指标", table: "表格",
};
const notes = {
  fields: "无法确认绘图字段，已展示原始数据。",
  missing: "未生成完整图表，已展示原始数据。",
  incompatible: "当前数据不适合所选图形，已展示原始数据。",
  rendering: "图表未能加载，已展示原始数据。",
};
const cartesian = ["line", "bar", "area"];

function element(tag, className, text) {
  const el = document.createElement(tag);
  el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

function button(text, action) {
  const el = element("button", "", text);
  el.type = "button";
  el.onclick = action;
  return el;
}

// Keep the user's original choice first. Never infer a denominator, a new
// measure or an ordering from the first two columns of an arbitrary table.
function modes(kind) {
  const related = cartesian.includes(kind) ? cartesian : ["pie", "donut"].includes(kind) ? ["pie", "donut", "bar"] : [];
  return [kind, ...related.filter(k => k !== kind), "table"];
}

// A long-form result is projected onto the chart axes by source row index.
// Sparse series have gaps. No aggregation, rounding, or lookup by amount.
export function groupRows({ x, y, series, kind }, { fields, rows }) {
  const xi = fields.indexOf(x), si = fields.indexOf(series);
  if (!cartesian.includes(kind) || y.length !== 1 || xi < 0 || si < 0 || si === xi) return;
  const axis = new Map(), groups = new Map(), positions = [];
  for (const [row, values] of rows.entries()) {
    if (values[xi] == null || values[si] == null) return;
    const point = String(values[xi]), name = String(values[si]);
    if (!axis.has(point)) axis.set(point, axis.size);
    if (!groups.has(name)) {
      if (groups.size >= 8) return;
      groups.set(name, { name, seriesIndex: groups.size, indices: [] });
    }
    const group = groups.get(name), dataIndex = axis.get(point);
    if (group.indices[dataIndex] !== undefined) return;
    group.indices[dataIndex] = row;
    positions.push({ dataIndex, seriesIndex: group.seriesIndex });
  }
  return { labels: [...axis.keys()], groups: [...groups.values()], positions };
}

// One heatmap cell per projected row. Keep the query's first-seen order on
// each axis and never aggregate duplicate coordinates or replace gaps by zero.
export function heatmapRows({ x, y }, { fields, rows }) {
  const xi = fields.indexOf(x), yi = fields.indexOf(y[0]), vi = fields.indexOf(y[1]);
  if (xi < 0 || yi < 0 || vi < 0 || !rows.length) return;
  const xs = new Map(), ys = new Map(), seen = new Set(), cells = [];
  for (const row of rows) {
    if (row[xi] == null || row[yi] == null) return;
    const col = String(row[xi]), line = String(row[yi]);
    if (!xs.has(col)) xs.set(col, xs.size);
    if (!ys.has(line)) ys.set(line, ys.size);
    const key = xs.get(col) + ":" + ys.get(line);
    if (seen.has(key)) return;
    seen.add(key);
    cells.push([xs.get(col), ys.get(line), row[vi] == null ? null : Number(row[vi])]);
  }
  return { xs: [...xs.keys()], ys: [...ys.keys()], cells };
}

export function createFigure(figure, table, actions) {
  const { fields, rows, columns, id } = table;
  const metadata = fields.map((name, i) => ({ name, displayName: table.captions?.[i] }));
  const captions = metadata.map(column => resultColumnLabel(column));
  const { dataset, x, y, series, row } = figure;
  const xi = fields.indexOf(x), si = fields.indexOf(series), cols = y.map(f => fields.indexOf(f));
  const grouped = series ? groupRows(figure, table) : undefined;
  const heatmap = figure.kind === "heatmap" ? heatmapRows(figure, table) : undefined;
  const invalid = (figure.kind === "heatmap" && !heatmap) || (series && !grouped) || (figure.kind === "scatter" &&
    !rows.some(r => r[xi] != null && r[cols[0]] != null));
  const initial = invalid ? "table" : figure.kind;
  const note = notes[figure.fallback] ?? (invalid ? notes.incompatible : "");
  let selected = row ?? (dataset === 0 ? actions.selected : 0) ?? 0;
  let chart, observer, plotArea, grid, disposed = false;
  const root = element("section", "iui-card d4-figure");
  const header = element("div", "d4-heading");
  const title = initial === "table" ? resultTitle({ columns: metadata }, figure.title)
    : figure.title || cols.map(j => captions[j]).join(" · ");
  const heading = element("h3", "", title);
  if (figure.title && title !== figure.title) heading.title = figure.title;
  const switcher = element("div", "d4-switch");
  switcher.setAttribute("role", "group");
  switcher.setAttribute("aria-label", title + " · 展示方式");
  const status = element("p", "d4-note");
  status.setAttribute("role", "status");
  const body = element("div", "d4-body");
  const footer = element("div", "d4-footer");
  const readout = element("div", "d4-readout");
  readout.setAttribute("aria-live", "polite");
  const cursor = element("span", "");
  root.append(header, status, body, footer);
  header.append(heading);
  footer.append(readout);
  const focus = plotFocus({ root, body, footer, title, figure, grouped, table,
    measure: captions[cols[0]], openRef: actions.openRef });

  function pick(index) {
    if (disposed || actions.readonly || !Number.isInteger(index) || !rows[index]) return;
    if (dataset === 0) actions.pick(index);
    else select(index);
  }

  function select(index) {
    const source = row ?? index;
    if (disposed || !Number.isInteger(source) || !rows[source]) return;
    selected = source;
    if (grid) grid.selectedRow = source;
    if (root.dataset.kind === "table") return;
    chart?.select(source);
    cursor.textContent = (source + 1) + " / " + rows.length;
    const values = rows[source];
    readout.replaceChildren();
    for (const j of [xi, si]) {
      if (j < 0 || cols.includes(j)) continue;
      readout.append(element("span", "d4-dimension", String(values[j] ?? "—")));
    }
    for (const j of cols) {
      const ref = id + "#row=" + source + "&col=" + columns[j];
      const open = button("", () => actions.openRef?.(ref, "", captions[j]));
      open.title = "查看原始证据 · " + fields[j];
      const number = element("strong", figure.kind === "metric" ? "iui-stat-value" : "", String(values[j] ?? "—"));
      if (title !== captions[j] || cols.length > 1) open.append(element("span", "", captions[j]));
      const arrow = element("span", "d4-arrow", "↗");
      arrow.setAttribute("aria-hidden", "true");
      open.append(number, arrow);
      readout.append(open);
    }
  }

  if (initial !== "table" && rows.length > 1 && row === undefined) {
    const nav = element("div", "d4-nav");
    const back = button("‹", () => pick((selected + rows.length - 1) % rows.length));
    const next = button("›", () => pick((selected + 1) % rows.length));
    back.setAttribute("aria-label", "上一项");
    next.setAttribute("aria-label", "下一项");
    back.disabled = next.disabled = actions.readonly;
    nav.append(back, cursor, next);
    footer.append(nav);
  }

  function clearPlot() {
    focus.close();
    observer?.disconnect();
    observer = undefined;
    plotArea = undefined;
    chart?.dispose();
    chart = undefined;
  }

  function display(kind, message = note) {
    if (disposed || root.dataset.kind === kind) return;
    clearPlot();
    root.dataset.kind = kind;
    for (const item of switcher.children) item.setAttribute("aria-pressed", String(item.dataset.mode === kind));
    status.textContent = message;
    status.hidden = !message;
    footer.hidden = kind === "table";
    body.hidden = kind === "metric";
    focus.trigger.hidden = footer.hidden || body.hidden;
    if (kind === "table") {
      if (!grid) {
        grid = element("d4-live-table", "iui-table");
        const names = new Map(metadata.map(({ name, displayName }) => [name, displayName]));
        Object.assign(grid, { headers: fields, names, rows, binding: table, inspect: actions.openRef, caption: title });
      }
      body.replaceChildren(grid);
    } else if (kind === "metric") {
      body.replaceChildren();
    } else {
      const node = element("div", "iui-chart-engine d4-plot");
      if (heatmap) {
        // Leave room for axis labels, but bound the backing canvas even on
        // sparse projections with hundreds of distinct categories.
        node.style.minWidth = Math.min(2048, 80 + heatmap.xs.length * 34) + "px";
        node.style.height = Math.min(1800, 54 + heatmap.ys.length * 24) + "px";
      }
      plotArea = node;
      node.tabIndex = 0;
      node.setAttribute("role", "group");
      node.setAttribute("aria-label", title + " · " + labels[kind] + "，左右方向键逐项查看");
      node.onkeydown = event => {
        if (actions.readonly || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const offset = event.key === "ArrowLeft" ? -1 : 1;
        pick(event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 : (selected + offset + rows.length) % rows.length);
      };
      body.replaceChildren(node);
      // The IUI patcher may create us before insertion or inside an inactive tab.
      // Defer loading ECharts until measurable and ignore late, superseded draws.
      observer = new ResizeObserver(([entry]) => {
        if (plotArea !== node || !entry.contentRect.width || !entry.contentRect.height) return;
        observer.disconnect();
        import("/presentation/bound-charts.js").then(({ plot }) => {
          if (plotArea !== node) return;
          chart = plot(node, { ...figure, kind }, table, pick, grouped, heatmap);
          chart.select(selected);
        }).catch(() => {
          if (plotArea === node) display("table", notes.rendering);
        });
      });
      observer.observe(node);
    }
    select(selected);
  }

  if (initial !== "table") {
    for (const kind of modes(initial)) {
      const item = button(labels[kind], () => display(kind));
      item.dataset.mode = kind;
      switcher.append(item);
    }
    const tools = element("div", "d4-view-tools");
    tools.append(switcher);
    if (initial !== "metric") tools.append(focus.trigger);
    header.append(tools);
  }
  display(initial);
  return {
    element: root,
    select(index) { if (dataset === 0) select(index); },
    destroy() { disposed = true; clearPlot(); },
  };
}
