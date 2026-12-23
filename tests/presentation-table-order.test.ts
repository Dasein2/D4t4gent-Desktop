import assert from "node:assert/strict";
import { it } from "node:test";
import { publishedTableLabels, tableCaptions, tableHeading, tablePositions } from "../web/presentation/live/table-order.js";
import "../web/presentation/live/table.js";

it("sorts the filtered table before paging while preserving chart order and original evidence indices", () => {
  const rows = ["9007199254740993.01", "0", "9007199254740993.00", "0", "-0.01"]
    .map((amount, i) => ({ cells: ["本月", amount], i: i * 2 + 1, lit: i === 3 }));
  const select = (direction: string) =>
    tablePositions(rows, { column: 1, direction }, row => row.cells).map(i => rows[i]);
  assert.deepEqual(select("asc").map(row => row.i), [9, 3, 7, 5, 1]);
  assert.deepEqual(select("desc").map(row => row.i), [1, 5, 3, 7, 9]);
  assert.equal(select("desc").slice(2, 4)[1].lit, true);
  assert.deepEqual(rows.map(row => row.i), [1, 3, 5, 7, 9]);
  assert.deepEqual(tablePositions(rows), [0, 1, 2, 3, 4]);
});

it("keeps Chinese labels distinct and cycles the header button through ascending, descending and original order", () => {
  assert.deepEqual(tableCaptions(["status", "n", "pct"], ["审核状态"]), ["审核状态", "数量", "百分比"]);
  assert.deepEqual(tableCaptions(["n", "count"]), ["数量（n）", "数量（count）"]);
  let order;
  const press = (column: number, state: string | undefined, arrow: string) => {
    const header = tableHeading({ field: "n", name: "记录数", column, order, onSort: next => order = next });
    assert.match(header.strings.join(""), /<button type="button"/);
    assert.ok(header.values.includes(arrow));
    if (state) assert.ok(header.values.includes(state));
    header.values.find(value => typeof value === "function")();
  };
  press(1, undefined, "↕");
  assert.deepEqual(order, { column: 1, direction: "asc" });
  press(1, "ascending", "↑");
  assert.deepEqual(order, { column: 1, direction: "desc" });
  press(1, "descending", "↓");
  assert.equal(order, undefined);
  press(1, undefined, "↕");
  press(0, undefined, "↕");
  assert.deepEqual(order, { column: 0, direction: "asc" });
});

it("keeps published column descriptions scoped to their own result and ignores unrelated components", () => {
  const { labels, fieldLabels } = publishedTableLabels({
    tables: [
      { id: "a", fields: ["n", "src"], captions: ["订单数", "source"] },
      { id: "b", fields: ["n"], captions: ["人数"] },
    ],
    live: { web: [{ figures: [
      { dataset: 0, title: "total" }, { dataset: 0, title: "订单统计" }, { dataset: 2, title: "其他说明" },
    ] }] },
  });
  assert.deepEqual([...labels], [["a", "订单统计"]]);
  assert.deepEqual([...fieldLabels.get("a")], [["n", "订单数"]]);
  assert.deepEqual([...fieldLabels.get("b")], [["n", "人数"]]);
});

it("locates the selected evidence row on its sorted page without changing the bound order", () => {
  const Table = customElements.get("d4-live-table")!;
  const grid = new Table();
  const rows = Array.from({ length: 30 }, (_, i) => [30-i]);
  const fields = ["amount"];
  Object.assign(grid, { headers: fields, rows, binding: { id: "res_a", columns: [4], fields, rows } });
  grid.willUpdate(new Map([["binding", undefined], ["headers", undefined], ["rows", undefined]]));
  grid.order = { column: 0, direction: "asc" };
  grid.selectedRow = 0;
  grid.willUpdate(new Map([["order", undefined], ["selectedRow", undefined]]));
  assert.equal(grid.page, 1);
  assert.equal(grid.positions[29], grid.highlight);
  assert.equal(grid.refs[grid.positions[29]][0], "res_a#row=0&col=4");
  assert.equal(rows[0][0], 30);
});
