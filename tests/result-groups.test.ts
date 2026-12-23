import assert from "node:assert/strict";
import { it } from "node:test";
import { organizeResults, resultCatalog, resultColumnLabel, resultTitle } from "../web/answer-evidence.js";

it("prioritizes a reused answer and named snapshots without guessing from row counts or query order", () => {
  const main = { id: "res_1234abcd", taskId: "one", label: "Local SQL on res_11111111", columns: [{ name: "订单号" }], rowCount: 883 };
  const other = { id: "res_1234abce", taskId: "one", rowCount: 2000 };
  const pin = { id: "res_1234abcf", taskId: "one" };
  const upload = { id: "res_1234abc0", taskId: "one", upload: { filename: "sample.csv" } };
  const turns = [
    { id: "one", status: "succeeded", goal: "查询" },
    { id: "two", status: "succeeded", goal: "导出", answer: "请使用 res_1234abcd 和 res_1234abcd#row=1&col=2" },
    { id: "three", status: "cancelled", goal: "测试", answer: other.id },
  ];
  const rows = [main, pin, other, upload];
  const groups = organizeResults(rows, turns, [{ result_id: pin.id, name: "快照" }]);
  assert.deepEqual(groups.final, [main, pin]);
  assert.equal(groups.ranked.get(main.id), 2);
  assert.deepEqual(groups.intermediate, [other]);
  assert.deepEqual(groups.uploads, [upload]);
  assert.equal(resultCatalog(rows, turns).names.get(main.id).name, "1 · 订单号");
});

it("never promotes a failed result or an unowned reference", () => {
  const rows = [{ id: "res_12345678", taskId: "one", error: "failure" }];
  const groups = organizeResults(rows, [{ id: "one", status: "succeeded", answer: "res_12345678 res_87654321" }]);
  assert.deepEqual(groups.final, []);
  assert.deepEqual(groups.intermediate, rows);
});

it("uses Chinese descriptions without changing field keys, snapshot identity or an unrelated turn", () => {
  const columns = (names: string[]) => names.map(name => ({ name }));
  for (const [key, title] of [["status", "状态分布"], ["nsfw", "敏感内容标记分布"], ["type", "类型分布"], ["audit", "审核分布"]]) {
    const result = { columns: columns([key!, "n", "pct"]) };
    assert.equal(resultTitle(result), title);
    assert.equal(result.columns[0]!.name, key);
  }
  const legacy = { label: "data recency per candidate table", columns: columns(["src","min_c","max_c","n"]) };
  assert.equal(resultTitle(legacy), "各候选表的数据时效");
  assert.equal(resultTitle({ label: "recent community_acl rows", columns: columns(["n"]) }), "近期 community_acl 记录");
  assert.equal(resultTitle(legacy, "最近更新时间"), "最近更新时间");
  assert.equal(resultTitle({ label: "monthly revenue by channel", columns: columns(["channel", "amount"]) }), "各渠道的每月营收");
  assert.equal(resultTitle({ ...legacy, label: "业务时间范围" }, "次选标题"), "业务时间范围");
  assert.equal(resultTitle({ upload: { filename: "ledger.csv" } }), "ledger.csv");
  assert.equal(resultColumnLabel({ name: "src", displayName: "数据表" }), "数据表");
  assert.equal(resultColumnLabel({ name: "n" }, new Map([["n", "订单数"]])), "订单数");
  assert.equal(resultColumnLabel({ name: "pct" }), "百分比");
  assert.equal(resultColumnLabel({ name: "unknown_key" }), "unknown_key");
  assert.equal(resultColumnLabel({ name: "constructor" }), "constructor");
  assert.equal(resultColumnLabel({ name: "min_c" }), "c 最小值");
});
