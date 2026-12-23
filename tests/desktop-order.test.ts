import { test } from "node:test";
import assert from "node:assert/strict";

const { nextSort, resultSort, sourceRows } = await import(new URL("../web/desktop-document.js", import.meta.url).href);

test("source sort cycles preserve multi-column priority and SQL aliases use column indices", () => {
  const id = { column: "id", direction: "asc" };
  const time = { column: "add_time", direction: "desc" };
  const table = { kind: "table", data: { columns: [{ name: "id" }, { name: "add_time" }] }, sort: [id, time] };
  assert.deepEqual(nextSort(table, 0, { multi: true }), [{ ...id, direction: "desc" }, time]);
  assert.deepEqual(nextSort(table, 1, { multi: true }), [id]);
  assert.deepEqual(nextSort(table, 1, { direction: "desc" }), [time]);
  assert.deepEqual(nextSort(table, 0, { direction: "clear" }), []);
  assert.deepEqual(table.sort, [id, time]);
  const query = { kind: "query", data: { columns: [{ name: "id" }, { name: "id" }] }, sort: [{ ...id, index: 0 }] };
  assert.deepEqual(nextSort(query, 1, { multi: true }), [{ ...id, index: 1 }]);
  assert.deepEqual(nextSort(query, 0, {}), [{ ...id, direction: "desc", index: 0 }]);
});

test("current-page sort preserves the database page and only reorders its slice of a SQL export", () => {
  const pageSort = { column: "id", index: 0, direction: "asc" };
  const rows = [["9007199254740993"], ["9007199254740992"], [null]];
  const table = { kind: "table", offset: 200, data: { rows }, grid: { pageSort } };
  const expected = [[null], ["9007199254740992"], ["9007199254740993"]];
  assert.deepEqual(sourceRows(table), expected);
  assert.deepEqual(sourceRows(table, true), expected);
  assert.equal(sourceRows({ ...table, grid: {} }), rows);
  assert.equal(rows[0][0], "9007199254740993");
  const data = { rows: [[1], [4], [5], [3], [2]] };
  const query = {
    kind: "query", resultPage: 1, pageSize: 2, data, sorted: resultSort(data.rows, 0, "desc"), grid: { pageSort },
  };
  assert.deepEqual(sourceRows(query), [[2], [3]]);
  assert.deepEqual(sourceRows(query, true), [[5], [4], [2], [3], [1]]);
  assert.deepEqual(sourceRows({ ...query, grid: {} }), [[3], [2]]);
  assert.deepEqual(sourceRows({ ...query, grid: {} }, true), [[5], [4], [3], [2], [1]]);
  assert.deepEqual(data.rows, [[1], [4], [5], [3], [2]]);
});
