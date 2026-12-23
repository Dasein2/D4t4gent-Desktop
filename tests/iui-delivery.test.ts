import assert from "node:assert/strict";
import { it } from "node:test";
import { requestedFigures, requiresProgram } from "../src/agent/completion.js";
import { harness } from "./support-phase6.js";

const flags = { intelligentUI: true, coreTools: true, compactTools: true, leanTools: true };
const fence = (body: string) => "\n\x60\x60\x60d4-iui\n" + body + "\n\x60\x60\x60";
const bar = '<Chart type="bar" x="region" y="amount"/>';
const pie = bar.replace("bar", "pie");
const title = "<title>销售额对比</title>";

it("distinguishes actual requests from questions about charting", () => {
  for (const goal of ["销售额为什么下降？请按日画折线图", "为什么下降并绘制折线图", "画个图看看", "给我一张表格"])
    assert.equal(requiresProgram({ goal }), true, goal);
  for (const goal of ["怎么画图", "解释一下饼图", "为什么这个柱状图会变色", "只要文字，不要图表"])
    assert.equal(requiresProgram({ goal }), false, goal);
  assert.deepEqual(requestedFigures({ goal: "画柱状图并附上表格" }), { chart: "bar", table: true, noTable: false });
});

it("delivers real IUI components without retrying the model, requerying or expanding the projection", async () => {
  const cases = [
    { goal: "画柱状图", body: title, kinds: ["bar"] },
    { goal: "画柱状图", body: "<h2>销售额对比</h2>", html: true, kinds: ["bar"] },
    { goal: "画柱状图和饼图", body: '<figure data-chart="bar" data-x="region" data-y="amount"></figure><figure data-chart="pie" data-x="region" data-y="amount"></figure>', html:true, negative:true, kinds:["bar","table"], fallback:"incompatible" },
    { goal: "画柱状图并附上表格", body: bar, kinds: ["bar", "table"] },
    { goal: "给我一张表格", body: title, kinds: ["table"] },
    { goal: "画柱状图", body: bar.replace("amount", "wrong"), kinds: ["table"], fallback: "fields" },
    { goal: "画饼图", body: pie, kinds: ["pie"] },
    { goal: "画饼图", body: pie, negative: true, kinds: ["table"], fallback: "incompatible" },
    { goal: "画饼图和表格", body: pie, negative: true, kinds: ["table"], fallback: "incompatible" },
    { goal: "画柱状图和饼图", body: bar + pie, negative: true, kinds: ["bar", "table"], fallback: "incompatible" },
    { goal: "为什么下降？请按日画折线图", day: true, body: "<DataTable/>", kinds: ["table", "line"] },
    { goal: "画柱状图", prose: true, kinds: ["bar"] },
    { goal: "画柱状图", noHeader: true, body: title, kinds: ["bar"] },
    { goal: "画漏斗图", body: title, kinds: ["table"], fallback: "missing" },
    { goal: "画饼图和柱状图，不要表格", body: pie + bar, negative: true, kinds: ["bar"], fallback: "incompatible" },
  ];
  const h = await harness((turn, ids, phase) => {
    const example = cases[phase]!;
    const x = example.day ? "day" : "region";
    const columns = [example.day ? "day::text AS day" : x, example.negative ? "-amount AS amount" : "amount"];
    if (!example.prose && !example.noHeader) columns.push("target");
    if (!turn) return { name: "query_execute", args: { sql: "SELECT " + columns.join(", ") + " FROM sales" } };
    const header = example.noHeader ? "" : "data " + ids.at(-1) + " " + JSON.stringify([x, "amount"]) + "\n";
    return { content: "销售额对比如下。" + (example.prose ? "" : fence(header + example.body).replace("d4-iui", example.html ? "d4-html" : "d4-iui")) };
  }, flags);
  try {
    for (const [phase, example] of cases.entries()) {
      h.reset(phase);
      const { task, events } = await h.run(example.goal);
      const detail = JSON.stringify({ phase, error: task.error });
      assert.equal(task.status, "succeeded", detail);
      assert.equal(events.filter(e => e.type === "tool_started").length, 1, detail);
      assert.equal(task.turns, 2, detail);
      assert.equal(events.some(e => e.data.code === "VIEW_REPAIR"), false, detail);
      const notice = events.find(e => e.data.code === "VIEW_DATA_FALLBACK");
      assert.equal(notice?.data.reason, example.fallback, detail);
      const read = async () => ((await h.service.readPresentation(task.id,h.owner)).messages[0] as any).createSurface.dataModel;
      const model = await read();
      assert.deepEqual(model.tables[0].fields, [example.day ? "day" : "region", "amount"]);
      assert.equal(model.tables[0].rows[0][1], example.negative ? "-123.4500" : "123.4500");
      const block = model.live.web[0];
      assert.deepEqual(block.figures.map((f: {kind:string}) => f.kind), example.kinds, detail);
      assert.deepEqual(block.iui.match(/<ResultView slot="\d+"\/>/g), example.kinds.map((_, i) => '<ResultView slot="' + i + '"/>'));
      if (phase === cases.length - 1) {
        await h.restart();
        assert.deepEqual((await read()).live.web[0], block);
      }
    }
  } finally { await h.close(); }
});

it("never binds a fabricated ID, expands an invalid projection or silently picks one source from several", async () => {
  const h = await harness((turn, ids, phase) => {
    if (phase === 3) return { content: "说明。" + fence(title) };
    if (phase === 4) {
      if (!turn) return { name: "query_execute", args: { sql: "SELECT region, -amount AS amount FROM sales" } };
      return { content: "说明。" + fence('data ' + ids.at(-1) + ' ["region","amount"]\n' + pie) };
    }
    if (phase === 2) {
      if (!turn) return { name: "query_execute", args: { sql: "SELECT region, amount, target FROM sales" } };
      const fields = turn === 1 ? ["region", "typo"] : ["region", "amount", "target"];
      return { content: "说明。" + fence("data " + ids.at(-1) + " " + JSON.stringify(fields) + "\n" + bar) };
    }
    if (!turn || (phase && turn === 1)) return { name: "query_execute", args: { sql: "SELECT region, amount FROM sales" } };
    return { content: "说明。" + (phase ? "" : fence('data res_wrong123 ["region","amount"]\n' + bar)) };
  }, flags);
  try {
    const goals = ["画柱状图", "画柱状图", "画柱状图", "生成表格", "画饼图，不要表格"];
    for (const [phase, goal] of goals.entries()) {
      h.reset(phase);
      const { task, events } = await h.run(goal);
      assert.equal(task.status, "incomplete");
      assert.equal(task.surface_id, undefined);
      assert.equal(events.some(e => e.type === "ui_ready"), false);
      assert.equal(events.filter(e => e.type === "tool_started").length, [1, 2, 1, 0, 1][phase]);
      if (phase < 3) assert.equal(events.some(e => e.data.code === "VIEW_REPAIR"), false);
    }
  } finally { await h.close(); }
});
