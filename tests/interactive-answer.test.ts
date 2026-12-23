import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { compileLive, livePrefixLength, splitLiveAnswer, SOURCE_LIMIT } from "../src/presentation/live/compiler.js";
import { liveState } from "../src/presentation/live/protocol.js";
import { detailBinding } from "../src/presentation/live/grain.js";
import { allowsInteractiveAnswer, liveGuidance } from "../src/agent/interactive-answer.js";
import { liveExample } from "./live-example.js";
import type { TaskRecord } from "../src/agent/runtime.js";
import { DataBindingResolver } from "../src/presentation/bindings.js";
import { PresentationRuntime } from "../src/presentation/runtime.js";
import { runGuest } from "../web/presentation/live/engine.js";
import { harness, plan, queries } from "./support-phase6.js";
import { until } from "./support.js";

const fence = (source: string) => "```d4-ui\n" + source + "\n```";
const id = "res_12345678901234567890";
const review = { status:"supported" as const, refs:[id+"#row=0&col=1"], limitations:[] };
const sample = liveExample.replace("channel","region").replaceAll("sales","amount");
const unbound = 'const [n,setN]=useState(2)\n<box><slider label="年数" value={n} onChange={setN}/><text>{n*n}</text></box>';

it("gives the model the same program format regardless of the subject or requested geometry",()=>{
  const guidance = liveGuidance({goal:"收入怎么样"});
  for(const goal of ["画饼图", "日活按渠道联动看板", "漏斗图", "给出一个单值", "热力图和折线", "假设提高单价"]) {
    assert.equal(liveGuidance({goal}),guidance);
    assert.equal(allowsInteractiveAnswer({goal}),true);
  }
  assert.match(guidance,/d4-iui/);
  assert.doesNotMatch(guidance,/chart_create|presentation_publish/);
  assert.notEqual(liveGuidance({goal:"销售额",context:{visualization:{}}}),guidance);
  for(const goal of ["不要交互", "只给文字", "不要画图", "text only"]) assert.equal(liveGuidance({goal}),"");
  assert.equal(liveGuidance({goal:"重核",context:{recovery:"verify"}}),"");
});

it("strips source and hidden refs even on incomplete responses and compiles usable JSX prefixes",()=>{
  const start = "结论。\n\n```d4-ui\n" + sample.slice(0,sample.indexOf("<row>")) + "<row><met";
  const parsed = splitLiveAnswer(start);
  assert.equal(parsed.prose,"结论。");
  assert.equal(parsed.closed,false);
  assert.match(compileLive(parsed.source!,review,true).program, /"bars"/);
  assert.throws(()=>compileLive(parsed.source!,review));
  assert.equal(splitLiveAnswer("结论。\n"+fence(sample)+"\n限制。").prose,"结论。\n\n限制。");
  assert.equal(splitLiveAnswer("```sql\nSELECT 1\n```").prose,"```sql\nSELECT 1\n```");
  const prelude="普通代码\n```sql\nSELECT 1\n```\n下一段\n";
  for(const marker of ["```d4-ui","~~~ d4-ui","```intelligent-ui"]) {
    const full=prelude+marker+"\n"+unbound+"\n"+marker.slice(0,3);
    for(let n=prelude.length;n<=full.length;n++) assert.equal(livePrefixLength(full.slice(0,n)),prelude.length);
    assert.equal(splitLiveAnswer(full).source,unbound);
    assert.equal(splitLiveAnswer(full).prose,prelude.trim());
  }
  assert.equal(splitLiveAnswer("结论。\n"+fence(id+"#row=0&col=1")).prose,"结论。");
  assert.equal(compileLive('data ["amount"]\n<bars value={selected} onChange={setSelected}/>',review).states.selected,0);
});
it("rejects unknown capabilities, unreviewed bindings, excessive programs and forged state",()=>{
  for (const source of [
    "<script>bad</script>", "<box style={{position:'fixed'}}/>", '<svg><image href="file:///abc"/></svg>',
    "<button onClick={()=>fetch('/v1/')}/>",'<button onMouseOver={()=>{}}/>',"<box {...props}/>",
    "import x from 'abc'\n<text>x</text>","const x=window.name\n<text>{x}</text>",
    "const [x,f]=useState([])\n<text>{x}</text>","<text>"+"a".repeat(SOURCE_LIMIT)+"</text>",
    "const [x,f]=useState(0)\nconst [x,g]=useState(0)\n<text>{x}</text>",
  ]) assert.throws(()=>compileLive(source));
  assert.throws(()=>compileLive(sample));
  assert.throws(()=>compileLive(unbound,review));
  assert.throws(()=>compileLive(sample.replace("data ","data res_000000001122 "),review));
  for (const input of [{selected:-1},{selected:1.5},{selected:2},{selected:"0"},{fake:1},{selected:NaN},["x"]])
    assert.equal(liveState({selected:0},input,2),undefined);
});

it("keeps a reconciled grand total out of the selectable rows and refuses ambiguity",()=>{
  const detail={id,fields:["channel","sales"],columns:[0,1],rows:[["自然","13000.00"],["广告","5625.00"],["推荐","3590.50"]]};
  const table={...detail,rows:[...detail.rows,["TOTAL","22215.50"]]};
  const view=detailBinding(table,review);
  assert.deepEqual(view.rows,detail.rows);
  assert.deepEqual(view.summary,table.rows[3]);
  assert.equal(table.rows.length,4);
  assert.equal(detailBinding(detail,review),detail);
  assert.throws(()=>detailBinding({...detail,rows:[...detail.rows,["合计","22215.50000000000001"]]},review));
  assert.throws(()=>detailBinding({...table,rows:table.rows.toReversed()},review));
  assert.throws(()=>detailBinding(table,{...review,refs:[id+"#row=3&col=1"]}));
});

it("validates initial and partial selections against the actual detail count", () => {
  for (const selected of [2, -1, 0.5, "0"]) {
    assert.equal(liveState({selected}, {}, 2), undefined);
    assert.equal(liveState({selected, pct: 5}, {pct: 10}, 2), undefined);
  }
  assert.deepEqual(liveState({selected: 1, pct: 5}, {pct: 10}, 2), {selected: 1, pct: 10});
});

it("rejects projected-away totals and starts the comparison on reviewed detail even when the first citation is a total", async () => {
  const rows = [["华东",10,1], ["华南",20,2], ["TOTAL",30,3]];
  const meta = {
    id, sessionId: "session", columns: ["region","sales","orders"].map(name => ({name, type: name === "region" ? "text" : "numeric"})),
    preview: rows.slice(0,2), rowCount: 3, previewRows: 2, truncated: "none" as const, bytes: 80, sql: "", durationMs: 0, createdAt: "",
  };
  const checked = {...review, refs: [id + "#row=2&col=1", id + "#row=1&col=1"]};
  const task: TaskRecord = {
    id: "task_12345678901234567890", session_id: meta.sessionId, goal: "比较各地区收入", results: [id],
    status: "running", created_at: "", turns: 1, queries_used: 1, analysis_review: checked,
    analysis_plan: {kind: "comparison", delivery: "answer", scope_status: "ready", metric: "收入", definition_basis: "按地区", answered_at_lock: 0},
  };
  const stores = [
    { async authorizedLineages() { return {lineages: [[meta]], recheck() {}}; } },
    { async *iterateRows() { yield* rows; } }, {},
  ] as unknown as ConstructorParameters<typeof DataBindingResolver>;
  const runtime = new PresentationRuntime(new DataBindingResolver(...stores));
  const stage = (source: string) => runtime.stageLive("owner", task, compileLive(source, checked));
  const single = 'data ["sales"]\n<metric value={sum(rows.map(r=>r[0]))}/>';
  await assert.rejects(stage(single), /grouping column/);
  await assert.rejects(stage(single.replace('["sales"]','["sales","orders"]')), /grouping column/);
  await assert.rejects(stage(liveExample.replace("channel","region").replace("useState(0)","useState(2)")), /initial state/);
  const comparison = liveExample.replace("channel","region").replace("useState(0)","useState(1)");
  const {saved} = await stage(comparison);
  assert.equal(saved.live?.states.selected, 1);
  assert.equal("stage" in runtime, false);
  rows.pop();
  meta.rowCount = rows.length;
  checked.refs.shift();
  assert.deepEqual((await stage(single)).saved.live?.binding?.fields, ["sales"]);
  task.context = {visualization:{}};
  assert.equal((await stage(comparison)).saved.live?.program,saved.live?.program);
});

it("runs generated logic in a separate bounded Wasm heap with exact decimals, closures and no host objects",async()=>{
  const wasm = await WebAssembly.compile(await readFile(new URL(import.meta.resolve("quickjs-wasi/quickjs.wasm"))));
  const template = await readFile("web/presentation/live/guest.txt","utf8");
  const table = {fields:["region","amount"],rows:[["a","9007199254740993.01"],["b","98.1200"]]};
  const live = compileLive(sample,review);
  const initial = await runGuest(wasm,template,{live, table,stored:live.states});
  assert.match(JSON.stringify(initial.tree),/9907919180215092\.311/);
  const picked = await runGuest(wasm,template,{live,table,stored:initial.state,event:{id:0,value:1}});
  const changed = await runGuest(wasm,template,{live,table,stored:picked.state,event:{id:1,value:-10}});
  assert.deepEqual(changed.state,{selected:1,changePct:-10});
  assert.match(JSON.stringify(changed.tree),/88\.308/);
  const globals = compileLive('<text>{[typeof process, typeof XMLHttpRequest, typeof self,typeof location,typeof WebSocket].join(",")}</text>');
  assert.match(JSON.stringify((await runGuest(wasm,template,{live:globals})).tree),/undefined,undefined,undefined,undefined,undefined/);
  const loop = compileLive("function forever(){while(true){}}\nconst x=forever()\n<text>{x}</text>");
  await assert.rejects(runGuest(wasm,template,{live:loop}));
  const after = await runGuest(wasm,template,{live:compileLive(unbound),event:{id:0,value:4}});
  assert.equal(after.state.n,4);
});

it("routes queued clicks to the original JSX control after conditional insertion, removal and keyed sorting",async()=>{
  const wasm = await WebAssembly.compile(await readFile(new URL(import.meta.resolve("quickjs-wasi/quickjs.wasm"))));
  const template = await readFile("web/presentation/live/guest.txt","utf8");
  const live = compileLive([
    "const [open,toggle]=useState(false)",
    "const [picked,pick]=useState('')",
    "<box><button onClick={()=>toggle(!open)}>切换</button>",
    "{open && <button onClick={()=>pick('A')}>A</button>}",
    "<button onClick={()=>pick('B')}>B</button>",
    "{(open?['x','y']:['y','x']).map(k=><button key={k} onClick={()=>pick(k)}>{k}</button>)}</box>",
  ].join("\n"));
  const run = (stored:unknown,id?:unknown) => runGuest(wasm,template,{live,stored,event:id === undefined ? null : {id,value:true}});
  const ids = (frame:any)=>Object.fromEntries(frame.tree.children[0].children.map((node:any)=>[node.children[0],node.props.onClick]));
  const initial = await run(live.states), before = ids(initial);
  const opened = await run(initial.state,before.切换);
  assert.equal((await run(opened.state,before.B)).state.picked,"B");
  assert.equal((await run(opened.state,before.y)).state.picked,"y");
  assert.deepEqual((await run(initial.state,ids(opened).A)).state,initial.state);
});

it("streams before completion, reauthorizes reads, stores only inputs and restores the exact selection on a follow-up",async()=>{
  const h = await harness((turn,ids)=>{
    const ref = ids[0]+"#row=0&col=1";
    if (turn===0) return plan;
    if (turn===1) return queries[0]!;
    if (turn===2) return {chunks:["华东销售额 123.4500（"+ref+"）。\n\n``", "`d4-ui\n"+sample.slice(0,sample.indexOf("<row>")),
      sample.slice(sample.indexOf("<row>"),sample.indexOf("<note>"))],content:sample.slice(sample.indexOf("<note>"))+"\n```"};
    return {content:"选择已传入。"};
  },{intelligentUI:true,leanTools:true,coreTools:true,canvases:true});
  try {
    const {task,events}=await h.run("如果改变一个地区的销售额会怎样？");
    assert.equal(task.status,"succeeded",JSON.stringify(task.error));
    assert.ok(task.surface_id);
    assert.doesNotMatch(task.answer!,/d4-ui|<bars|useState/);
    assert.match(h.declarations[0]!.system,/Interactive answers · Open Intelligent UI/);
    assert.doesNotMatch(h.declarations[0]!.system,/d4t4-view/);
    const frames=events.filter(e=>e.type==="ui_message");
    assert.ok(frames.length>=2);
    assert.equal(frames[0]!.data.mode,"replace");
    assert.equal(frames[1]!.data.mode,"patch");
    assert.doesNotMatch(JSON.stringify(frames[1]!.data),/123\.4500|98\.1200|"tables":/);
    assert.ok(frames[0]!.seq<events.find(e=>e.type==="answer_ready")!.seq);
    assert.equal(events.filter(e=>e.type==="ui_ready").length,1);
    const url=()=>h.base+"/v1/tasks/"+task.id;
    const get=async()=>await (await fetch(url()+"/presentation",{headers:h.auth})).json() as any;
    const original=await get();
    const program=original.messages[0].createSurface.dataModel.live;
    assert.deepEqual(program.binding,{id:h.ids[0],fields:["region","amount"]});
    assert.deepEqual(program.controls.changePct,{label:"客单价变化",unit:"%"});
    const replay=JSON.stringify(h.session.unsubscribeAll(task.id));
    assert.doesNotMatch(replay,/__node\(|__state\(|"program":/);
    const other={...h.auth,"x-caller-id":"other"};
    assert.equal((await fetch(url()+"/presentation",{headers:other})).status,404);
    const values={selected:1,changePct:12};
    const send=(picked:object,key:string,auth:Record<string,string>=h.auth)=>fetch(url()+"/interaction",{
      method:"POST",headers:{...auth,"content-type":"application/json"},
      body:JSON.stringify({action:"state",revision:original.revision,surface_id:task.surface_id,idempotency_key:key,values:picked})
    });
    const before=h.declarations.length;
    assert.equal((await send(values,"wrong-user",other)).status,404);
    for(const [i,v] of [{selected:5},{code:"bad"},{changePct:"1"},{rows:[1]}].entries()) assert.equal((await send(v,"bad-input-"+i)).status,400);
    const receipt=await send(values,"state-change-1");
    assert.equal(receipt.status,200,await receipt.clone().text());
    const confirmed=await receipt.json() as any;
    assert.equal(confirmed.mode,"state");
    assert.deepEqual(confirmed.view.inputs,values);
    assert.equal((await send(values,"state-change-1")).status,200);
    assert.equal((await send(values,"state-change-2")).status,409);
    assert.equal(h.declarations.length,before);
    await h.restart();
    assert.deepEqual((await get()).view.inputs,values);
    const posted=await fetch(h.base+"/v1/sessions/"+h.session.id+"/tasks",{method:"POST",
      headers:{...h.auth,"content-type":"application/json"},
      body:JSON.stringify({goal:"沿用我的选择",context:{reply_to:task.id,view_revision:confirmed.revision}})});
    assert.equal(posted.status,202,await posted.clone().text());
    const follow=h.session.getTask((await posted.json() as any).task.id);
    assert.deepEqual(follow.context?.selected_view?.interactive?.inputs,values);
    await until(()=>!!follow.finished_at,10000);
  } finally {await h.close();}
});

it("never synthesizes a comparison, allows a standalone demo, honors opt-outs, and binds views without prose citations",async()=>{
  const h=await harness((turn,ids,phase)=>{
    if(phase===1 || phase===2) return {content:"演示。\n\n"+fence(unbound)};
    if(phase===3) return {content:"仍能阅读。\n"+fence("<script>bad</script>")};
    const ref=ids.at(-1)+"#row=0&col=1";
    if(turn===0) return plan;
    if(turn===1) return queries[0]!;
    if(phase===4) return {chunks:["无可见引用。\n```d4-ui\n"+sample],content:"\n```"};
    if(phase===5) return {content:"华东销售额 123.4500 "+ref+"\n"+fence(sample.replace('"amount"','"unknown"'))};
    return {content:"华东销售额 123.4500 "+ref};
  },{intelligentUI:true});
  try{
    const automatic=await h.run("比较不同区域的销售额");
    assert.equal(automatic.task.status,"succeeded");
    assert.equal(automatic.task.surface_id,undefined);
    h.reset(1);
    const demo=await h.run("演示参数联动");
    assert.equal(demo.task.status,"succeeded");
    assert.ok(demo.task.surface_id);
    assert.equal(demo.task.analysis_review,undefined);
    assert.doesNotMatch(JSON.stringify(demo.events.filter(e=>e.type==="message_delta")),/d4-ui|useState/);
    h.reset(2);
    assert.equal((await h.run("不要交互，只给结论")).task.surface_id,undefined);
    h.reset(3);
    const invalid=await h.run("演示参数联动");
    assert.equal(invalid.task.answer,"仍能阅读。");
    assert.equal(invalid.task.surface_id,undefined);
    h.reset(4);
    const rejected=await h.run("如果改变销售额会怎样");
    assert.equal(rejected.task.status,"succeeded");
    assert.ok(rejected.task.surface_id);
    assert.ok(rejected.events.some(e=>e.type==="ui_message"));
    assert.ok(rejected.events.some(e=>e.type==="ui_ready"));
    h.reset(5);
    const bad=await h.run("如果改变销售额会怎样");
    assert.equal(bad.task.status,"succeeded");
    assert.equal(bad.task.surface_id,undefined);
    assert.match(bad.task.answer!,/123\.4500/);
  }finally{await h.close();}
});

it("binds direct answers and excludes a verified trailing TOTAL from both preview and restored scenarios",async()=>{
  const h=await harness((turn,ids)=>{
    if(turn===0) return plan;
    if(turn===1) return {name:"query_execute",args:{sql:"SELECT * FROM (VALUES ('自然',13000.00),('广告',5625.00),('推荐',3590.50),('TOTAL',22215.50)) AS s(channel,sales)"}};
    return {content:"自然渠道（元）13000.00，合计（元）22215.50\n\n"+fence(liveExample)};
  },{intelligentUI:true,leanTools:true,coreTools:true});
  try {
    const {task}=await h.run("如果其中一个渠道的客单价提高，总收入如何变化？");
    assert.equal(task.status,"succeeded",JSON.stringify(task.error));
    assert.equal(task.evidence_status,"sourced");
    assert.match(task.answer!,/22215\.50/);
    assert.doesNotMatch(task.answer!,/findings|d4-ui|<box>/);
    const endpoint=()=>h.base+"/v1/tasks/"+task.id;
    const snapshot=async()=>await (await fetch(endpoint()+"/presentation",{headers:h.auth})).json() as any;
    const first=await snapshot();
    const model=first.messages[0].createSurface.dataModel;
    const table=model.tables[0];
    assert.equal(table.rows.length,3);
    assert.equal(table.summary[0],"TOTAL");
    const wasm=await WebAssembly.compile(await readFile(new URL(import.meta.resolve("quickjs-wasi/quickjs.wasm"))));
    const template=await readFile("web/presentation/live/guest.txt","utf8");
    const after=await runGuest(wasm,template,{live:model.live,table,stored:{selected:1,changePct:15}});
    assert.match(JSON.stringify(after.tree),/23059\.25/);
    const blocked=await fetch(endpoint()+"/interaction",{method:"POST",headers:{...h.auth,"content-type":"application/json"},
      body:JSON.stringify({action:"state",surface_id:task.surface_id,idempotency_key:"reject-total",revision:first.revision,values:{selected:3}})});
    assert.equal(blocked.status,400);
    await h.restart();
    assert.deepEqual((await snapshot()).messages,first.messages);
  }finally{await h.close();}
});

it("withdraws an active program on cancellation and does not leak a late worker or provider response",async()=>{
  const h=await harness(()=>({chunks:["交互演示。\n```d4-ui\n"+unbound,"  ","  ","  ","  "],content:"\n```"}),{intelligentUI:true});
  try{
    const {task,events}=h.submit("用滑块演示计算");
    await until(()=>events.some(e=>e.type==="ui_message"),8000);
    const url=h.base+"/v1/tasks/"+task.id;
    const cancelled=await fetch(url+"/cancel",{method:"POST",headers:h.auth});
    assert.ok(cancelled.ok);
    await until(()=>!!task.finished_at,8000);
    assert.equal(task.status,"cancelled");
    assert.equal(task.surface_id,undefined);
    assert.equal(events.filter(e=>e.type==="ui_ready").length,0);
    assert.ok(events.some(e=>e.type==="ui_error"));
    assert.equal((await fetch(url+"/presentation",{headers:h.auth})).status,404);
    assert.doesNotMatch(JSON.stringify(h.session.unsubscribeAll(task.id)),/useState|__state|__node/);
  } finally{await h.close();}
});
