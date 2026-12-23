import assert from "node:assert/strict";
import { it } from "node:test";
import { answerValueRefs } from "../src/agent/analysis-workflow.js";
import { prepareViewRepair } from "../src/agent/view-repair.js";
import { harness, plan, queries, fence, defer, salesUI } from "./support-phase6.js";
import { until } from "./support.js";

const flags = { intelligentUI: true, leanTools: true, coreTools: true, compactTools: true };
const chart = { name: plan.name, args: { ...plan.args, delivery: "chart" } };
const table = "\n<table headers={fields} rows={rows}/>";
const columns = ["day", "events", "total_ms", "mean_ms", "seconds"];
const header = (id: string) => "data " + id + " " + JSON.stringify(columns);

it("handles a seven-day answer, zero-tool redraws, then seven fresh monthly findings with duplicate declarations", async () => {
  const h = await harness((turn, ids, phase) => {
    if (phase === 1 || phase === 2) {
      const data = header(ids[0]!);
      // The extra line outside the program used to be mistaken for the whole answer.
      return { chunks: ["da", "ta " + ids[0] + "\n", JSON.stringify(columns)], content: fence(data + table) };
    }
    if (!turn) return { name: chart.name, args: { ...chart.args, window: phase ? "30d" : "7d" } };
    if (turn === 1) return { name: "query_execute", args: { sql:
      "SELECT i AS day,i AS events,1000*i*i AS total_ms,1000*i AS mean_ms,i AS seconds FROM generate_series(1," +
      (phase ? 30 : 7) + ") i ORDER BY i" } };
    const id = ids.at(-1)!;
    const prose = (phase ? [3,22,0,11,19,28,29] : [1,3,5,6]).map(row =>
      "第" + (row + 1) + "日 " + id + "#row=" + row + "&col=4").join("、");
    const data = header(id);
    return { content: prose + "\n" + (phase ? data : "") + fence(data + table) };
  }, flags);
  try {
    const parent = (await h.run("近一周每日平均时长")).task;
    assert.equal(parent.status, "succeeded", JSON.stringify(parent.error));
    for (const phase of [1, 2]) {
      h.reset(phase);
      const { task, events } = await h.run(phase === 1 ? "继续可视化" : "换成柱状图",
        phase === 1 ? { context: { reply_to: parent.id, visualization: {} } } : undefined);
      assert.equal(task.status, "succeeded", JSON.stringify(task.error));
      assert.equal(task.turns, 1);
      assert.equal(task.queries_used, 0);
      assert.equal(task.answer, parent.answer);
      assert.equal(task.evidence_status, "sourced");
      assert.ok(events.some(e => e.data.code === "VIEW_RESULTS_REUSED"));
      assert.ok(!events.some(e => e.type === "tool_started"));
      assert.equal(events.filter(e => e.type === "ui_ready").length, 1);
      const publicText = events.filter(e => ["message_delta","answer_ready","task_finished"].includes(e.type));
      assert.doesNotMatch(JSON.stringify(publicText.map(e => e.data.answer ?? e.data.text)), /findings|data res_|d4-ui/);
    }
    h.reset(3);
    const { task, events } = await h.run("我要近一月的", { context: { reply_to: parent.id, visualization: {} } });
    assert.equal(task.status, "succeeded", JSON.stringify(task.error));
    assert.equal(task.turns, 3);
    assert.equal(task.evidence_status, "sourced");
    assert.equal(task.analysis_plan?.window, "30d");
    assert.deepEqual(task.result_sources, [h.ids.at(-1)]);
    assert.equal(answerValueRefs(task.answer!).length, 7);
    assert.ok(!task.answer!.includes(h.ids[0]!));
    assert.doesNotMatch(task.answer!, /findings|data res_/);
    assert.ok(!events.some(e => ["CITATION_REPAIR","VIEW_REPAIR","VIEW_RESULTS_REUSED"].includes(String(e.data.code))));
    const snapshot = await h.service.readPresentation(task.id, h.owner);
    assert.equal((snapshot.messages[0] as any).createSurface.dataModel.tables[0].rows.length, 30);
  } finally { await h.close(); }
});

it("keeps the original answer and attempts at most one isolated repair with no changes to citations or data", async () => {
  const h = await harness((turn, ids, phase) => {
    if (!turn) return chart;
    if (turn === 1) return queries[0]!;
    const id = ids.at(-1)!;
    const data = 'data ' + id + ' ["region","amount"]';
    const good = data + table;
    if (turn === 2) {
      const source = phase === 3 ? data + "\n<unsupported/>" : phase === 4 ? data.replace("amount","typo") + table
        : phase === 5 ? data + "\nconst [x,setX]=useState(1+1)\n<box/>"
        : data + "\nconst x = 1 +\n<box/>";
      return { content: "- 首行金额 **123.4500**（" + id + "#row=0&col=1）" + (phase === 6 ? "" : fence(source)) };
    }
    if (phase === 1) return { content: fence(good.replace("region", "day")) };
    if (phase === 2) return { name: "query_execute", args: { sql: "SELECT 777 AS forbidden" } };
    if (phase === 3) return { content: fence(data + "\n<unsupported/>") };
    return { content: "更改原回答 88888" + fence(good) };
  }, flags);
  try {
    const query = h.session.db.query.bind(h.session.db);
    let forbidden = 0;
    h.session.db.query = (...args) => {
      if (args[0].includes("777")) forbidden++;
      return query(...args);
    };
    for (const [phase, issue] of ["syntax","syntax","syntax","unsupported","fields","state","missing"].entries()) {
      h.reset(phase);
      const { task, events } = await h.run("生成交互式表格");
      const notices = events.filter(e => e.data.code === "VIEW_REPAIR");
      assert.equal(notices.length, 1, JSON.stringify(task.error));
      assert.equal(notices[0]!.data.reason, issue);
      assert.equal(task.turns, 4);
      assert.equal(h.declarations.at(-1)!.names.length, 0);
      assert.equal(forbidden, 0);
      assert.equal(events.filter(e => e.type === "tool_started" && e.data.tool === "query_execute").length, 1);
      assert.equal(task.results.length, 1);
      assert.equal(task.answer, "- 首行金额 **123.4500**（" + h.ids.at(-1) + "#row=0&col=1）");
      assert.equal(events.filter(e => e.type === "answer_ready").length, 1);
      assert.doesNotMatch(JSON.stringify(h.service.history.listEvents(task.id)), /更改原回答|错误金额|<unsupported|__node|777 AS forbidden/);
      if ([1,2,3].includes(phase)) {
        assert.equal(task.error?.code, "VIEW_INCOMPLETE");
        assert.equal(task.error?.view_issue, issue);
        assert.ok(events.some(e => e.data.code === "VIEW_REPAIR_REJECTED"));
        assert.ok(!task.surface_id && !events.some(e => e.type === "ui_ready"));
      } else {
        assert.equal(task.status, "succeeded", JSON.stringify(task.error));
        assert.equal(task.evidence_status, "sourced");
        assert.equal(events.filter(e => e.type === "ui_ready").length, 1);
      }
    }
  } finally { await h.close(); }
});

it("does not substitute an ambiguous or unauthorized source even if a repair might fix it", () => {
  const id = "res_abcdefgh";
  const review = { status: "supported" as const, refs: [id+"#row=1&col=1"], limitations: [] };
  const columns = new Map([[id, ["name", "value"]]]);
  for (const code of ["unreviewed","binding","result_id","header_conflict"] as const)
    assert.equal(prepareViewRepair(code, salesUI, review, columns), undefined);
  assert.equal(prepareViewRepair("missing", 'data res_ijklmnop ["name","value"]', review, columns), undefined);
  const fix = prepareViewRepair("missing", undefined, review, columns)!;
  assert.equal(fix.accepts('data res_ijklmnop ["name","value"]' + table), false);
  assert.equal(fix.accepts('data ["name","value"]' + table), true);
});

it("attempts just one repair for unsupported markup, never retries ambiguous declarations and fails closed for a changed scope without a review", async () => {
  const h = await harness((turn, ids, phase) => {
    if (phase === 2) return { content: "" + fence('data ' + ids[0] + ' ["region","amount"]' + table) };
    if (!turn) return chart;
    if (turn === 1) return queries[0]!;
    const data = "data " + ids.at(-1) + ' ["region","amount"]';
    return { content: "金额 123.4500\n" + (phase ? "data " + ids.at(-1) + ' ["day","amount"]' : "") +
      fence(data + (phase ? table : "\n<invalid/>")) };
  }, flags);
  try {
    const first = (await h.run("生成图表")).task;
    assert.equal(first.error?.view_issue, "unsupported");
    assert.equal(first.turns, 4);
    h.reset(1);
    const next = (await h.run("生成图表")).task;
    assert.equal(next.error?.view_issue, "header_conflict");
    assert.equal(next.turns, 3);
    assert.ok(!next.surface_id);
    h.reset(2);
    const bad = (await h.run("给我近一年的图表", { context: { visualization: {}, reply_to: first.id } })).task;
    assert.equal(bad.error?.view_issue, "unreviewed");
    assert.equal(bad.turns, 1);
    assert.ok(!bad.surface_id && !bad.answer);
  } finally { await h.close(); }
});

it("discards a repair that finishes after cancellation", async () => {
  const hold = defer();
  const h = await harness((turn, ids) => {
    if (!turn) return chart;
    if (turn === 1) return queries[0]!;
    const ref = ids[0] + "#row=0&col=1";
    if (turn === 2) return { content: "金额 123.4500 " + ref + fence(salesUI.replace("bars","unknown")) };
    return { hold: hold.promise, chunks:[fence(salesUI)], content:"" };
  }, flags);
  try {
    const {task,events} = h.submit("画柱状图");
    await until(() => h.declarations.length === 4, 15000);
    await h.session.cancelTask(task.id);
    hold.resolve();
    await until(() => !!task.finished_at, 10000);
    assert.equal(task.status, "cancelled");
    assert.ok(!events.some(e => e.type === "ui_ready"));
    assert.equal(h.service.history.presentation(task.id, h.owner), undefined);
  } finally { hold.resolve(); await h.close(); }
});
