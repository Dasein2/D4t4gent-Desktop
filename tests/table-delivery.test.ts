import assert from "node:assert/strict";
import { it } from "node:test";
import { isVisualChange, requiresProgram } from "../src/agent/completion.js";
import { hasMarkdownTable, tableRequest } from "../src/agent/table-request.js";
import { resultHeaders } from "../src/agent/interactive-answer.js";
import { compileWeb } from "../src/presentation/live/web.js";
import { tableProgram, tableSections } from "../src/presentation/live/table-recovery.js";
import { taskStatusLabel } from "../web/task-progress.js";
import { answerFigures } from "../web/answer-surface.js";
import { harness, queries } from "./support-phase6.js";

const html = (source: string) => "\n```d4-html\n" + source + "\n```\n";
const figure = (index: number) => '<figure data-chart="table" data-dataset="' + index + '"></figure>';
const part = (source: string) => ({ source, at: 3, closed: true });
const flags = { intelligentUI: true, compactTools: true, leanTools: true, coreTools: true };
const markdown = "| 地区 | 金额 |\n| --- | ---: |\n| 华东 | 123.4500 |";

it("requires actual tables, distinguishes a pure follow-up and accepts visible Markdown rows", () => {
  for (const goal of ["给我表", "给我表格", "请给我一张表", "生成普通表格", "换成交互式表格"]) {
    assert.equal(requiresProgram({goal}), true, goal);
    assert.equal(isVisualChange(goal), true, goal);
  }
  for (const goal of ["近一周按天给我表", "按月汇总成表格", "请用表格展示各区收入", "show sales as a table"]) {
    assert.ok(tableRequest({goal}), goal);
    assert.equal(isVisualChange(goal), false, goal);
  }
  for (const goal of ["给我表结构", "给我表名列表", "给我一张图表", "不要表格", "怎么创建表格？", "列出所有表的字段",
    "解释一下交互式表格", "给我查询 orders 表的 SQL", "查询每日销量", "CREATE TABLE items (id int)"])
    assert.equal(tableRequest({goal}), undefined, goal);
  assert.ok(hasMarkdownTable(markdown));
  for (const text of ["### 表格", markdown.split("\n").slice(0,2).join("\n"), "```sql\n"+markdown+"\n```", "| a |\n|---|\n| |"])
    assert.equal(hasMarkdownTable(text), false);
});

it("offers six unambiguous projections, keeping IDs for overlapping fields and rejecting a seventh", () => {
  const ids = Array.from({length:7}, (_,i) => "res_abcdefgh" + i);
  const columns = new Map(ids.slice(0,6).map((id, i) => [id, ["d", i < 2 ? "n" : "n" + i]]));
  const hints = resultHeaders(columns, true);
  assert.equal(hints.split("\n").length,6);
  assert.equal(hints.match(/res_/g)?.length, 2);
  const program = compileWeb([part(hints + "\n" + figure(5))], undefined, false, columns);
  assert.equal(program.additional?.[4]?.id,ids[5]);
  columns.set(ids[6]!, ["n6"]);
  assert.throws(() => compileWeb([part(hints + '\ndata ["n6"]\n' + figure(6))], undefined, false, columns));
});

it("keeps invalid and ambiguous source slots empty, never executes custom markup or invents a replacement", () => {
  const columns = new Map([["res_abcdefgh", ["a","n"]], ["res_ijklmnop", ["b","n"]]]);
  const raw = 'data ["n"]\ndata res_unknown1 ["a"]\ndata ["b"]\n' + figure(0)+figure(1)+figure(2)
    + '<script>throw Error("never")</script>';
  const live = tableProgram(tableSections([part(raw)], columns, undefined, true, 0)!);
  assert.equal(live?.binding?.id, "res_ijklmnop");
  assert.equal(live?.web?.[0]?.figures[0]?.dataset, 0);
  assert.equal(live?.web?.[0]?.missingTables, 2);
  assert.doesNotMatch(JSON.stringify(live), /never|unknown1|abcdefgh/);
  assert.equal(tableSections(undefined, columns, undefined, true, 0), undefined);
  assert.equal(tableSections([part("data res_broken\n" + figure(0))],columns,undefined,true,0),undefined);
  assert.equal(tableProgram(tableSections([part('data res_unknown1 ["a"]\n'+figure(0))],columns,undefined,true,0)!),undefined);
});

it("keeps block-local tables aligned even if a declaration in the middle is malformed", () => {
  const columns = new Map([["res_abcdefgh", ["a"]], ["res_ijklmnop", ["b"]]]);
  const local = (header: string) => part(header + '\n<figure data-chart="table"></figure>');
  const a = local('data ["a"]'), b = local('data ["b"]');
  const full = compileWeb([a,b], undefined, false, columns);
  assert.deepEqual(full.web!.map(w=>w.figures[0]!.dataset),[0,1]);
  const live = tableProgram(tableSections([a,local('data res_bad [oops]'),b],columns,undefined,true,0)!)!;
  assert.equal(live.web![1]!.missingTables,1);
  assert.equal(live.web![2]!.figures[0]!.dataset,1);
  const both = 'data ["a"]\ndata ["b"]\n';
  for (const attr of ['', ' data-dataset=""', ' data-dataset="  "']) {
    const ambiguous = part(both + '<div><figure data-chart="table"' + attr + '></figure></div>');
    assert.throws(() => compileWeb([ambiguous], undefined, false, columns));
    assert.equal(tableProgram(tableSections([ambiguous], columns, undefined, true, 0)!), undefined);
  }
  const single = new Map([["res_abcdefgh", ["a"]]]);
  assert.equal(tableProgram(tableSections([part('data ["a"]\n'+figure(0))],single,undefined,true,0)!)!.binding!.id,"res_abcdefgh");
  // Only missingSource has the metadata needed to infer a projection from prose.
  assert.equal(tableProgram(tableSections([part(figure(0))],single,undefined,true,0)!),undefined);
  assert.equal(tableProgram(tableSections([part(figure(1))],single,undefined,true,0)!),undefined);
});

it("recovers only literal IUI table slots, preserving gaps and discarding authored markup", () => {
  const columns = new Map([["res_abcdefgh", ["a"]], ["res_ijklmnop", ["b"]]]);
  const recover = (body: string) => {
    const source = 'data ["a"]\ndata res_unknown1 ["n"]\ndata ["b"]\n' + body;
    const sections = tableSections([{...part(source), iui: true}], columns, undefined, true, 0);
    return sections && tableProgram(sections);
  };
  const doc = recover('<card><title>Ignore this</title><DataTable dataset={0}/><DataTable dataset="1"/><DataTable dataset="2"/></card>');
  assert.match(doc!.web![0]!.iui!, /^<ResultView slot="0"\/>\n<text>.*未通过校验.*<\/text>\n<ResultView slot="1"\/>$/);
  assert.deepEqual(doc?.web?.[0]?.figures.map(f => f.dataset), [0, 1]);
  for (const body of ['<DataTable dataset={selected}/>', '<DataTable source="bad"/>', '<DataTable dataset={oops(}/>',
    '<DataTable dataset="0" dataset="1"/>', '<svg><DataTable dataset="0"/></svg>', '<Chart type="bar"/>',
    '<button><DataTable dataset="0"/></button>', '<DataTable title={name}/>', '<script>bad()</script>'])
    assert.equal(recover(body + '<DataTable dataset="2"/>'), undefined, body);
});

it("only promotes an incomplete surface for a server-confirmed partial table response", () => {
  const calls:string[]=[];
  for (const code of ["VIEW_INCOMPLETE","TABLE_PARTIAL","TASK_CANCELLED"]) {
    const task={ status:"incomplete", error:{code}, surface_id:"ui_test" };
    answerFigures({querySelector:()=>({})},task,{load(){assert.fail();},showPresentation(){calls.push(code);}});
  }
  assert.deepEqual(calls, ["TABLE_PARTIAL"]);
});

it("publishes five saved results, then keeps four under their original headings when one ID or field fails", async () => {
  const h = await harness((turn, ids, phase) => {
    if (!phase && turn < 5) return { name:"query_execute", args:{ sql:"SELECT "+(turn+1)+" AS n, 123.4500::numeric AS amount" } };
    const headers = ids.slice(0,5).map((id,i) => "data " + (i===1 && phase===1 ? "res_unknown1" : id) +
      (i===1 && phase===2 ? ' ["not_a_column"]' : ' ["n","amount"]')).join("\n");
    return {content: Array.from({length:5}, (_,i) => "### 第"+(i+1)+"项"+html((i===0 ? headers+"\n" : "")+figure(i))).join("\n")};
  },flags);
  try {
    const first = await h.run("查询五项并给我表格");
    assert.equal(first.task.status,"succeeded",JSON.stringify(first.task.error));
    const full = await h.service.readPresentation(first.task.id,h.owner);
    assert.equal((full.messages[0] as any).createSurface.dataModel.tables.length,5);
    for (const phase of [1,2]) {
      h.reset(phase);
      const {task,events} = await h.run("给我表",{context:{reply_to:first.task.id}});
      assert.equal(task.status,"incomplete");
      assert.equal(task.error?.code,"TABLE_PARTIAL", JSON.stringify(task.error));
      assert.equal(taskStatusLabel(task.status,task.error,true),"部分表格未生成");
      assert.equal(task.queries_used,0);
      assert.equal(task.turns,1);
      assert.ok(task.surface_id);
      assert.equal(events.filter(e=>e.type==="ui_ready" && e.data.partial_tables).length,1);
      const get=()=>h.service.readPresentation(task.id,h.owner);
      const {messages} = await get();
      const {live,tables} = (messages[0] as any).createSurface.dataModel;
      assert.deepEqual(tables.map((t:any)=>t.rows[0].map(String)),["1","3","4","5"].map(n=>[n,"123.4500"]));
      assert.equal(live.web[1].missingTables,1);
      assert.deepEqual(live.web.map((b:any)=>b.figures[0]?.dataset),[0,undefined,1,2,3]);
      assert.deepEqual(live.web.map((b:any)=>task.answer!.slice(0,b.at).slice(-3)),["第1项","第2项","第3项","第4项","第5项"]);
      assert.doesNotMatch(JSON.stringify(messages),/unknown1|not_a_column/);
      await assert.rejects(h.service.readPresentation(task.id,"different-owner"));
      if (phase === 2) {
        await h.restart();
        assert.deepEqual((await get()).messages,messages);
        const saved = (await h.service.results.get(h.ids[0]!))!;
        await h.service.results.saveMeta({ ...saved, privacy:{masked_columns:["amount"],boundary:"output-name-defense-in-depth"} });
        await assert.rejects(get(), /masked fields/);
      }
    }
  } finally { await h.close(); }
});

it("uses the immediately preceding result without SQL, accepts Markdown and fails closed on unknown or absent sources", async () => {
  const h = await harness((turn, _ids, phase) => {
    if (!phase && !turn) return queries[0]!;
    if (phase===2) return {content:markdown};
    if (phase===3) return {content:"明细"+html('data res_unknown1 ["region","amount"]\n'+figure(0))};
    if (phase===6) return {content:"应当使用 res_unknown1，见其明细。"};
    return {content:phase?"### 销售明细":"已查询销售。"};
  },flags);
  try {
    const parent = await h.run("查询销售");
    h.reset(1);
    const saved = await h.run("给我表");
    assert.equal(saved.task.context?.reply_to,parent.task.id);
    assert.equal(saved.task.status,"succeeded",JSON.stringify(saved.task.error));
    assert.equal(saved.task.queries_used,0);
    assert.equal(saved.task.turns,1);
    assert.ok(saved.events.some(e=>e.data.code==="TABLE_FALLBACK"));
    const snapshot=await h.service.readPresentation(saved.task.id,h.owner);
    assert.equal((snapshot.messages[0] as any).createSurface.dataModel.tables[0].rows[0][1],"123.4500");
    h.reset(5);
    const interactive = await h.run("给我交互式表格");
    assert.equal(interactive.task.context?.reply_to, saved.task.id);
    assert.equal(interactive.task.queries_used, 0);
    assert.ok(interactive.task.surface_id);
    h.reset(2);
    const plain = await h.run("做成表格");
    assert.equal(plain.task.status,"succeeded");
    assert.equal(plain.task.surface_id,undefined);
    h.reset(6);
    const unknown = await h.run("给我表");
    assert.equal(unknown.task.status,"incomplete");
    assert.equal(unknown.task.surface_id,undefined);
    assert.ok(!unknown.events.some(e => e.data.code === "TABLE_FALLBACK"));
    h.reset(3);
    const bad = await h.run("给我表", {context:{reply_to:parent.task.id}});
    assert.equal(bad.task.error?.view_issue,"unreviewed");
    assert.equal(bad.task.surface_id,undefined);
    h.reset(4);
    const absent = await h.run("给我表");
    assert.equal(absent.task.context?.reply_to,undefined);
    assert.equal(absent.task.error?.code,"VIEW_INCOMPLETE");
    assert.equal(absent.task.surface_id,undefined);
  } finally { await h.close(); }
});
