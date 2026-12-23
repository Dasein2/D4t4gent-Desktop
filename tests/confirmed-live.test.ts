import assert from "node:assert/strict";
import { it } from "node:test";
import { compileLive } from "../src/presentation/live/compiler.js";
import { evalUI, review, table, id } from "./support-live.js";
import { harness, reviewedSales, salesUI } from "./support-phase6.js";

it("discards echoed preview rows from the provider before compilation and preserves exact authorized values",async()=>{
  const live=compileLive('data ["region","amount"]\n[["fake",999999]]\n<table headers={fields} rows={rows}/>',review);
  assert.doesNotMatch(live.program,/fake|999999/);
  const frame=await evalUI(live,[table]);
  assert.deepEqual(frame.tree.children[0].props.rows,table.rows);
});

it("allows explicit graphical requests and the composer to run the same model program with no confirmation turn",async()=>{
  const h=await harness((turn,ids)=>reviewedSales(turn,ids),{intelligentUI:true,compactTools:true,leanTools:true,coreTools:true});
  try{
    for(const [goal,explicit] of [["收入怎么样",false],["画柱状图",false],["销售额",true]] as const) {
      h.reset();
      const {task,events}=await h.run(goal,explicit?{context:{visualization:{}}}:undefined);
      assert.equal(task.status,"succeeded",JSON.stringify(task.error));
      assert.equal(task.clarifications?.length??0,0);
      const {messages}=await h.service.readPresentation(task.id,h.owner);
      const model=(messages[0] as any).createSurface.dataModel;
      assert.equal(model.live.program,compileLive(salesUI,review).program);
      assert.equal(model.live.approved,undefined);
      assert.equal(model.tables[0].id,h.ids.at(-1));
      assert.equal(events.filter(e=>e.type==="ui_ready").length,1);
      assert.equal(h.declarations.at(-1)!.system.includes("enabled visualization for THIS answer"),explicit);
    }
  }finally{await h.close();}
});

it("rejects a repeated binding even if the field orders differ",()=>{
  assert.throws(()=>compileLive('data '+id+' ["amount"]\ndata '+id+' ["region","amount"]\n<box/>',review));
});
