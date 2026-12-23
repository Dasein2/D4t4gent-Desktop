import assert from "node:assert/strict";
import { it } from "node:test";
import { harness, reviewedSales } from "./support-phase6.js";
import { restrictedToolAllowed, authorizeRestrictedTool, TaskContextInput } from "../src/agent/task-context.js";

it("closes result plotting, fit, legacy drill and static plotting resources to authenticated callers",async()=>{
  const h=await harness((turn,ids)=>reviewedSales(turn,ids),{intelligentUI:true});
  try{
    const {task}=await h.run("收入对比");
    const result="/v1/results/"+h.ids[0];
    const target="/v1/tasks/"+task.id;
    const before=h.declarations.length;
    for(const path of [result+"/figure",result+"/figure-fit",target+"/selection.csv",target+"/view-source",
      "/charts.js","/visual-plan.js","/visual-plan.css","/answer-views.js","/vendor/echarts.min.js",
      "/presentation/explore-trend.js","/presentation/linked-view.js","/presentation/plots.js","/presentation/vega.js"]){
      for(const method of path.startsWith(result)?["GET","POST"]:["GET"]){
        const res=await fetch(h.base+path,{method,headers:h.auth});
        assert.equal(res.status,404,method+" "+path);
        await res.text();
      }
    }
    const data=await (await fetch(h.base+result,{headers:h.auth})).json() as any;
    assert.ok(data.rows.length>0);
    assert.equal("trend_eligible" in data,false);
    assert.equal("reviewed_columns" in data,false);
    assert.equal(h.declarations.length,before);
  }finally{await h.close();}
});

it("keeps historical no-query grants locked without accepting caller-supplied grants",()=>{
  const task={context:{restricted_result_id:"res_abcdefgh"}} as any;
  for(const name of ["query_execute","execute_code","result_transform","chart_create","presentation_publish"]){
    assert.equal(restrictedToolAllowed(task,name),false);
    assert.throws(()=>authorizeRestrictedTool(task,name,{}));
  }
  authorizeRestrictedTool(task,"result_read",{result_id:"res_abcdefgh"});
  assert.throws(()=>authorizeRestrictedTool(task,"result_read",{result_id:"res_badvalue"}));
  assert.throws(()=>authorizeRestrictedTool(task,"analysis_review",{refs:["res_badvalue#row=0&col=0"]}));
  assert.throws(()=>TaskContextInput.parse(task.context));
});
