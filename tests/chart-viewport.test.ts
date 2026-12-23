import assert from "node:assert/strict";
import { it } from "node:test";
import { draw } from "../web/presentation/live/vector.js";
import { compileLive } from "../src/presentation/live/compiler.js";
import { evalUI, review, table } from "./support-live.js";
import { readFileSync } from "node:fs";

it("renders a model-authored selectable SVG with no chart adapter",async()=>{
  const source=['data ["region","amount"]','const [selected,select]=useState(0)',
    '<box><svg viewBox="0 0 320 160" label="区域">',
    '{rows.map((r,i)=><g key={i} label={r[0]} selected={selected===i} onClick={()=>select(i)}>',
    '<circle cx={80+i*120} cy={80} r={Number(r[1])/4} fill={selected===i?"accent":"muted"}/></g>)}',
    '</svg><cell row={selected} field="amount"/></box>'].join("\n");
  const live=compileLive(source,review);
  const first=await evalUI(live,[table]);
  const vector=first.tree.children[0].children[0];
  assert.equal(vector.children.length,2);
  const next=await evalUI(live,[table],{id:vector.children[1].props.onClick,value:true});
  assert.equal(next.state.selected,1);
  assert.equal(next.tree.children[0].children[1].props.row,1);
  assert.equal(next.tree.children[0].children[0].children[1].props.selected,true);
});

it("keeps valid transforms and scientific notation but refuses external paint or invalid geometry",()=>{
  const shape=(props:object)=>draw({props:{viewBox:"0 0 0 -1"},children:[{tag:"path",props,children:[]}]},()=>{});
  const unsafe=JSON.stringify(shape({fill:"url(https://bad.example)",stroke:"url(#payload)",d:"javascript:alert()",
    transform:"translate(1 1) url(bad)"}));
  assert.doesNotMatch(unsafe,/url\(|javascript:|bad\.example/);
  assert.match(unsafe,/0 0 480 240/);
  const safe=JSON.stringify(shape({d:"M1e-7 0 L 3 2 Z",fill:"#123abc",transform:"translate(2 4) rotate(45)"}));
  assert.match(safe,/M1e-7/);
  assert.match(safe,/translate\(2 4\)/);
});
it("limits the SVG viewport width and keeps keyboard navigation available",()=>{
  const css=readFileSync("web/presentation/live/answer.css","utf8");
  assert.match(css,/\.iu-vector [^{]*\{[^}]*width:100%/);
  assert.match(css,/\.iu-vector \[role=button\]:focus-visible/);
  const vector=readFileSync("web/presentation/live/vector.js","utf8");
  assert.match(vector,/e.key !== "Enter" && e.key !== " "/);
  assert.match(vector,/aria-pressed/);
});
