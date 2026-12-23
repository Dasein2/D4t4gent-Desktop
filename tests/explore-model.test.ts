import assert from "node:assert/strict";
import { it } from "node:test";
import { compileLive } from "../src/presentation/live/compiler.js";
import { evalUI,id,review,table } from "./support-live.js";
const headers='data '+id+' ["region","amount"]\ndata res_abcdefgh ["region","amount"]\n';
const checked={...review,refs:[...review.refs,"res_abcdefgh#row=1&col=1"]};
const tables=[table,{...table,id:"res_abcdefgh",rows:[["华南","66.00"],["华东","10.00"]]}];
it("joins two results by key in the program and preserves the unfiltered row reference",async()=>{
  const program=compileLive(headers+[
    'const [selected,pick]=useState(0)',
    'const i=datasets[1].rows.findIndex(r=>r[0]===rows[selected][0])',
    '<box><button onClick={()=>pick(1)}>选择</button><cell dataset={1} row={i} field="amount"/>',
    '<metric value={sub(rows[selected][1],datasets[1].rows[i][1])}/></box>'
  ].join("\n"),checked);
  const first=await evalUI(program,tables);
  const nodes=first.tree.children[0].children;
  assert.equal(nodes[1].props.row,1);
  assert.equal(nodes[1].props.dataset,1);
  assert.equal(String(nodes[2].props.value),"113.45");
  const next=await evalUI(program,tables,{id:nodes[0].props.onClick,value:true});
  assert.equal(next.tree.children[0].children[1].props.row,0);
  assert.equal(String(next.tree.children[0].children[2].props.value),"32.12");
});
it("exposes rows and projected field names to the guest, never transport or database metadata",async()=>{
  const live=compileLive(headers+'<text>{datasets.map(d=>Object.keys(d).sort().join(",")).join("|")}</text>',checked);
  const result=await evalUI(live,tables.map(t=>({...t,sql:"private",secret:"private",summary:["secret"]})));
  assert.equal(result.tree.children[0].children[0],"fields,rows|fields,rows");
});
for(const [name,attrs] of Object.entries({negative:"dataset={-1}",unknown:"dataset={2}",fraction:"dataset={0.5}",string:'dataset="1"',overflow:"dataset={6}"})){
  it("rejects "+name+" result indexes on each render",async()=>{
    const live=compileLive(headers+'<cell '+attrs+' row={0} field="amount"/>',checked);
    await assert.rejects(evalUI(live,tables));
  });
}
it("rejects an invalid secondary cell after an input, without dropping the last valid frame",async()=>{
  const live=compileLive(headers+'const [index,pick]=useState(0)\n<box><button onClick={()=>pick(5)}>切换</button><cell dataset={1} row={index} field="amount"/></box>',checked);
  const first=await evalUI(live,tables);
  await assert.rejects(evalUI(live,tables,{id:first.tree.children[0].children[0].props.onClick,value:true}));
  assert.equal(first.state.index,0);
});
