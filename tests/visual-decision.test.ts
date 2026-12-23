import assert from "node:assert/strict";
import { it } from "node:test";
import { harness, reviewedSales, salesUI } from "./support-phase6.js";
import { compileLive } from "../src/presentation/live/compiler.js";
import { evalUI, review } from "./support-live.js";
import { calendarSeries } from "../web/presentation/live/series.js";

for(const geometry of ["bars","linechart"]){
  for(const labels of [["a","b","c"],["2026-01-01","2026-01-02","2026-01-03"],["2026-02-02","2026-02-01","2026-01-30"]]){
    it("retains "+geometry+" on "+labels.join(",")+" without automatic conversion",async()=>{
      const table={fields:["region","amount"],rows:labels.map((v,i)=>[v,String(i-1)])};
      const program=compileLive(salesUI.replace("bars",geometry),review);
      const frame=await evalUI(program,[table]);
      const plot=frame.tree.children[0].children[0];
      assert.equal(plot.tag,geometry);
      const before=JSON.stringify(plot);
      calendarSeries(plot.props,table);
      assert.equal(JSON.stringify(plot),before);
      assert.deepEqual(plot.props.labels,labels);
    });
  }
}
it("never synthesizes a default figure from the prompt or shape of a reviewed result",async()=>{
  const h=await harness((turn,ids)=>reviewedSales(turn,ids,""),{intelligentUI:true});
  try{
    for(const [goal,explicit] of [["对比地区收入",false],["画一张饼图",true],["创建仪表盘",true],["金额",true]] as const){
      h.reset();
      const {task,events}=await h.run(goal,goal==="金额"?{context:{visualization:{}}}:undefined);
      assert.equal(task.error?.code,explicit?"VIEW_INCOMPLETE":undefined,goal);
      assert.equal(task.surface_id,undefined);
      assert.ok(!events.some(e=>e.type==="ui_message"||e.type==="ui_ready"));
      assert.match(task.answer!,/123\.4500/);
    }
  }finally{await h.close();}
});
it("disabling the engine cannot reopen an older renderer",async()=>{
  const h=await harness((turn,ids)=>reviewedSales(turn,ids),{intelligentUI:false});
  try{
    assert.throws(()=>h.session.submit("收入",{context:{visualization:{}}}),{code:"FEATURE_UNSUPPORTED"});
    const {task}=await h.run("画柱状图");
    assert.equal(task.surface_id,undefined);
    assert.equal(task.error?.code,"VIEW_INCOMPLETE");
    assert.doesNotMatch(task.answer!,/d4-ui|<bars/);
    assert.ok(h.declarations.every(d=>d.names.every(n=>!/^(chart_|presentation_publish)/.test(n))));
  }finally{await h.close();}
});
