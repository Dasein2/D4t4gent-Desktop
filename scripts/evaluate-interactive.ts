/** Opt-in real provider test. Only an isolated, synthetic database is connected.
 * node --env-file=.env.e2e --import tsx scripts/evaluate-interactive.ts [case ...] */
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { writeFile, mkdir, readFile } from "node:fs/promises";
import { startPage } from "../web/presentation/html/engine.js";
import { guestLibrary } from "../web/presentation/html/guest-build.mjs";
import { parse, type Expr, type Node } from "@open-intelligent-ui/core";
import type { LiveProgram, WebBlock } from "../src/presentation/live/protocol.js";
import type { Binding } from "../src/presentation/bindings.js";
import { join } from "node:path";
import { homedir } from "node:os";
import { loadConfig } from "../src/config.js";
import { AnalysisService } from "../src/agent/service.js";
import { ConnectionConfig } from "../src/db/types.js";
import { testConfig, cleanup, until } from "../tests/support.js";

const cases = {
  explain: "不查数据库。请解释单利与复利，用可以调年数和利率的交互模拟器，示例本金1000元。",
  compare: "public.sales 按 region 对所有行的 amount 求和，用可点选的柱状图比较各地区销售额，指出最高的地区，保留原始精度。",
  mixed: "不查数据库。用两个独立的交互小实验解释概率。先用滑块演示抛硬币的期望，再写一段过渡解释，然后做一个可以点击的双骰子实验。",
  simulate: "按 region 汇总 public.sales 全部 amount，按金额从大到小画图。做一个可调百分比的滑块，模拟只改变选中地区收入后的总额。明确区分模拟与实际。",
  plain: "不用查数据库，只给文字，一句话说清什么是中位数。",
  trend: "把 public.sales 按 day 汇总所有 amount，做每日收入趋势折线图并展示最高一天的日期和金额。",
  table: "查询 public.sales 的 region、amount、day，交互式表格展示全部原始行，按 day 排序，指出最高金额。",
};
// Treat the controlled fixture as an independent oracle. A successful HTTP response with
// the wrong grain, series or field order is not a passing chart. Only legacy HTML uses the VM.
const [wasm,dom,d3]=await Promise.all([
  readFile(new URL(import.meta.resolve("quickjs-wasi/quickjs.wasm"))).then(b=>WebAssembly.compile(b)),
  guestLibrary("dom"),guestLibrary("d3"),
]);
// Inspect the saved program without evaluating model expressions. Actual rendering,
// interaction and persistence are covered by check-interactive-browser.js.
function inspectIui(block:WebBlock, states:LiveProgram["states"]) {
  if (!block.iui?.trim() || block.html || block.js || block.css) return;
  const doc=parse(block.iui);
  if (!doc.complete || doc.diagnostics.length) return;
  const declarations=new Set<string>(), writes=new Set<string>(), reads=new Set<string>();
  const slots:unknown[]=[];
  function read(value:unknown) {
    if (!value || typeof value!=="object") return;
    if ("type" in value && value.type==="Ident" && "name" in value) reads.add(String(value.name));
    else for (const child of Object.values(value)) read(child);
  }
  function write(expr:Expr) {
    if (expr.type==="Block") expr.body.forEach(write);
    if ((expr.type==="Assign" || expr.type==="Update") && expr.target.type==="Ident") writes.add(expr.target.name);
  }
  function visit(nodes:Node[]) {
    for (const node of nodes) {
      if (node.type==="expr") read(node.expr);
      if (node.type==="if") for (const branch of node.branches) { read(branch.test); visit(branch.children); }
      if (node.type==="each") { visit(node.children); visit(node.empty??[]); }
      if (node.type!=="element") continue;
      if (node.name==="ResultView") {
        const slot=node.attrs.find(a=>a.name==="slot")?.value;
        slots.push(slot?.kind==="static" ? slot.value : undefined);
      }
      for (const {name,value} of node.attrs) {
        if (node.name==="state") declarations.add(name);
        else if (name.startsWith("bind:")) {
          if (value.kind==="expr" && value.expr.type==="Ident") writes.add(value.expr.name);
        } else if (name.startsWith("on:")) {
          if (value.kind==="expr") write(value.expr);
        } else read(value);
      }
      visit(node.children);
    }
  }
  visit(doc.children);
  if (slots.length!==block.figures.length || slots.some((slot,i)=>slot!==String(i))) return;
  const active=[...writes].filter(k=>declarations.has(k) && reads.has(k) &&
    Object.hasOwn(block.inputs,k) && Object.hasOwn(states,block.inputs[k]!));
  return {controls:active.length, selected:reads.has("selected")};
}
function scope(name:string, blocks?:WebBlock[]) {
  return {checks:name==="plain"?"plain_text":blocks?.some(b=>b.iui!==undefined)?"iui_structure":"legacy_vm", browserVerified:false};
}
async function checkSample(name:string, snapshot:any, answer:string) {
  if (name==="plain") return !snapshot && !!answer.trim() && !/\b(?:d4-html|d4-iui|iui|d4-ui)\b/i.test(answer);
  const data=snapshot?.messages[0]?.createSurface?.dataModel as {live:LiveProgram;tables:Binding[]}|undefined;
  if (!data?.live.web || !answer) return false;
  const {live,tables}=data, blocks=data.live.web;
  if (blocks.length<(name==="mixed"?2:1)) return false;
  const figures=blocks.flatMap(b=>b.figures);
  const kind=({compare:"bar",simulate:"bar",trend:"line",table:"table"} as Record<string,string>)[name];
  if(kind){
    const f=figures.find(f=>f.kind===kind && !f.fallback);
    if(!f)return false;
    const table=tables[f.dataset];
    if (!table) return false;
    const day=kind==="table"||kind==="line";
    const expected=day ? [["2026-01-01","123.4500"],["2026-01-02","98.1200"],["2026-01-03","10.5500"],["2026-01-04","41.5000"]]
      : [["华东","134.0000"],["华南","98.1200"],["华北","41.5000"]];
    const xi=table.fields.indexOf(kind==="table"?"day":f.x);
    const yi=table.fields.indexOf(kind==="table"?"amount":f.y[0]!);
    const points=table.rows.map(row=>[String(row[xi]),String(row[yi])]);
    if (name==="compare") {points.sort();expected.sort()}
    if(JSON.stringify(points)!==JSON.stringify(expected))return false;
    if(!answer.includes(day?"123.45":"134"))return false;
  }else if(tables.length)return false;
  if (blocks.some(b=>b.pending)) return false;
  if (blocks.some(b=>b.iui!==undefined)) {
    const reports=blocks.map(b=>inspectIui(b,live.states));
    if (reports.some(r=>!r)) return false;
    const active=reports.filter(r=>r?.controls);
    if (name==="mixed") return active.length>=2;
    if (name==="explain") return active.some(r=>r!.controls>=2);
    if (name==="simulate") return active.some(r=>r!.selected);
    return true;
  }
  if((name==="mixed"||name==="explain"||name==="simulate") && !blocks.some(b=>b.js && Object.keys(b.inputs).length))return false;
  for(const b of blocks){
    if(!b.html && !b.js)continue;
    const vm=await startPage(wasm,dom,d3,{html:b.html,keys:b.inputs,state:live.states,defaults:live.states,width:640,
      selected:0,reduced:true,datasets:tables.map(({fields,rows})=>({fields,rows}))},b.js);
    try{
      const out=vm.step({kind:"ready"});
      if(!out.tree?.length)return false;
      if(name==="simulate")vm.step({kind:"pick",row:1});
    }finally{vm.close()}
  }
  return true;
}
const replay=process.argv.includes("--replay");
const selected = process.argv.slice(2).filter(arg=>arg!=="--replay");
if(selected.some(id=>!Object.hasOwn(cases,id)))throw Error("Unknown evaluation case");
if(replay){
  for(const name of Object.keys(cases)){
    if(selected.length && !selected.includes(name))continue;
    const file="output/playwright/interactive/"+name;
    const item=name==="plain"?{answer:await readFile(file+".txt","utf8")}:
      JSON.parse(await readFile(file+".json","utf8"));
    const passed=await checkSample(name,item.snapshot,item.answer);
    console.log({name,passed,...scope(name,item.snapshot?.messages[0]?.createSurface?.dataModel?.live?.web)});
    if(!passed)process.exitCode=1;
  }
} else {
const configured = loadConfig();
if (process.env.D4_EVAL_PI_PROVIDER && process.env.D4_EVAL_PI_MODEL) {
  const home = join(homedir(),".pi","agent");
  configured.piModelsPath = join(home,"models.json");
  configured.piSettingsPath = join(home,"settings.json");
  configured.model = {provider:process.env.D4_EVAL_PI_PROVIDER,modelId:process.env.D4_EVAL_PI_MODEL,
    authPath:join(home,"auth.json"),thinkingLevel:"medium"};
}
const app = await testConfig();
Object.assign(app,{model:configured.model,piModelsPath:configured.piModelsPath,piSettingsPath:configured.piSettingsPath,
  intelligentUI:true, analysisWorkspace:true,presentation:true,uiEvents:true,coreTools:true,leanTools:true,compactTools:true, sessionTtlMs:240_000});
Object.assign(app.budgets,{taskTimeoutMs:150000,queryTimeoutMs:5000});
const db=await PGlite.create();
const socket=new PGLiteSocketServer({ db, host:"127.0.0.1",port:0,maxConnections:10 });
let service: AnalysisService|undefined;
try {
  await db.exec("CREATE TABLE sales(region text, amount numeric(18,4), day date); INSERT INTO sales VALUES ('华东',123.4500,'2026-01-01'),('华南',98.1200,'2026-01-02'),('华东',10.5500,'2026-01-03'),('华北',41.5000,'2026-01-04')");
  await socket.start();
  service = await AnalysisService.create(app);
  console.log("Isolated synthetic PGlite",app.model.provider,app.model.modelId);
  for (const [name,goal] of Object.entries(cases)) {
    if (selected.length && !selected.includes(name)) continue;
    const owner="ui-eval";
    const session=await service.createSession(ConnectionConfig.parse({engine:"postgres",host:"127.0.0.1",port:Number(socket.getServerConn().split(":").at(-1)),database:"postgres",user:"postgres",password:"test",environment:"non_production"}),owner);
    const task=session.submit(goal);
    const notices:string[]=[];
    session.watch(task.id,e=>{if(e.type==="notice") notices.push(String(e.data.code)+" "+String(e.data.reason??""))});
    await until(()=>!!task.finished_at||task.status==="waiting_for_user",165000);
    const snapshot=task.surface_id ? await service.readPresentation(task.id,owner) : undefined;
    const model=(snapshot?.messages[0] as any)?.createSurface.dataModel;
    const widgets=model?.live.web;
    const expected=await checkSample(name,snapshot,task.answer??"").catch(()=>false);
    const passed=expected && task.status==="succeeded" && (!task.analysis_plan || ["bound","reviewed"].includes(task.evidence_status??""));
    console.log(JSON.stringify({name,passed,...scope(name,widgets),status:task.status,code:task.error?.code,issue:task.error?.view_issue,notices,
      turns:task.turns, ms:task.execution_ms,blocks:widgets?.length, charts:widgets?.flatMap((b:any)=>b.figures.map((f:any)=>f.kind)),evidence:task.evidence_status,answer:task.answer?.slice(0,150)}));
    if (process.env.D4_EVAL_SAMPLES==="1") {
      await mkdir("output/playwright/interactive",{recursive:true});
      if (snapshot) await writeFile("output/playwright/interactive/"+name+".json", JSON.stringify({answer:task.answer,snapshot}));
      else {
        const replies = (session as any).agent.messages.filter((m:any)=>m.role==="assistant").flatMap((m:any)=>m.content.filter((c:any)=>c.type==="text").map((c:any)=>c.text));
        await writeFile("output/playwright/interactive/"+name+".txt", replies.join("\n---\n"));
      }
    }
    if(!passed) process.exitCode=1;
    await service.closeSession(session.id,owner);
    if (task.status==="failed") {
      console.error(String(task.error?.message).replace(/https?:\S+|[\w-]{22,}/g,"…").slice(0,140));
      break;
    }
  }
} finally {
  await service?.shutdown();
  await socket.stop().catch(()=>undefined);
  await db.close();
  await cleanup(app);
}
}
