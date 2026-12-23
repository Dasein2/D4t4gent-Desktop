import assert from "node:assert/strict";
import { it } from "node:test";
import { requiresProgram } from "../src/agent/completion.js";
import { harness, plan, queries } from "./support-phase6.js";

it("checks only explicit deliverables, independently of whether the model may compose", () => {
  for(const goal of ["怎么创建画布？","解释一下饼图","按天给我点击人数","不用图表","看看每日收入变化"]) assert.equal(requiresProgram({goal}),false,goal);
  for(const goal of ["可交互画布","给我饼图","请生成交互式表格","做个联动看板","给我折线图"]) assert.equal(requiresProgram({goal}),true,goal);
  assert.equal(requiresProgram({goal:"核对依据",original_goal:"生成视图",context:{recovery:"verify", reply_to:"task_x"}}),false);
});

it("exposes publication for an interactive table plan and preserves direct prose through canvas save", async () => {
  const replies: string[] = [];
  const h = await harness((turn, ids, phase) => {
    if (turn === 0) return { ...plan, args: { ...plan.args, delivery: "table" } };
    if (turn === 1) return queries[0]!;
    const result_id = ids.at(-1)!;
    const ref = result_id + "#row=0&col=1";
    const program = '\n```d4-ui\ndata ["day","region","amount"]\n<table headers={fields} rows={rows}/>\n```';
    return { content: "仅含样本地区，华东销售额为 123.4500 元（" + ref + "）。"+(phase?"":program) };
  }, { intelligentUI:true,canvases: true, leanTools: true, compactTools: true, coreTools: true,
    onRequest: payload => replies.push(JSON.stringify(payload.messages.filter((m: any) => m.role === "tool"))) });
  try {
    const { task } = await h.run("看最近一周的情况，给我创建交互视图");
    assert.equal(task.status, "succeeded", JSON.stringify(task.error));
    assert.match(h.declarations[0]!.system, /d4-iui/);
    assert.ok(h.declarations.every(d=>!d.names.includes("presentation_publish")));
    assert.doesNotMatch(replies.join(""), /Before replying, call presentation_publish/);
    const board = await h.service.canvases.add(h.session.id, h.owner, { task_id: task.id, title: "样本明细" });
    const { snapshot } = await h.service.canvases.read(h.session.id, h.owner, board.id);
    assert.match(task.answer!, /仅含样本地区/);
    assert.deepEqual(snapshot.review.limitations, []);
    assert.equal(task.artifacts?.length ?? 0,0);
    h.reset(1);
    const legacy = await h.run("你能创建画布吗，我还想看更具体的");
    assert.equal(legacy.task.artifacts?.length ?? 0,0);
    assert.equal(legacy.task.error?.code, "VIEW_INCOMPLETE");
    assert.equal(legacy.task.surface_id, undefined);
    assert.ok(!legacy.events.some(e => e.type === "ui_ready" || e.type === "ui_message"));
    h.reset(2);
    const plain = await h.run("给我创建一张普通表格");
    assert.equal(plain.task.status, "succeeded", JSON.stringify(plain.task.error));
    assert.doesNotMatch(h.declarations.at(-1)!.system, /publish ONE interactive view/);
  } finally { await h.close(); }
});

it("reports canvas availability independently of source datasets in session_info", async () => {
  let last = "";
  const h = await harness(turn => turn === 0 ? { name: "session_info", args: {} } : { content: "仅发布的交互视图可保存。" },
    { intelligentUI:true,canvases: true, onRequest: payload => { last = JSON.stringify(payload.messages.at(-1)); } });
  try {
    await h.run("为什么不能保存到画布？");
    assert.match(last, /datasets=0/);
    assert.match(last, /intelligent_ui=enabled canvas_save=enabled/);
  } finally { await h.close(); }
});
