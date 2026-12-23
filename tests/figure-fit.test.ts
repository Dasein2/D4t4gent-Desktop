import assert from "node:assert/strict";
import { it } from "node:test";
import { DataBindingResolver } from "../src/presentation/bindings.js";
import { review, table, id } from "./support-live.js";
const base={id,columns:table.fields.map(name=>({name})),truncated:"none",rowCount:2,bytes:1024};
function bind({meta={},rows=table.rows,fields=table.fields,parents=[],refs=review.refs,recheck=()=>{}}:any={}){
  const resolver=new DataBindingResolver({async authorizedLineages(){
    return {lineages:[[{...base,...meta},...parents]], recheck};
  }} as never,{async *iterateRows(){ yield* rows; }} as never);
  return resolver.resolve("user","session",{...review,refs},[{id,fields}]);
}
for(const [name,options] of Object.entries({
  truncated:{meta:{truncated:"rows"}}, partialParent:{parents:[{truncated:"bytes"}]},
  synthetic:{meta:{synthetic:true}},failed:{meta:{error:"fail"}},tooMany:{meta:{rowCount:501}},
  empty:{meta:{rowCount:0},rows:[]},tooBig:{meta:{bytes:4194305}},
  duplicate:{fields:["region","amount","region"]},ambiguous:{meta:{columns:[...base.columns,{name:"amount"}]}},
  unknown:{fields:["never"]},masked:{meta:{privacy:{masked_columns:["amount"]}}},
  unsafeInteger:{rows:[["a",9007199254740992],["b",1]]},nonfinite:{rows:[["a",Infinity],["b",1]]},
  object:{rows:[["a",{amount:1}],["b",1]]},oversizedCell:{rows:[["a","1".repeat(1025)],["b",1]]},
  changedWidth:{rows:[["a",1,2],["b",1]]},changedCount:{rows:[["a",1]]},missingAnchor:{refs:[]},
  wrongAnchor:{refs:[id+"#row=2&col=1"]},projectedAway:{fields:["region"]},falseTotal:{rows:[["a",1],["TOTAL",2]]},
  hiddenTotal:{fields:["amount"],rows:[["a",1],["TOTAL",1]]},
  overBudget:{meta:{rowCount:500},rows:Array.from({length:500},()=>["甲".repeat(500),"1"])},
})) it("rejects an invalid projection before delivery: "+name,async()=>{await assert.rejects(bind(options),{code:"INVALID_INPUT"});});
it("rechecks access after reading every row",async()=>{
  await assert.rejects(bind({recheck(){throw Error("access revoked");}}),/access revoked/);
});
it("retains exact long decimals, zero, missing values and original indexes",async()=>{
  const rows=[["a","9007199254740993.1200"],["b",null],["c",0]];
  const data=await bind({rows,meta:{rowCount:3},fields:["amount","region"]});
  assert.deepEqual(data.tables[0]?.rows,rows.map(x=>x.toReversed()));
  assert.deepEqual(data.tables[0]?.columns,[1,0]);
});
