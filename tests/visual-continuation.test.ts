import assert from "node:assert/strict";
import { it } from "node:test";
import { isVisualChange, requiresProgram } from "../src/agent/completion.js";
import { visualContinuation } from "../src/agent/visual-continuation.js";
import type { TaskRecord } from "../src/agent/runtime.js";
import type { ResultMeta } from "../src/results/store.js";
import { fence, harness, plan, queries, salesUI } from "./support-phase6.js";

it("distinguishes a pure change of chart from a request needing a new analysis", () => {
  for (const goal of ["继续可视化", "继续画图", "请继续可视化一下。", "换成柱状图", "改用折线图", "换成一个饼图吧", "改成桑基图", "Switch to a bar chart"]) {
    assert.ok(isVisualChange(goal), goal);
    assert.ok(requiresProgram({ goal }), goal);
  }
  for (const goal of ["我要近一月的", "按周汇总", "继续可视化近一月的", "换成柱状图，按用户去重", "换成总时长折线图",
    "只看昨日", "改用折线图\n刷新数据", "不要继续可视化", "怎么画图？", "改成折线图，另加同比", "switch to a bar chart by country"])
    assert.equal(isVisualChange(goal), false, goal);
  assert.ok(requiresProgram({ goal: "继续可视化，范围换成近一月" }));
  assert.equal(requiresProgram({ goal: "不要继续可视化" }), false);
});

function fixture() {
  const session = "sess_continuation", owner = "account/a", id = "res_abcdefgh";
  const refs = [id + "#row=0&col=1", id + "#row=1&col=1"];
  const meta: ResultMeta = { id, sessionId: session, columns: [{ name: "day", type: "text" }, { name: "value", type: "numeric" }],
    rowCount: 2, bytes: 40, sql: "", truncated: "none", durationMs: 1, createdAt: "", preview: [], previewRows: 0 };
  const parent: TaskRecord = {
    id: "task_parent", session_id: session, goal: "前两天", status: "succeeded", evidence_status: "bound",
    turns: 4, created_at: "", queries_used: 1, results: [id], artifacts: [], context: { target_scope: "analytics" },
    analysis_plan: { kind: "descriptive", scope_status: "ready", delivery: "answer", metric: "value", window: "前两天",
      definition_basis: "fixture", answered_at_lock: 1 },
    analysis_review: { status: "supported", refs, limitations: [] },
    answer: "- 首日 **50.00%**（" + refs[0] + "）\n- 次日 **123.46**（" + refs[1] + "）",
  };
  const child: TaskRecord = { id: "task_child", session_id: session, goal: "继续可视化", status: "running",
    context: { reply_to: parent.id, target_scope: "analytics" }, turns: 0, queries_used: 0, results: [], artifacts: [], created_at: "" };
  const lineage = [meta];
  const calls: string[] = [];
  const workspace = { async authorizedLineages(sessionId: string, ownerKey: string, ids: string[]) {
    calls.push("authorize");
    assert.equal(sessionId, session);
    assert.deepEqual(ids, [id]);
    if (ownerKey !== owner) throw new Error("not owner");
    return { lineages: [lineage], recheck: () => { calls.push("recheck"); } };
  } };
  const rows = [["A", "0.5"], ["B", "123.456"]];
  const db = { id: session, assertAssetAccess() { calls.push("asset"); },
    async readResult(resultId: string, offset: number, limit: number) {
      assert.deepEqual([resultId, offset, limit], [id, 0, 2]);
      calls.push("read");
      return { ...meta, offset, rows, nextOffset: null };
    } };
  const run = (as = owner) => visualContinuation(child, parent, as, workspace, db);
  return { parent, child, calls, lineage, rows, meta, workspace, run };
}

it("rechecks lineage, cells and authorization with one local read and keeps free prose out of bound summaries", async () => {
  const { parent, calls, run } = fixture();
  const before = structuredClone(parent);
  const reuse = await run();
  assert.equal(reuse?.summary, parent.answer);
  assert.equal(reuse?.plan.delivery, "chart");
  assert.equal(reuse?.plan.answered_at_lock, 0);
  assert.notEqual(reuse?.review.refs, parent.analysis_review?.refs);
  assert.deepEqual(parent, before);
  assert.deepEqual(calls, ["asset", "authorize", "read", "recheck", "asset"]);
  parent.evidence_status = "reviewed";
  parent.answer = "两日值 " + parent.analysis_review!.refs.join("、");
  const prose = await run();
  assert.equal(prose?.summary, undefined);
  assert.equal(prose?.fallback, parent.answer);
});

it("does not grant another owner's data or carry a revoked, stale or partial review into a new task", async () => {
  const { run, calls, workspace, lineage, rows, meta } = fixture();
  await assert.rejects(run("account/b"), /not owner/);
  assert.ok(!calls.includes("read"));
  rows[1]![1] = "456";
  await assert.rejects(run(), { code: "RESULT_FAILED" });
  rows[1]![1] = "123.456";
  lineage.push({ ...meta, id: "res_ancestor", truncated: "rows" });
  assert.equal(await run(), undefined);
  lineage.pop();
  meta.privacy = { masked_columns: ["value"], boundary: "output-name-defense-in-depth" };
  assert.equal(await run(), undefined);
  delete meta.privacy;
  const authorize = workspace.authorizedLineages;
  workspace.authorizedLineages = async (...args) => ({ ...await authorize(...args), recheck() { throw new Error("revoked"); } });
  await assert.rejects(run(), /revoked/);
});

it("skips inheritance on changes to the request, context or reviewed answer before reading any data", async () => {
  const mutations: Array<(child: TaskRecord, parent: TaskRecord) => void> = [
    c => { c.goal = "我要近一月的"; },
    c => { c.context!.target_scope = "other"; },
    c => { c.context!.reply_to = "task_other"; },
    c => { c.context!.recovery = "verify"; },
    c => { c.context!.view_revision = 1; },
    c => { c.context!.tables = [{ schema: "analytics", name: "sales" }]; },
    c => { c.attachments = [{ kind: "image", name: "chart.png", size: 1024 }]; },
    (_, p) => { p.session_id = "sess_other"; },
    (_, p) => { p.status = "incomplete"; },
    (_, p) => { p.analysis_plan!.scope_status = "needs_clarification"; },
    (_, p) => { p.evidence_status = "unverified"; },
    (_, p) => { p.analysis_review!.status = "limited"; },
    (_, p) => { p.context!.restricted_result_id = p.results[0]; },
    (_, p) => { p.answer = "missing refs"; },
  ];
  for (const mutate of mutations) {
    const { run, calls, child, parent } = fixture();
    mutate(child, parent);
    assert.equal(await run(), undefined, mutate.toString());
    assert.deepEqual(calls, []);
  }
});

it("reopens the selected session, redraws with zero source queries and replans a changed window", async () => {
  const h = await harness((turn, ids, phase) => {
    if (phase === 1) return { content: fence(salesUI.replace("bars", "linechart")) };
    if (turn === 0) return { name: "analysis_plan", args: { ...plan.args, delivery: "chart", window: phase ? "近一月" : "近一周" } };
    if (turn === 1) return phase
      ? { name: "query_execute", args: { sql: "SELECT region, amount FROM sales ORDER BY amount" } }
      : queries[0]!;
    return { content: "首行金额 " + ids.at(-1) + "#row=0&col=1" + fence(salesUI) };
  }, { intelligentUI: true, leanTools: true, compactTools: true, coreTools: true });
  try {
    const context = { target_scope: "public" };
    const first = (await h.run("近一周金额", { context })).task;
    assert.equal(first.status, "succeeded", JSON.stringify(first.error));
    assert.equal(first.evidence_status, "sourced");
    const before = await h.service.readPresentation(first.id, h.owner);
    await h.restart();
    h.reset(1);
    const reply = { ...context, reply_to: first.id };
    const count = h.declarations.length;
    const { task, events } = await h.run("继续可视化", { context: reply });
    assert.equal(task.status, "succeeded", JSON.stringify(task.error));
    assert.equal(task.queries_used, 0);
    assert.equal(h.declarations.length, count + 1);
    assert.ok(!events.some(event => event.type === "tool_started"));
    assert.deepEqual(task.result_sources, first.results);
    assert.deepEqual(task.result_sources, first.result_sources);
    assert.equal(task.answer, first.answer);
    assert.equal(task.evidence_status, "sourced");
    assert.notEqual(task.surface_id, first.surface_id);
    assert.match(JSON.stringify((await h.service.readPresentation(task.id, h.owner)).messages), /linechart/);
    assert.deepEqual((await h.service.readPresentation(first.id, h.owner)).messages, before.messages);
    await assert.rejects(h.service.readPresentation(task.id, "another-owner"), { code: "TASK_NOT_FOUND" });

    const implicit = (await h.run("改用折线图", { context })).task;
    assert.equal(implicit.status, "succeeded", JSON.stringify(implicit.error));
    assert.equal(implicit.context?.reply_to, task.id);
    assert.equal(implicit.queries_used, 0);
    assert.deepEqual(implicit.result_sources, first.result_sources);

    h.reset(2);
    const start = h.declarations.length;
    const changed = (await h.run("我要近一月的", { context: { ...reply, visualization: {} } })).task;
    assert.equal(changed.status, "succeeded", JSON.stringify(changed.error));
    assert.ok(!h.declarations[start]!.names.includes("analysis_review"), "no ready plan was inherited");
    assert.ok(changed.queries_used > 0);
    assert.equal(changed.analysis_plan?.window, "近一月");
    assert.notDeepEqual(changed.result_sources, first.result_sources);
    assert.ok(changed.results.every(id => !first.results.includes(id)));

    // Simulate a stale source version. The selected reply must never reach the model.
    const saved = (await h.service.results.get(first.results[0]!))!;
    await h.service.results.saveMeta({ ...saved, sourceAsset: { ref: "shared:unavailable", version: 1 } });
    const prior = h.declarations.length;
    const stale = (await h.run("换成柱状图", { context: reply })).task;
    assert.equal(stale.error?.code, "RESULT_NOT_FOUND");
    assert.equal(stale.analysis_review, undefined);
    assert.equal(stale.surface_id, undefined);
    assert.equal(h.declarations.length, prior);
    h.reset(2);
    const next = await h.run("继续可视化", { context });
    assert.equal(next.task.context?.reply_to, undefined, "do not skip over the failed turn");
  } finally { await h.close(); }
});
