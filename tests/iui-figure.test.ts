import assert from "node:assert/strict";
import { after, it } from "node:test";
import { parseHTML } from "linkedom";
import { createFigure, groupRows } from "../web/presentation/iui/figure.js";
import { until } from "./support.js";

const { document, Event } = parseHTML("<html><body></body></html>");
const observers = new Set<Watcher>();
class Watcher {
  constructor(private callback: Function) {}
  observe() { observers.add(this); }
  disconnect() { observers.delete(this); }
  reveal() { this.callback([{ contentRect: { width: 480, height: 240 } }]); }
}
const original = { document: globalThis.document, ResizeObserver: globalThis.ResizeObserver };
Object.assign(globalThis, { document, ResizeObserver: Watcher });
after(() => Object.assign(globalThis, original));

const table = {
  id: "res_abcdefgh", fields: ["day","channel","amount"], columns: [2,0,7],
  rows: [
    ["2026-12-01","A","9007199254740993.01"],
    ["2026-12-01","B","123.4500"],
    ["2026-12-02","B","123.4500"],
    ["2026-12-03","A","42.00"],
  ],
};
const line = { kind: "line", dataset: 0, x: "day", y: ["amount"], series: "channel", title: "各渠道金额" };

it("projects sparse series by row without summing, zero-filling or matching identical amounts", () => {
  const grouped = groupRows(line, table);
  assert.deepEqual(grouped.labels, ["2026-12-01","2026-12-02","2026-12-03"]);
  assert.deepEqual(grouped.groups.map(g => grouped.labels.map((_, i) => g.indices[i])),
    [[0,undefined,3],[1,2,undefined]]);
  grouped.positions.forEach(({seriesIndex, dataIndex}, row) => {
    assert.equal(grouped.groups[seriesIndex].indices[dataIndex], row);
  });
  assert.equal(groupRows(line, { ...table, rows: [...table.rows, table.rows[0]] }), undefined);
});

it("reuses the exact projection across switches, keyboard selection and original-cell evidence", () => {
  const refs: string[] = [], picks: number[] = [];
  const view = createFigure(line, table, {
    selected: 0, openRef: (ref: string) => refs.push(ref),
    pick: (index: number) => { picks.push(index); view.select(index); },
  });
  const root = view.element;
  const switchTo = (kind: string) => root.querySelector('[data-mode="' + kind + '"]').click();
  assert.equal(root.querySelector(".d4-readout strong").textContent, "9007199254740993.01");
  root.querySelector(".d4-plot").dispatchEvent(Object.assign(new Event("keydown"), {key:"ArrowRight"}));
  root.querySelector('[aria-label="下一项"]').click();
  assert.deepEqual(picks, [1,2]);
  root.querySelector(".d4-readout button").click();
  assert.deepEqual(refs, ["res_abcdefgh#row=2&col=7"]);
  switchTo("table");
  const grid = root.querySelector("d4-live-table");
  assert.equal(grid.binding, table);
  assert.equal(grid.rows, table.rows);
  assert.equal(grid.selectedRow, 2);
  assert.equal(observers.size, 0);
  switchTo("bar");
  assert.equal(root.querySelector('[aria-pressed="true"]').textContent, "柱状图");
  assert.equal(root.querySelector(".d4-readout strong").textContent, "123.4500");
  assert.equal(root.querySelector(".d4-dimension").textContent, "2026-12-02");
  view.destroy();
  assert.equal(observers.size, 0);
});

it("uses Chinese annotations in the readout and table without renaming evidence fields", () => {
  const data = { ...table, captions: ["", "获客渠道", "实收金额"] };
  const view = createFigure(line, data, {});
  assert.match(view.element.querySelector(".d4-readout").textContent, /实收金额/);
  view.element.querySelector('[data-mode="table"]').click();
  const grid = view.element.querySelector("d4-live-table");
  assert.equal(grid.headers, table.fields);
  assert.equal(grid.names.get("amount"), "实收金额");
  assert.equal(grid.names.get("channel"), "获客渠道");
  assert.equal(grid.binding.columns[2], 7);
  view.destroy();
  const legacy = createFigure({ kind: "table", dataset: 0, y: [], title: "status, n, pct" },
    { id: table.id, fields: ["status", "n", "pct"], columns: [0, 1, 2], rows: [[0, 2, 100]] }, {});
  assert.equal(legacy.element.querySelector("h3").textContent, "状态分布");
  assert.equal(legacy.element.querySelector("h3").title, "status, n, pct");
  legacy.destroy();
});

it("keeps metric rows fixed and secondary selections out of the first result", () => {
  const actions = { selected: 2, pick: () => assert.fail("unexpected selection") };
  const secondary = createFigure({...line,dataset:1},table,actions);
  secondary.select(3);
  assert.equal(secondary.element.querySelector(".d4-readout strong").textContent, "9007199254740993.01");
  secondary.element.querySelector('[aria-label="下一项"]').click();
  assert.equal(secondary.element.querySelector(".d4-readout strong").textContent, "123.4500");
  secondary.destroy();
  const metric = createFigure({ ...line, kind:"metric", row:3, series:undefined, title:"<img src=x>" }, table, actions);
  metric.select(2);
  assert.equal(metric.element.querySelector(".iui-stat-value").textContent, "42.00");
  assert.equal(metric.element.querySelector("h3").textContent, "<img src=x>");
  assert.equal(metric.element.querySelector("img"), null);
  assert.equal(metric.element.querySelector(".d4-nav"), null);
  metric.destroy();
});

it("falls back locally for a rejected figure, empty scatter pairs and an unavailable drawing module", async () => {
  const scatter = { ...line, kind:"scatter", series:undefined };
  const data = { ...table, rows: [[1,"A",null], [null,"B",2]] };
  const empty = createFigure(scatter, data, {});
  assert.equal(empty.element.dataset.kind, "table");
  assert.equal(empty.element.querySelector("d4-live-table").rows, data.rows);
  empty.destroy();
  const missing = createFigure({ kind:"table", dataset:0, x:"day", y:[], fallback:"fields" }, table, {});
  assert.match(missing.element.querySelector(".d4-note").textContent, /字段/);
  assert.equal(missing.element.querySelector(".d4-switch"), null);
  missing.destroy();
  // Node has no browser /presentation/bound-charts.js URL. The failed lazy import
  // must only affect the plot still waiting for it, never a replacement view.
  const one = createFigure(line, table, {}), two = createFigure(line, table, {});
  for (const observer of observers) observer.reveal();
  two.element.querySelector('[data-mode="table"]').click();
  await until(() => one.element.dataset.kind === "table");
  assert.match(one.element.querySelector(".d4-note").textContent, /未能加载/);
  assert.equal(two.element.querySelector(".d4-note").textContent, "");
  one.destroy();
  two.destroy();
  assert.equal(observers.size, 0);
});
