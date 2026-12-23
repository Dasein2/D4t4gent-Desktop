import assert from "node:assert/strict";
import { it } from "node:test";
import { harness, reviewedPair, twoResults } from "./support-phase6.js";
import { evalUI } from "./support-live.js";
import { numericColumn, tableEvidence } from "../web/presentation/live/table.js";

it("aligns exact decimal amounts without reclassifying identifier columns",()=>{
  const rows = [["001","9007199254740993.001"],["002","-0.02"],[null,null]];
  assert.equal(numericColumn(rows,0),false);
  assert.equal(numericColumn(rows,1),true);
  assert.equal(numericColumn([[null]],0),false);
});

it("maps a table only by unambiguous original tuples including exact scale and type",()=>{
  const rows=[["A","1.00"],["A","2.00"],["B","0.00"]];
  const binding={id:"res_one",fields:["name","sales"],rows,columns:[2,4]};
  const links=tableEvidence(["sales","name"],[["1.00","A"],["2.00","A"],[1,"A"]],binding);
  assert.ok(links[0]!=null && links[1]!=null);
  assert.equal(links[2] == null,true);
  assert.equal(tableEvidence(["name"],[["A"]],binding)[0] == null,true);
  assert.equal(tableEvidence(["bogus"],[["A"]],binding),undefined);
  const duplicate={...binding,rows:[["A","1.00"],["A","1.00"]]};
  assert.equal(tableEvidence(duplicate.fields,duplicate.rows,duplicate)[1][1],"res_one#row=1&col=4");
  assert.equal(tableEvidence(duplicate.fields,[...duplicate.rows],duplicate)[1],undefined);
});

it("composes two separately authorized results in one dashboard and links their rows inside QuickJS",async()=>{
  const h=await harness((turn,ids)=>reviewedPair(turn,ids),{intelligentUI:true,leanTools:true,canvases:true});
  try{
    const {task,events}=await h.run("按地区做销售与门店联动看板");
    assert.equal(task.status,"succeeded",JSON.stringify(task.error));
    const snapshot=await h.service.readPresentation(task.id,h.owner);
    const model=(snapshot.messages[0] as any).createSurface.dataModel;
    assert.deepEqual(model.tables.map((t:any)=>t.id),h.ids);
    assert.deepEqual(model.tables.map((t:any)=>t.columns),[[0,1],[0,1,2]]);
    assert.equal(model.live.additional[0].id,h.ids[1]);
    assert.equal(model.tables[0].rows[0][1],"123.4500");
    const first=await evalUI(model.live,model.tables);
    const controls=first.tree.children[0].children;
    assert.deepEqual(controls[2].props.rows,[["华东","A","60.00"]]);
    const changed=await evalUI(model.live,model.tables,{id:controls[0].props.onChange,value:1});
    assert.deepEqual(changed.tree.children[0].children[2].props.rows,[["华南","B","40.00"]]);
    assert.equal(changed.tree.children[0].children[1].props.row,1);
    assert.equal(events.filter(e=>e.type==="ui_ready").length,1);
    assert.ok(h.declarations.every(d=>d.names.every(n=>!/^(chart_|presentation_publish)/.test(n))));
    assert.equal(task.artifacts?.length??0,0);
    await h.restart();
    assert.deepEqual((await h.service.readPresentation(task.id,h.owner)).messages,snapshot.messages);
  } finally{await h.close();}
});

it("never publishes even the valid panel if a sibling projection has a missing column",async()=>{
  const h=await harness((turn,ids)=>reviewedPair(turn,ids,twoResults(ids).replace('["region","store","amount"]','["region","absent"]')),{intelligentUI:true});
  try{
    const {task,events}=await h.run("做联动看板");
    assert.equal(task.error?.code,"VIEW_INCOMPLETE");
    assert.equal(task.surface_id,undefined);
    assert.ok(!events.some(e=>e.type==="ui_message"||e.type==="ui_ready"));
  }finally{await h.close();}
});
