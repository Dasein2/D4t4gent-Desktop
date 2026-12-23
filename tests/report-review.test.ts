import assert from "node:assert/strict";
import { it } from "node:test";
import { answerValueRefs, checkAnalysisAnswer, includeCitedBatches, precedingBatches, reviewTarget } from "../src/agent/analysis-workflow.js";
import { usesParentEvidence } from "../src/agent/review-recovery.js";
import { authorizeRestrictedTool } from "../src/agent/task-context.js";
import type { TaskRecord } from "../src/agent/runtime.js";
import { partialAnswerLabel } from "../web/answer-evidence.js";
import { taskStatusLabel } from "../web/task-progress.js";
import { harness, plan, queries } from "./support-phase6.js";

const features = { intelligentUI: true, coreTools: true, leanTools: true, compactTools: true };
const cells = (id: string, count: number) => Array.from({ length: count }, (_, row) => id + "#row=" + row + "&col=0");
const report = (refs: string[]) => refs.map((ref, i) => "记录数 **" + (i + 1) + "**（" + ref + "）").join("\n");
const query = { name: "query_execute", args: { sql: "SELECT i AS n FROM generate_series(1,160) AS i ORDER BY i" } };
const limited = { status: "limited" as const, limitations: ["仅覆盖已保存的时间窗口"] };
it("distinguishes missing reviews, incomplete citations and a chart-only failure in the console", () => {
  const code = "ANALYSIS_REVIEW_REQUIRED";
  assert.match(partialAnswerLabel({ code, review: { kind: "no_review" } }), /缺少最终复核记录/);
  assert.match(partialAnswerLabel({ code, review: { kind: "refs_mismatch", extra_count: 32 } }), /32 处引用/);
  assert.match(partialAnswerLabel({ code, review: { missing: ["a"] } }), /缺少 1 处引用/);
  const view = { code: "VIEW_INCOMPLETE" };
  assert.equal(partialAnswerLabel(view), "", "a chart-only failure has one explanation below the answer");
  assert.equal(taskStatusLabel("incomplete", view, true), "仅完成正文");
  assert.equal(taskStatusLabel("incomplete", view, false), "图表未生成");
  assert.equal(taskStatusLabel("incomplete", { code, review: { conflict: "cell" } }, false), "数值与来源不符");
});

it("applies both selected-result and verify-only boundaries to chart-only review cells", () => {
  const parent = { results: ["res_abcdefgh"], artifacts: [], context: { restricted_result_id: "res_abcdefgh" } } as unknown as TaskRecord;
  const input = { ...limited, refs: cells("res_abcdefgh", 1), view_refs: cells("res_ijklmnop", 1) };
  assert.throws(() => authorizeRestrictedTool(parent, "analysis_review", input), /仅可使用选中/);
  assert.equal(usesParentEvidence(parent, input), false);
  parent.analysis_review = input;
  assert.equal(usesParentEvidence(parent, input), true);
});

it("binds a separate chart result with no review, rejects unknown IDs and keeps the answer", async () => {
  const h = await harness((turn,ids,phase) => {
    if (!turn) return plan;
    if (turn <= 2) return queries[turn-1]!;
    const id = phase ? "res_0123456789abcdef" : ids.at(-1);
    return {content: "华东 123.4500 " + ids.at(-2) + "#row=0&col=1\n\x60\x60\x60d4-html\ndata " + id +
      ' ["store","amount"]\n<figure data-chart="bar" data-x="store" data-y="amount"></figure>\n\x60\x60\x60'};
  },features);
  try {
    const { task } = await h.run("把销售数据画成柱状图");
    assert.equal(task.status, "succeeded", JSON.stringify(task.error));
    assert.ok(task.surface_id);
    assert.deepEqual(answerValueRefs(task.answer!), [h.ids[0] + "#row=0&col=1"]);
    assert.deepEqual(task.result_sources, h.ids);
    const view = await h.service.readPresentation(task.id,h.owner);
    assert.equal((view.messages[0] as any).createSurface.dataModel.tables[0].id,h.ids[1]);
    h.reset(1);
    const blocked = await h.run("再次画出门店柱状图");
    assert.equal(blocked.task.error?.code,"VIEW_INCOMPLETE");
    assert.match(blocked.task.answer!,/123\.4500/);
    assert.equal(blocked.task.surface_id,undefined);
    assert.ok(!blocked.events.some(e => /CITATION_REPAIR|VIEW_SOURCE_REVIEW/.test(String(e.data.code))));
  } finally { await h.close(); }
});

it("retains complete disjoint batches only, never importing an old chart, changed scope or partial batch", () => {
  const refs = cells("res_abcdefgh", 48);
  const first = { ...limited, refs: refs.slice(0, 16), view_refs: [refs[47]!] };
  const second = { ...limited, refs: refs.slice(16, 32) };
  const batches = precedingBatches(second, first);
  assert.equal(includeCitedBatches(second, batches, report(refs.slice(1, 32))), second);
  const combined = includeCitedBatches(second, batches, report(refs.slice(0, 33)));
  assert.deepEqual(combined.refs, refs.slice(0, 32));
  assert.equal(combined.view_refs, undefined);
  const result = checkAnalysisAnswer({ ...plan.args, answered_at_lock: 0 } as TaskRecord["analysis_plan"], combined, report(refs.slice(0, 33)));
  assert.deepEqual(result.extra, [refs[32]]);
  assert.deepEqual(precedingBatches({ ...second, limitations: ["另一口径"] }, first), []);
  assert.deepEqual(precedingBatches({ ...second, status: "supported", limitations: [] }, first), []);
  assert.deepEqual(precedingBatches({ ...second, refs: [refs[0]!] }, first), []);
  assert.equal(reviewTarget({ ...result, missing: [refs[0]!] }, combined), undefined);
  assert.equal(reviewTarget({ ...result, text: report(cells("res_abcdefgh", 129)) }, combined), undefined);
});

for (const count of [0, 1, 33, 48, 128, 129]) {
  it("returns the original prose with " + count + " citations without a review or repair turn", async () => {
    const h = await harness((turn,ids) => {
      if (!turn) return query;
      return {content: count ? report(cells(ids[0]!,count)) : "仅含样本，以下为明细。"};
    },features);
    try {
      const {task,events} = await h.run("输出报告");
      assert.equal(task.status,"succeeded",JSON.stringify(task.error));
      assert.equal(task.turns,2);
      assert.equal(task.answer,count ? report(cells(h.ids[0]!,count)) : "仅含样本，以下为明细。");
      assert.equal(task.analysis_review,undefined);
      assert.ok(h.declarations.every(d=>!d.names.includes("analysis_review") && !d.system.includes("analysis_review")));
      assert.ok(!events.some(e=>e.data.code==="CITATION_REPAIR"));
      assert.equal(events.filter(e=>e.type==="answer_ready").length,1);
      if (count===128) {
        const other=await h.service.createSession(h.config,h.owner);
        await assert.rejects(other.db.readResult(h.ids[0]!,0,1),{code:"FORBIDDEN"});
      }
    } finally { await h.close(); }
  });
}
