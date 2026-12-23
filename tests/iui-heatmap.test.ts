import assert from "node:assert/strict";
import { it } from "node:test";
import { init, use } from "echarts/core";
import { SVGRenderer } from "echarts/renderers";
import { parseHTML } from "linkedom";
import { heatmapOptions } from "../web/presentation/html/plots.js";
import { createFigure, heatmapRows } from "../web/presentation/iui/figure.js";

use([SVGRenderer]);
const figure = { kind: "heatmap", dataset: 0, x: "add_date", y: ["sid","click_cnt"], title: "各人物每日点击" };
const table = {
  id: "res_activity", fields: ["add_date","sid","click_cnt"], columns: [3,0,6],
  // Day-first rows with repeated counts. The chart must not reorder the underlying rows.
  rows: Array.from({length: 7 * 34}, (_, i) => [
    "2026-12-" + (15 + Math.floor(i / 34)), "人物" + String(i % 34 + 1).padStart(2, "0"),
    i === 136 ? "1190" : String(i % 71),
  ]),
};
const light = { ink:"#172b44", muted:"#607188", panel:"#fff", accent:"#3478ed" };
const dark = { ink:"#ecf3ff", muted:"#a6b7ca", panel:"#101827", accent:"#82b3ff" };

it("renders all 34 people and seven dates in query order on narrow and wide heatmaps", () => {
  const matrix = heatmapRows(figure, table);
  assert.equal(matrix.cells.length, 238);
  assert.deepEqual(matrix.cells[136], [4,0,1190]);
  for (const {width,colors} of [{width:792,colors:light},{width:318,colors:dark}]) {
    const options = heatmapOptions(matrix, table, [1,2], width, colors);
    const chart = init(null, null, {renderer:"svg", ssr:true, width, height:870});
    try {
      chart.setOption({...options, animation:false});
      const svg = chart.renderToSVGString();
      assert.equal(svg.match(/>人物\d\d<\/text>/g)?.length, 34);
      assert.equal(svg.match(/>(?:2026-)?12-19<\/text>/g)?.length, 2);
      assert.match(svg, />1190<\/text>/);
      const first = chart.convertToPixel({seriesIndex:0}, [0,0]);
      const last = chart.convertToPixel({seriesIndex:0}, [6,33]);
      assert.ok(last[1] - first[1] >= 33 * 22);
      assert.ok(last[0] - first[0] >= 6 * 32);
      assert.equal(options.tooltip.formatter({dataIndex:136}), "2026-12-19 · 人物01\nclick_cnt   1190");
      assert.equal(options.series[0].emphasis.itemStyle.borderColor, colors.ink);
    } finally { chart.dispose(); }
  }
});

it("keeps the exact selected coordinate, measure and evidence after switching to the table", () => {
  const {document} = parseHTML("<html><body></body></html>");
  const original = {document:globalThis.document, ResizeObserver:globalThis.ResizeObserver};
  Object.assign(globalThis,{document, ResizeObserver:class {observe() {} disconnect() {}}});
  try {
    const refs:string[] = [];
    const view = createFigure(figure, table, {selected:0, openRef:(ref:string)=>refs.push(ref)});
    const root = view.element;
    assert.equal(root.querySelector(".d4-plot").style.height, "870px");
    view.select(136);
    const readout = root.querySelector(".d4-readout");
    assert.match(readout.textContent, /2026-12-19.*人物01.*1190/);
    readout.querySelectorAll("button").forEach((button: HTMLButtonElement) => button.click());
    assert.deepEqual(refs, ["res_activity#row=136&col=0", "res_activity#row=136&col=6"]);
    root.querySelector('[data-mode="table"]').click();
    assert.equal(root.querySelector("d4-live-table").selectedRow, 136);
    view.destroy();
  } finally { Object.assign(globalThis, original); }
});

it("leaves missing coordinates blank, rejects collisions and keeps precise values in tooltips", () => {
  const sparse = {...table, rows:[["Wed","A","0"],["Thu","B","9007199254740993"]]};
  const matrix = heatmapRows(figure, sparse);
  assert.equal(matrix.cells.length, 2);
  assert.deepEqual(matrix.cells[0], [0,0,0]);
  const options = heatmapOptions(matrix, sparse, [1,2], 318, light);
  assert.equal(options.tooltip.formatter({dataIndex:1}), "Thu · B\nclick_cnt   9007199254740993");
  assert.equal(heatmapRows(figure, {...sparse,rows:[...sparse.rows,["Wed","A","1"]]}), undefined);
});
