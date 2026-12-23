import assert from "node:assert/strict";
import { it } from "node:test";
import { compileLive } from "../src/presentation/live/compiler.js";
import { evalUI } from "./support-live.js";
import { fence, harness, plan } from "./support-phase6.js";

it("treats numeric comparisons as text only where Babel rejected a JSX text token", async () => {
  const source = [
    'const n = 4',
    'const message = "x < 10"',
    '<box>',
    '  <note>start >= 2025-01-01 and end < 2025-01-08</note>',
    '  <note>n < 5 或 n <= 6</note>',
    '  <text>{n < 5 ? message : "no"}</text>',
    '  <note>already &lt; 3</note>',
    '</box>',
  ].join("\n");
  const live = compileLive(source);
  assert.deepEqual(compileLive(source, undefined, true), live);
  assert.deepEqual(compileLive(source.replace("end < ", "end &lt; ").replace("n < 5 或 n <= ", "n &lt; 5 或 n &lt;= ")), live);
  const frame = await evalUI(live, []);
  assert.deepEqual(frame.tree.children[0].children.map((item: any) => item.children[0]), [
    "start >= 2025-01-01 and end < 2025-01-08", "n < 5 或 n <= 6", "x < 10", "already < 3",
  ]);
});

it("never converts unknown tags, malformed JS or active attributes into allowed markup", () => {
  for (const malformed of [
    "<note>x < 5<script>alert(0)</script></note>",
    "<note>x < 5</wrong>",
    "<text>{a < 3 ? }</text>",
    '<note onMouseOver={()=>1}>x < 5</note>',
    "<note>1 < 2 < 3 < 4 < 5 < 6</note>",
  ]) assert.throws(() => compileLive(malformed));
});

const daily = [
  'data ["day","events","users","ratio"]',
  'const [selected,setSelected] = useState(4)',
  '<box>',
  '  <title>每日变化</title>',
  '  <linechart labels={rows.map(r=>r[0])} values={rows.map(r=>Number(r[3]))} value={selected} onChange={setSelected}/>',
  '  <row><cell field="ratio" row={selected}/><cell field="events" row={selected}/><cell field="users" row={selected}/></row>',
  '  <note>统计范围 day >= 2025-01-01 且 day < 2025-01-08，排除未完结日。</note>',
  '</box>',
].join("\n");

it("keeps a seven-day series separate from a headline and a coverage check, including a saved-only continuation", async () => {
  const statements = [
    "SELECT 4 AS average",
    "SELECT ('2025-01-0'||i) AS day, i*2 AS events, i AS users, 0 AS other, i AS ratio FROM generate_series(1,7) AS i ORDER BY i",
    "SELECT ('2025-01-0'||i) AS day, i AS samples, 1 AS covered FROM generate_series(1,7) AS i ORDER BY i",
  ];
  const h = await harness((turn, ids, phase) => {
    if (phase === 0 && turn === 0) return { name: plan.name, args: { ...plan.args, delivery: "chart" } };
    if (phase === 0 && turn <= 3) return { name: "query_execute", args: { sql: statements[turn - 1] } };
    const refs = [ids[0]+"#row=0&col=0", ids[1]+"#row=4&col=4", ids[2]+"#row=0&col=2"];
    if (turn === (phase ? 0 : 4)) return { name: "analysis_review", args: { status: "supported", refs } };
    const answer = "均值 4 "+refs[0]+"，第五天 5 "+refs[1]+"，覆盖 1 "+refs[2];
    return { content: answer + fence(phase ? daily : daily.replace("useState(4)", "useState(4 + )")) };
  }, { intelligentUI: true, coreTools: true, leanTools: true, compactTools: true });
  try {
    const parent = (await h.run("近一周的每日比率与平均值")).task;
    assert.equal(parent.error?.code, "VIEW_INCOMPLETE", JSON.stringify(parent.error));
    assert.equal(parent.error?.view_issue, "syntax");
    assert.doesNotMatch(JSON.stringify(parent.error), /useState|Unexpected token|res_|可继续生成图表/);
    assert.equal(h.ids.length, 3);
    h.reset(1);
    const calls = h.declarations.length;
    const { task, events } = await h.run("仅使用已保存的结果继续", { context: { reply_to: parent.id, recovery: "continue" } });
    assert.equal(task.status, "succeeded", JSON.stringify(task.error));
    assert.equal(task.queries_used, 0);
    assert.equal(h.declarations.length - calls, 2);
    assert.ok(h.declarations.slice(calls).every(d => !d.names.includes("query_execute")));
    assert.match(h.declarations.at(-1)!.system, /plan requires visualization/);
    assert.equal(events.filter(e => e.type === "ui_ready").length, 1);
    assert.ok(!events.some(e => e.data.code === "INTERACTIVE_FALLBACK"));
    const snapshot = await h.service.readPresentation(task.id, h.owner);
    const { live, tables } = (snapshot.messages[0] as any).createSurface.dataModel;
    assert.equal(tables.length, 1);
    assert.equal(tables[0].id, h.ids[1]);
    assert.deepEqual(tables[0].columns, [0, 1, 2, 4]);
    assert.equal(tables[0].rows.length, 7);
    const initial = (await evalUI(live, tables)).tree.children[0].children;
    assert.equal(initial[1].tag, "linechart");
    assert.equal(initial[1].props.value, 4);
    assert.match(initial[3].children[0], /day < 2025-01-08/);
    const moved = await evalUI(live, tables, { id: initial[1].props.onChange, value: 6 });
    assert.deepEqual(moved.tree.children[0].children[2].children.map((c: any) => c.props.row), [6, 6, 6]);
    await h.restart();
    assert.deepEqual((await h.service.readPresentation(task.id, h.owner)).messages, snapshot.messages);
  } finally { await h.close(); }
});
