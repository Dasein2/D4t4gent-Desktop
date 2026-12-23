import assert from "node:assert/strict";
import { it } from "node:test";
import { answerFigures } from "../web/answer-surface.js";
it("promotes a streamed answer in place without opening an additional dashboard",()=>{
  const calls:any[]=[];
  const host={querySelector:(q:string)=>q==="d4-analysis"?{}:null,querySelectorAll:()=>[]};
  const task={status:"succeeded",surface_id:"ui_test",artifacts:["art_old"],business_results:["res_other"]};
  answerFigures(host,task,{load(){assert.fail("second surface");},showPresentation(...args:any[]){calls.push(args);}});
  assert.deepEqual(calls,[[host,task]]);
});
for(const status of ["succeeded","failed","incomplete","cancelled"]){
  it("does not create figures for old chart IDs or business result metadata on "+status,()=>{
    const task={status,artifacts:["art_old"],business_results:["res_other"]};
    const fail=()=>assert.fail("legacy visual entry");
    answerFigures({querySelector:fail},task,{load:fail,showPresentation:fail});
  });
}
