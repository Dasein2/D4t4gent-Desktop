import assert from "node:assert/strict";
import { it } from "node:test";
import { captions, calendarSeries } from "../web/presentation/live/series.js";
const binding={fields:["day","amount","orders"],rows:[["2026-01-01","102.30",1],["2026-01-02","-0.02",0],["2026-01-04",null,5]]};
const props={labels:["01-01","01-02","01-04"],values:["102.30","-0.02",null]};
it("retains exact series values, gaps and the incomplete date without treating missing observations as zero",()=>{
  const series=calendarSeries(props,binding,["2026-01-04 仅到中午"]);
  assert.deepEqual(series?.dates,["2026-01-01","2026-01-02","2026-01-04"]);
  assert.deepEqual(series?.gaps,[false,true]);
  assert.deepEqual([...series.incomplete],["2026-01-04"]);
  assert.equal(series?.measure,"amount");
  assert.equal(props.values[2],null);
  assert.equal(calendarSeries({...props,values:["102.30","-0.02",0]},binding),undefined);
});
it("accepts a display alias only for the correct source dataset",()=>{
  const cell=(dataset:number,label:string)=>({tag:"cell",props:{dataset,field:"amount",row:0,label},children:[]});
  const tree={tag:"box",props:{},children:[cell(0,"收入"),cell(1,"成本")]};
  assert.equal(captions(tree,binding,0).get("amount"),"收入");
  assert.equal(captions(tree,binding,1).get("amount"),"成本");
  tree.children.push(cell(0,"退款"));
  assert.ok(!captions(tree,binding,0).get("amount"));
});
it("does not mistake another measure with identical values for a unique source",()=>{
  const clone={...binding,rows:binding.rows.map(([date,n])=>[date,n,n])};
  assert.equal(calendarSeries(props,clone),undefined);
});
