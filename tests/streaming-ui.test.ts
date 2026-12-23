import assert from "node:assert/strict";
import { it } from "node:test";
import { harness, reviewedSales, salesUI, defer, fence, readEvents } from "./support-phase6.js";
import { until } from "./support.js";

it("publishes only after the complete answer and rechecks the preview without persisting its cells in events", async()=>{
  const gate = defer();
  const h=await harness((turn,ids)=>{
    if(turn<2) return reviewedSales(turn,ids);
    const text = "华东销售额 123.4500 "+ids[0]+"#row=0&col=1";
    return {chunks:[text+fence(salesUI).slice(0,-4)],hold:gate.promise,content:fence("").slice(-4)};
  },{intelligentUI:true});
  try {
    const {task,events}=h.submit("画区域销售柱状图");
    await until(()=>events.some(e=>e.type==="ui_message"),15000);
    const url=h.base+"/v1/tasks/"+task.id;
    const get=async()=>await (await fetch(url+"/presentation",{headers:h.auth})).json() as any;
    const preview=await get();
    assert.equal(preview.status,"preview");
    assert.equal(preview.messages[0].createSurface.dataModel.tables[0].rows[0][1],"123.4500");
    assert.equal(h.service.history.presentation(task.id,h.owner),undefined);
    assert.ok(!events.some(e=>e.type==="ui_ready"));
    gate.resolve();
    await until(()=>Boolean(task.finished_at),15000);
    assert.equal(task.status,"succeeded",JSON.stringify(task.error));
    assert.equal((await get()).status,"published");
    assert.equal(events.filter(e=>e.type==="ui_ready").length,1);
    assert.doesNotMatch(task.answer!,/useState|d4-ui/);
    const response=await fetch(url+"/events",{headers:h.auth,signal:AbortSignal.timeout(5000)});
    const replay=JSON.stringify(await readEvents(response,()=>{},e=>e.type==="task_finished"));
    assert.doesNotMatch(replay,/__node|useState|"tables":\[\{"id"/);
  }finally{gate.resolve(); await h.close();}
});

it("withdraws invalid final programs even after a valid partial render and retains the cited answer",async()=>{
  const h=await harness((turn,ids)=>{
    if(turn<2) return reviewedSales(turn,ids);
    return {chunks:["华东销售额 123.4500 "+ids[0]+"#row=0&col=1"+fence(salesUI).slice(0,-4)],
      content:"\n<script>bad</script>"+fence("").slice(-4)};
  },{intelligentUI:true});
  try {
    const {task,events}=await h.run("可视化",{context:{visualization:{}}});
    assert.equal(task.error?.code,"VIEW_INCOMPLETE");
    assert.equal(task.surface_id,undefined);
    assert.ok(events.some(e=>e.type==="ui_message"));
    assert.ok(events.some(e=>e.type==="ui_error"));
    assert.ok(!events.some(e=>e.type==="ui_ready"));
    assert.match(task.answer!,/123\.4500/);
    assert.doesNotMatch(task.answer!,/script>|d4-ui|__node/);
  }finally{await h.close();}
});

it("serializes concurrent input, deduplicates retries and rechecks the owner on every replay and restart",async()=>{
  const h=await harness((turn,ids)=>reviewedSales(turn,ids),{intelligentUI:true});
  try{
    const {task}=await h.run("对比");
    const base=await h.service.readPresentation(task.id,h.owner);
    const before=h.session.db.snapshot().queries.used;
    const calls=h.declarations.length;
    const body={surface_id:task.surface_id,revision:base.revision,idempotency_key:"same_input",action:"state",values:{selected:1}};
    const post=(input:object,owner=h.owner)=>h.service.interactPresentation(task.id,owner,input);
    const [first,replay]=await Promise.all([post(body),post(body)]);
    assert.equal(first.replayed,false);
    assert.equal(replay.replayed,true);
    assert.deepEqual(replay.messages,[]);
    assert.deepEqual(replay.view.inputs,{selected:1});
    assert.equal(replay.revision,base.revision+1);
    await assert.rejects(post(body,"another"),{code:"TASK_NOT_FOUND"});
    await assert.rejects(post({...body,values:{selected:0}}),{code:"INVALID_INPUT"});
    await assert.rejects(post({...body,idempotency_key:"different"}),{code:"REVISION_CONFLICT"});
    await assert.rejects(post({...body,revision:first.revision,idempotency_key:"bad_input",values:{selected:22}}),{code:"INVALID_INPUT"});
    assert.equal(h.session.db.snapshot().queries.used,before);
    assert.equal(h.declarations.length,calls);
    await h.restart();
    const again=await h.service.readPresentation(task.id,h.owner);
    assert.equal(again.revision,first.revision);
    assert.deepEqual(again.view.inputs,{selected:1});
    await h.service.deleteSession(h.session.id,h.owner);
    await assert.rejects(post(body));
  }finally{await h.close();}
});
