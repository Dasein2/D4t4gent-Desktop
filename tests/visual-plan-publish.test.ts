import assert from "node:assert/strict";
import { it } from "node:test";
import { compileLive } from "../src/presentation/live/compiler.js";
import { liveBindings } from "../src/presentation/live/protocol.js";
import { review,id } from "./support-live.js";

const ids=Array.from({length:5},(_,i)=>"res_abcdefgh"+i);
const checked={...review,refs:ids.map(r=>r+"#row=0&col=1")};
const header=(n:number)=>ids.slice(0,n).map(r=>'data '+r+' ["category","amount"]').join("\n");
for(const n of [1,2,3,4]){
  it("preserves header order for "+n+" reviewed results without prescribing any components",()=>{
    const source=header(n)+"\n<box><svg><circle r={3}/></svg><text>{datasets.length}</text></box>";
    const program=compileLive(source,checked);
    assert.deepEqual(liveBindings(program).map(b=>b.id),ids.slice(0,n));
    assert.ok(!Object.hasOwn(program,"approved"));
    assert.equal(program.additional?.length??0,n-1);
    assert.doesNotMatch(program.program,/res_abcdefgh/);
  });
}
for(const [name,source] of Object.entries({
  fifth:header(5), ambiguous:'data ["category","amount"]', foreign:'data '+id+' ["category","amount"]',
  missing:"", duplicate:header(1)+"\n"+header(1), emptyFields:'data '+ids[0]+' []',
  repeatedField:'data '+ids[0]+' ["a","a"]', badField:'data '+ids[0]+' [null]',
  oversized:'data '+ids[0]+' '+JSON.stringify(Array.from({length:13},(_,i)=>"v"+i)),
  invalidJson:'data '+ids[0]+' [amount]', extraData:header(1)+'\n[[1,2,3]]',
})) it("refuses "+name+" before rendering any panel",()=>assert.throws(()=>compileLive(source+"\n<table rows={rows} headers={fields}/>",checked)));
