import assert from "node:assert/strict";
import { it } from "node:test";
import { harness } from "./support-phase6.js";
import { compileIui } from "../src/presentation/live/iui.js";
import { validateFigures } from "../src/presentation/live/web.js";

const fields = ["add_date","sid","click_cnt"];
const raw = '<Chart type="heatmap" dataset="0" x="add_date" y="sid" value="click_cnt"/>';
const flags = {intelligentUI:true,coreTools:true,leanTools:true,compactTools:true};
const header = (id:string) => "data " + id + " " + JSON.stringify(fields) + "\n";
const fence = (s:string) => "\n\x60\x60\x60d4-iui\n" + s + "\n\x60\x60\x60";
const rows = (n:number) => Array.from({length:n},(_,i)=>"("+(i+1)+")").join(",");
const query = {name:"query_execute",args:{sql:"SELECT (DATE '2026-12-14' + d)::text AS add_date, " +
  "'person' || p AS sid, CASE WHEN d=5 AND p=7 THEN 1190 ELSE p*20+d END AS click_cnt " +
  "FROM (VALUES "+rows(34)+") people(p) CROSS JOIN (VALUES "+rows(7)+") days(d) ORDER BY p,d"}};

it("publishes 238 click cells and recovers verified figures without another model turn", async()=>{
  const samples = [
    {markup:'<card><title>每日点击</title>'+raw+'</card>',kinds:["heatmap"]},
    {markup:'<card style="overflow:hidden">'+raw+'<script>unsafe()</script></card>',kinds:["heatmap"]},
    {markup:raw+'<Chart type="bar" x="sid" y="click_cnt" on:click={open("url")}/>',kinds:["heatmap","table"]},
    {markup:'<card><button on:click={open("url")}>unsafe</button></card>',kinds:["table"]},
    {markup:raw, noHeader:true,kinds:["heatmap"]},
    {markup:'<title>每日点击</title>',kinds:["heatmap"]},
    {markup:raw.replace('value="click_cnt"', 'value="unknown"'),kinds:["table"]},
  ];
  const h=await harness((turn,ids,phase)=>{
    if(!turn)return query;
    const sample=samples[phase]!;
    return {content:"热力图已重画：34 位人物 × 7 天共 238 格。"+fence(
      (sample.noHeader?"":header(ids.at(-1)!))+sample.markup)};
  },flags);
  h.app.budgets.maxResultRows=500;
  try{
    for(const [phase,sample] of samples.entries()){
      h.reset(phase);
      const {task,events}=await h.run("按日期和人物画点击次数热力图");
      const detail=JSON.stringify({phase,error:task.error});
      assert.equal(task.status,"succeeded",detail);
      assert.equal(task.turns,2,detail);
      assert.equal(events.filter(e=>e.type==="tool_started" && e.data.tool==="query_execute").length,1,detail);
      assert.equal(task.answer,"34 位人物 × 7 天共 238 格。");
      assert.equal(events.filter(e=>e.type==="ui_ready").length,1);
      assert.ok(!events.some(e=>e.data.code==="VIEW_REPAIR"));
      const snap=await h.service.readPresentation(task.id,h.owner);
      const {tables,live}=(snap.messages[0] as any).createSurface.dataModel;
      assert.equal(tables[0].rows.length,238);
      assert.equal(tables[0].rows.filter((row:unknown[])=>String(row[2])==="1190").length,1);
      assert.deepEqual(live.web[0].figures.map((f:{kind:string})=>f.kind),sample.kinds,detail);
      assert.doesNotMatch(JSON.stringify(live),/script|unsafe|on:click|overflow|open\(/);
      if (phase===0) {
        const calls=h.declarations.length;
        const redraw=await h.run("重新画图");
        assert.equal(redraw.task.status,"succeeded",JSON.stringify(redraw.task.error));
        assert.equal(redraw.task.turns,0);
        assert.equal(redraw.task.queries_used,0);
        assert.equal(h.declarations.length,calls);
        assert.notEqual(redraw.task.surface_id,task.surface_id);
        const next=await h.service.readPresentation(redraw.task.id,h.owner);
        assert.deepEqual((next.messages[0] as any).createSurface.dataModel.tables,tables);
        assert.equal(redraw.events.filter(e=>e.type==="ui_ready").length,1);
      }
    }
  } finally {await h.close()}
});

it("recovery cannot repair an ambiguous source, select another result, or use a broken selector",()=>{
  const a="res_abcdefgh", b="res_ijklmnop";
  const cols=new Map([[a,fields],[b,fields]]);
  const recover=(source:string)=>compileIui([{iui:true,closed:true,at:0,source}],undefined,false,cols,true);
  for(const source of [
    header(a)+header(b)+raw.replace('dataset="0"',''),
    header(a)+raw.replace('dataset="0"','dataset="1"'),
    header(a)+raw.replace('dataset="0"','dataset={1+}'),
    header(a)+raw.replace('dataset="0"','dataset={selected}'),
    header("res_foreign00")+raw,
    header(a)+header(b)+'<script>no()</script>',
  ])assert.throws(()=>recover(source),undefined,source);
  const live=recover(header(a)+header(b)+'<card style="bad">'+raw.replace('dataset="0"','dataset="1"')+'</card>');
  assert.equal(live.web![0]!.figures[0]!.dataset,1);
  assert.equal(live.web![0]!.iui,'<ResultView slot="0"/>');
  for(const second of [["12-19","A",100],["12-19",null,1],["","B",2]]){
    const invalid=recover(header(a)+raw);
    validateFigures(invalid,[{fields,rows:[["12-19","A",1190],second]}] as any);
    assert.equal(invalid.web![0]!.figures[0]!.fallback,"incompatible");
  }
});
