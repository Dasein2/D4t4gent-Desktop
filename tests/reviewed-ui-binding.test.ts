import assert from "node:assert/strict";
import { it } from "node:test";
import { fence, harness, reviewedPair } from "./support-phase6.js";
import { evalUI } from "./support-live.js";
import { compileLive } from "../src/presentation/live/compiler.js";
import { reviewedHeaders } from "../src/agent/interactive-answer.js";

const flags = { intelligentUI: true, coreTools: true, compactTools: true, leanTools: true };
const storeUI = [
  'data ["store","amount"]',
  '<box><bars labels={rows.map(r=>r[0])} values={rows.map(r=>r[1])} value={selected} onChange={setSelected}/>',
  '<cell field="amount" row={selected}/></box>',
].join("\n");

it("requires a full reviewed schema and unique names before completing an omitted ID", () => {
  const [a, b] = ["res_abcdefgh", "res_ijklmnop"] as const;
  const review = { status: "supported" as const, refs: [a + "#row=0&col=1", b + "#row=0&col=1"], limitations: [] };
  const schema = new Map([[a, ["store", "amount"]]]);
  assert.throws(() => compileLive(storeUI, review, false, schema));
  schema.set(b, ["region", "amount"]);
  assert.equal(compileLive(storeUI, review, false, schema).binding?.id, a);
  schema.set(a, ["store", "amount", "store"]);
  assert.throws(() => compileLive(storeUI, review, false, schema));
  schema.set(a, ["STORE", "amount"]);
  assert.throws(() => compileLive(storeUI, review, false, schema));
});

it("bounds model hints, excludes ambiguous fields and includes the anchor in wide projections", () => {
  const id = "res_abcdefgh";
  const review = { status: "supported" as const, refs: [id + "#row=0&col=25"], limitations: [] };
  const fields = Array.from({ length: 26 }, (_, i) => "field" + i);
  fields.splice(0, 3, "duplicate", "duplicate", "bad\nfield");
  const hint = reviewedHeaders(review, new Map([[id, fields]]));
  assert.doesNotMatch(hint, /duplicate|bad/);
  assert.ok(hint.length <= 2400);
  const live = compileLive(hint + "\n<table headers={fields} rows={rows}/>", review);
  assert.equal(live.binding?.fields.length, 12);
  assert.ok(live.binding?.fields.includes("field25"));
});

it("binds an omitted ID to the sole matching reviewed projection and reauthorizes it after restart", async () => {
  const receipts: string[] = [];
  const h = await harness((turn, ids) => reviewedPair(turn, ids, storeUI), {
    ...flags,
    onRequest(payload) {
      const last = payload.messages.filter((m: any) => m.role === "tool").at(-1);
      if (last) receipts.push(JSON.stringify(last.content));
    },
  });
  try {
    const { task, events } = await h.run("对比销售额，展示门店金额", { context: { visualization: {} } });
    assert.equal(task.status, "succeeded", JSON.stringify(task.error));
    assert.equal(h.ids.length, 2);
    const [sales, stores] = h.ids;
    assert.deepEqual(task.result_sources, [sales, stores]);
    for (const id of h.ids) assert.match(receipts.join(""), new RegExp("data\\s+" + id + "\\s+\\["));
    assert.equal(events.filter(e => e.type === "ui_ready").length, 1);
    const before = await h.service.readPresentation(task.id, h.owner);
    const { live, tables } = (before.messages[0] as any).createSurface.dataModel;
    assert.deepEqual(live.binding, { id: stores, fields: ["store", "amount"] });
    assert.equal(tables.length, 1);
    assert.equal(tables[0].id, stores);
    assert.deepEqual(tables[0].columns, [1, 2]);
    assert.deepEqual(tables[0].rows, [["A", "60.00"], ["B", "40.00"]]);
    const first = await evalUI(live, tables);
    const id = first.tree.children[0].children[0].props.onChange;
    const next = await evalUI(live, tables, { id, value: 1 });
    assert.equal(next.tree.children[0].children[1].props.row, 1);
    await h.restart();
    assert.deepEqual((await h.service.readPresentation(task.id, h.owner)).messages, before.messages);
  } finally { await h.close(); }
});

for (const [reason, header] of [
  ["ambiguous fields in two reviewed results", () => 'data ["region","amount"]'],
  ["unique fields without a reviewed cell", () => 'data ["store","region"]'],
  ["explicit ID for the wrong reviewed result", (ids: string[]) => 'data ' + ids[0] + ' ["store","amount"]'],
  ["explicit unreviewed ID", () => 'data res_0123456789abcdef ["store","amount"]'],
] as const) {
  it("never substitutes a different binding for " + reason, async () => {
    const h = await harness((turn, ids) => reviewedPair(turn, ids,
      header(ids) + '\n<table headers={fields} rows={rows}/>'), flags);
    try {
      const { task, events } = await h.run("展示销售明细", { context: { visualization: {} } });
      if (reason.startsWith("unique")) {
        assert.equal(task.status,"succeeded",JSON.stringify(task.error));
        const snapshot = await h.service.readPresentation(task.id,h.owner);
        assert.equal((snapshot.messages[0] as any).createSurface.dataModel.tables[0].id,h.ids[1]);
        return;
      }
      assert.equal(task.error?.code, "VIEW_INCOMPLETE");
      if (reason.startsWith("ambiguous")) {
        assert.equal(task.error?.view_issue, "result_id");
        assert.match(task.error?.hint ?? "", /唯一确定/);
        assert.doesNotMatch(JSON.stringify(task.error), /res_|<table|可继续生成图表/);
        assert.ok(events.some(e => e.data.code === "INTERACTIVE_FALLBACK" && e.data.reason === "result_id"));
      }
      assert.match(task.answer!, /123\.4500/);
      assert.equal(task.surface_id, undefined);
      assert.ok(!events.some(e => e.type === "ui_message" || e.type === "ui_ready"));
      assert.equal(h.service.history.presentation(task.id, h.owner), undefined);
      assert.equal(h.declarations.length, 4);
    } finally { await h.close(); }
  });
}

it("keeps direct prose from both sources while binding only the matching sales fields", async () => {
  const h = await harness((turn, ids) => {
    if (turn < 3) return reviewedPair(turn, ids);
    return { content: "华东销售额 123.4500 门店金额 60.00" + fence('data ["day","amount"]\n<table headers={fields} rows={rows}/>') };
  }, flags);
  try {
    const { task } = await h.run("给我一张交互式表格");
    assert.equal(task.status, "succeeded", JSON.stringify(task.error));
    assert.match(task.answer!, /华东销售额.*123\.4500/);
    assert.match(task.answer!, /门店金额.*60\.00/);
    assert.doesNotMatch(task.answer!, /findings|d4-ui/);
    const { messages } = await h.service.readPresentation(task.id, h.owner);
    const { live, tables } = (messages[0] as any).createSurface.dataModel;
    assert.deepEqual(live.binding, { id: h.ids[0], fields: ["day", "amount"] });
    assert.equal(tables.length, 1);
    assert.deepEqual(tables[0].columns, [3, 1]);
    assert.deepEqual(tables[0].rows, [["2026-12-01", "123.4500"], ["2026-12-02", "98.1200"]]);
  } finally { await h.close(); }
});
