import assert from "node:assert/strict";
import { it } from "node:test";
import { harness, fence, reviewedSales, salesUI } from "./support-phase6.js";
import { until } from "./support.js";

it("revises in ordinary conversation and leaves the first answer intact without an editor or privileged revise tool",async()=>{
  const h=await harness((turn,ids,phase)=>phase?{content:fence(salesUI.replace("bars","linechart"))}:reviewedSales(turn,ids),{intelligentUI:true});
  try {
    const first=await h.run("画柱状图",{context:{visualization:{}}});
    assert.equal(first.task.status,"succeeded",JSON.stringify(first.task.error));
    const original=await h.service.readPresentation(first.task.id,h.owner);
    h.reset(1);
    const next=await h.run("改用折线图",{context:{reply_to:first.task.id}});
    assert.equal(next.task.status,"succeeded",JSON.stringify(next.task.error));
    assert.notEqual(first.task.surface_id,next.task.surface_id);
    const changed=await h.service.readPresentation(next.task.id,h.owner);
    assert.match(JSON.stringify(changed.messages),/linechart/);
    assert.deepEqual((await h.service.readPresentation(first.task.id,h.owner)).messages,original.messages);
    assert.ok(h.declarations.every(d=>!d.names.includes("chart_revise")));
  } finally {await h.close();}
});

it("rejects stale selections and client result IDs before any provider request",async()=>{
  const h=await harness(()=>({content:"unused"}),{intelligentUI:true});
  try{
    assert.throws(()=>h.session.submit("已选结果",{context:{visualization:{result_id:"res_abcdefgh"}}}),{code:"INVALID_INPUT"});
    assert.throws(()=>h.session.submit("引用",{context:{reply_to:"task_12345678901234567890",view_revision:1}}));
    assert.equal(h.declarations.length,0);
  }finally{await h.close();}
});
