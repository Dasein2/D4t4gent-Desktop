import assert from "node:assert/strict";
import { it } from "node:test";
import { harness, queries } from "./support-phase6.js";

const flags = { intelligentUI: true, coreTools: true, compactTools: true, leanTools: true };
const fence = (body: string) => "\n\x60\x60\x60d4-iui\n" + body + "\n\x60\x60\x60";
const headings = ["华东", "华南", "华北", "西南", "西北"].map(name => "### " + name);

it("reuses five saved IUI tables and leaves a gap at the exact heading of a rejected source or field", async () => {
  const h = await harness((turn, ids, phase) => {
    if (!phase && turn < headings.length) {
      return { name: "query_execute", args: { sql: "SELECT " + (turn + 1) + " AS n, 123.4500::numeric AS amount" } };
    }
    const headers = ids.slice(0, headings.length).map((id, i) => {
      const source = i === 2 && phase === 2 ? "res_unknown1" : id;
      const fields = i === 2 && phase === 3 ? ["n", "not_a_column"] : ["n", "amount"];
      return "data " + source + " " + JSON.stringify(fields);
    });
    // Exercise both per-block defaults and explicit indices into shared declarations.
    return { content: headings.map((heading, i) => heading + fence(phase % 2
      ? (i === 0 ? headers.join("\n") + "\n" : "") + '<DataTable dataset="' + i + '"/>'
      : headers[i] + "\n<DataTable/>")).join("\n") };
  }, flags);
  try {
    const first = await h.run("请查询五个区域，各给一张表格");
    assert.equal(first.task.status, "succeeded", JSON.stringify(first.task.error));
    const full = await h.service.readPresentation(first.task.id, h.owner);
    assert.equal((full.messages[0] as any).createSurface.dataModel.tables.length, headings.length);
    for (const phase of [1, 2, 3]) {
      h.reset(phase);
      const { task, events } = await h.run("给我表", phase === 1 ? undefined : { context: { reply_to: first.task.id } });
      const partial = phase > 1;
      const detail = JSON.stringify({ phase, error: task.error });
      assert.equal(task.context?.reply_to, first.task.id, detail);
      assert.equal(task.status, partial ? "incomplete" : "succeeded", detail);
      assert.equal(task.error?.code, partial ? "TABLE_PARTIAL" : undefined, detail);
      assert.equal(task.queries_used, 0, detail);
      assert.equal(task.turns, 1, detail);
      assert.equal(events.some(e => e.type === "tool_started"), false, detail);
      assert.equal(events.filter(e => e.type === "ui_ready" && e.data.partial_tables).length, partial ? 1 : 0);

      const read = () => h.service.readPresentation(task.id, h.owner);
      const { messages } = await read();
      const { live, tables } = (messages[0] as any).createSurface.dataModel;
      assert.deepEqual(tables.map((t: any) => t.rows[0].map(String)),
        (partial ? [1, 2, 4, 5] : [1, 2, 3, 4, 5]).map(n => [String(n), "123.4500"]));
      assert.deepEqual(live.web.map((b: any) => b.figures[0]?.dataset), partial ? [0, 1, undefined, 2, 3] : [0, 1, 2, 3, 4]);
      assert.deepEqual(live.web.map((b: any) => b.missingTables ?? 0), [0, 0, Number(partial), 0, 0]);
      assert.deepEqual(live.web.map((b: any) => task.answer!.slice(0, b.at).trimEnd().split("\n").at(-1)), headings);
      assert.doesNotMatch(JSON.stringify(messages), /res_unknown1|not_a_column/);
      for (const [i, block] of live.web.entries()) {
        if (partial && i === 2) {
          assert.match(block.iui, /未通过校验/);
          assert.doesNotMatch(block.iui, /<ResultView/);
        } else {
          assert.match(block.iui, /<ResultView slot="0"\/>/);
        }
      }
      if (phase === 3) {
        await assert.rejects(h.service.readPresentation(task.id, "different-owner"));
        await h.restart();
        assert.deepEqual((await read()).messages, messages);
        const saved = (await h.service.results.get(h.ids[4]!))!;
        await h.service.results.saveMeta({ ...saved, privacy: { masked_columns: ["amount"], boundary: "output-name-defense-in-depth" } });
        await assert.rejects(read(), /masked fields/);
      }
    }
  } finally { await h.close(); }
});

it("does not reuse an explicitly quoted result when the database scope or selected table changes", async () => {
  const h = await harness((turn, _ids, phase) => {
    if (!phase && !turn) return queries[0]!;
    return { content: phase ? "明细如下。" : "已查询销售。" };
  }, flags);
  try {
    const { task: parent } = await h.run("查询销售");
    assert.equal(parent.status, "succeeded");
    assert.equal(parent.results.length, 1);
    for (const change of [{ target_scope: "other" }, { tables: [{ schema: "public", name: "stores" }] }]) {
      h.reset(1);
      const { task, events } = await h.run("给我表", { context: { reply_to: parent.id, ...change } });
      assert.equal(task.error?.code, "VIEW_INCOMPLETE", JSON.stringify(task.error));
      assert.equal(task.surface_id, undefined);
      assert.equal(task.reused_results, undefined);
      assert.deepEqual(task.result_sources, []);
      assert.ok(!events.some(e => e.data.code === "VIEW_RESULTS_REUSED" || e.data.code === "TABLE_FALLBACK"));
    }
  } finally { await h.close(); }
});

it("reauthorizes a previous answer without a surface before sending reuse hints to the model", async () => {
  const h = await harness((turn, _ids, phase) => {
    if (!phase && !turn) return queries[0]!;
    return { content: "已查询销售。" };
  }, flags);
  try {
    const { task: parent } = await h.run("查询销售");
    assert.equal(parent.status, "succeeded");
    assert.equal(parent.surface_id, undefined);
    const meta = (await h.service.results.get(parent.results[0]!))!;
    await h.service.results.saveMeta({ ...meta, sourceAsset: { ref: "shared:unavailable", version: 1 } });
    const calls = h.declarations.length;
    h.reset(1);
    const { task, events } = await h.run("给我表");
    assert.equal(task.context?.reply_to, parent.id);
    assert.equal(task.error?.code, "RESULT_NOT_FOUND", JSON.stringify(task.error));
    assert.equal(h.declarations.length, calls);
    assert.equal(task.reused_results, undefined);
    assert.equal(task.surface_id, undefined);
    assert.ok(!events.some(e => e.data.code === "VIEW_RESULTS_REUSED"));
  } finally { await h.close(); }
});

it("recovers only the previously displayed fields in their published order", async () => {
  const h = await harness((turn, ids, phase) => {
    if (!phase && !turn) return queries[0]!;
    if (phase) return { content: "销售明细如下。" };
    return { content: "金额与地区。" + fence('data ' + ids[0] + ' ["amount","region"]\n<DataTable/>') };
  }, flags);
  try {
    const { task: parent } = await h.run("查询销售，表格只展示金额和地区");
    assert.equal(parent.status, "succeeded", JSON.stringify(parent.error));
    const meta = (await h.service.results.get(parent.results[0]!))!;
    assert.equal(meta.columns.length, 5);
    const read = async (id: string) => (await h.service.readPresentation(id, h.owner)).messages[0] as any;
    const before = (await read(parent.id)).createSurface.dataModel.tables;
    assert.deepEqual(before[0].fields, ["amount", "region"]);
    h.reset(1);
    const { task, events } = await h.run("给我表");
    assert.equal(task.status, "succeeded", JSON.stringify(task.error));
    assert.deepEqual(task.reused_results, parent.results);
    assert.equal(task.queries_used, 0);
    assert.ok(events.some(e => e.data.code === "TABLE_FALLBACK"));
    assert.deepEqual((await read(task.id)).createSurface.dataModel.tables, before);
  } finally { await h.close(); }
});

it("does not select the first of two HTML sources when the table has no dataset index", async () => {
  const h = await harness((turn, ids) => {
    if (turn < 2) return { name: "query_execute", args: { sql: "SELECT " + (turn + 1) + " AS n" } };
    const headers = ids.slice(0, 2).map(id => 'data ' + id + ' ["n"]').join("\n");
    const body = headers + '\n<figure data-chart="table"></figure>';
    return { content: "明细如下。" + fence(body).replace("d4-iui", "d4-html") };
  }, flags);
  try {
    const { task, events } = await h.run("给我表格");
    assert.equal(task.results.length, 2);
    assert.equal(task.error?.code, "VIEW_INCOMPLETE", JSON.stringify(task.error));
    assert.equal(task.error?.view_issue, "result_id");
    assert.equal(task.surface_id, undefined);
    assert.ok(!events.some(e => e.data.code === "TABLE_FALLBACK" || e.type === "ui_ready"));
  } finally { await h.close(); }
});
