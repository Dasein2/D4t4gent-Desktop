import assert from "node:assert/strict";
import { it } from "node:test";
import { readFile } from "node:fs/promises";
import { answerValueRefs, matchesReviewedNumber } from "../src/agent/analysis-workflow.js";
import { splitLiveAnswer, livePrefixLength, WEB_LIMIT } from "../src/presentation/live/answer-envelope.js";
import { compileWeb, validateFigures } from "../src/presentation/live/web.js";
import { startPage } from "../web/presentation/html/engine.js";
import { guestLibrary } from "../web/presentation/html/guest-build.mjs";
import { sum, adjust, change, add, sub } from "../web/presentation/html/money.js";
import { harness, plan, queries } from "./support-phase6.js";

const html = (source: string) => "\n\x60\x60\x60d4-html\n"+source+"\n\x60\x60\x60\n";
const part = (source:string) => ({source,at:0,closed:true});
const id="res_abcdef123456";
const ref=id+"#row=0&col=1";
const review={refs:[ref],status:"supported" as const,limitations:[]};
const header='data '+id+' ["region","amount"]\n';
const chart='<figure data-chart="bar" data-x="region" data-y="amount"></figure>';
const widget='<label>变化<input type="range" id="change-pct" value="10"></label><output></output>'+
  '<script>const e=document.querySelector("input");function update(){document.querySelector("output").value=adjust(rows[selected][1],e.value)};e.addEventListener("input",update);document.addEventListener("selectionchange",update);update()</script>';
const features={intelligentUI:true,coreTools:true,leanTools:true,compactTools:true,canvases:true};

it("interleaves Unicode prose with independent web fragments and isolates code even when a fence is split",()=>{
  const first="复利📈", second="两个实验";
  const raw=first+html("<strong>一</strong>")+second+html("<p>"+ref+"</p>")+"结论";
  const result=splitLiveAnswer(raw.replaceAll("\n","\r\n"));
  assert.equal(result.prose,"复利📈\n\n两个实验\n\n结论");
  assert.deepEqual(result.web?.map(b=>b.at),[first.length, first.length+second.length+2]);
  assert.deepEqual(answerValueRefs(raw),[]);
  for(let n=first.length+2;n<raw.length;n++) assert.equal(livePrefixLength(raw.slice(0,n)),first.length+1);
  assert.equal(splitLiveAnswer(raw.slice(0,-6)).closed,false);
  assert.equal(splitLiveAnswer(raw+html("x").repeat(5)).issue,"complexity");
  assert.equal(splitLiveAnswer(html("x".repeat(WEB_LIMIT+1))).issue,"complexity");
  assert.equal(splitLiveAnswer(raw+html("<p>x").replace("d4-html","d4-ui")).issue,"header_conflict");
  const example="\x60\x60\x60\x60md"+html("<p>example</p>")+"\x60\x60\x60\x60";
  assert.equal(splitLiveAnswer(example).prose,example);
  assert.equal(splitLiveAnswer(html("<p>code</p>").replace("d4-html","html")).web,undefined);
});

it("separates scripts and styles, never executes a pending script, limits controls and refuses active browser surfaces",()=>{
  const live=compileWeb([part("<style>p {color:red}</style>"+widget),part(widget)]);
  assert.deepEqual(live.states,{w0_0_change_pct:"10",w1_0_change_pct:"10"});
  assert.doesNotMatch(live.web![0]!.html,/script|style/);
  assert.match(live.web![0]!.css,/color:red/);
  assert.match(live.web![0]!.js,/adjust/);
  const pending=compileWeb([{...part(widget),closed:false}],undefined,true);
  assert.equal(pending.web![0]!.js,"");
  assert.equal(pending.web![0]!.pending,true);
  for(const source of ['<iframe></iframe>','<input type="password">','<img src="x">','<form></form>',
    '<svg onload="alert(1)"></svg>', '<button onclick="x()">X</button>',"<style>@import 'theme';</style><p>hi</p>",
    '<script src="bad"></script>', '<p>Hi</p><script>if(</script>', '<input id="a"><input id="a">',
    Array.from({length:17},(_,i)=>'<input id="n'+i+'">').join(""),"<div>".repeat(47)])
    assert.throws(()=>compileWeb([part(source)]),undefined,source.slice(0,48));
});

it("keeps row identity across repeated values and validates typed series, data headers, metrics and shares",()=>{
  const table={id,fields:["region","amount"],columns:[0,1],rows:[["A","9007199254740993.01"],["B","9007199254740993.01"]]};
  const program=(source:string)=>compileWeb([part(header+source)],review);
  for(const kind of ["line","area","bar","pie","donut","metric","table","funnel"]){
    const live=program(chart.replace('"bar"','"'+kind+'"'));
    assert.equal(live.web![0]!.html,"");
    assert.equal(live.web![0]!.figures[0]!.kind,kind);
    validateFigures(live,[table] as any);
  }
  for(const bad of [chart.replace("amount","unknown"),chart.replace("bar","custom"),
    chart.replace("></figure>",' data-values="[123]"></figure>'),chart.replace("></figure>",">123</figure>"),
    chart.replace("amount","region"),'<p>123</p>',chart.repeat(9)])
    assert.throws(()=>program(bad));
  assert.throws(()=>compileWeb([part(header+chart)]));
  assert.throws(()=>compileWeb([part(header.replace(id,"res_ffffffffffffffff")+chart)],review));
  assert.throws(()=>validateFigures(program(chart.replace("bar",'metric" data-row="2')),[table] as any));
  for(const [kind,amount] of [["bar","12.34元"],["pie","-1"],["donut","0"],["bar",null],["scatter","3"]]){
    assert.throws(()=>validateFigures(program(chart.replace("bar",String(kind))),[{...table,rows:[["A",amount]]}] as any));
  }
});

it("does not round large integers through IEEE-754 and distinguishes percent units, signs and exact currency",()=>{
  for(const [v,raw] of [["9,007,199,254,740,993.0100","9007199254740993.01"],["-12.35","-12.345"],["0.10%","0.001"],["-12.345%","-0.12345"],["10","10.0000"]])
    assert.equal(matchesReviewedNumber(v!,raw!),true,v!);
  for(const [v,raw] of [["9007199254740992","9007199254740993"],["0.1%","0.1"],["-2","2"],["2.33","2.335"]])
    assert.equal(matchesReviewedNumber(v!,raw!),false,v!);
  assert.equal(add("9007199254740993.01","0.02"),"9007199254740993.03");
  assert.equal(sub("0.1","0.3"),"-0.2");
  assert.equal(sum(["123.4500","98.1200","10.55","41.50"]),"273.62");
  assert.equal(change("134.00","-5"),"-6.7");
  assert.equal(adjust("134.00",11),"148.74");
  assert.throws(()=>adjust(null,10));
  assert.throws(()=>sum(["0.1",NaN]));
});

it("keeps self-closing SVG marks and labels as siblings across redraws in QuickJS",async()=>{
  const [wasm,dom]=await Promise.all([readFile(new URL(import.meta.resolve("quickjs-wasi/quickjs.wasm"))).then(bytes=>WebAssembly.compile(bytes)),guestLibrary("dom")]);
  const live=compileWeb([part(`<button>切换</button><svg viewBox="0 0 240 120"></svg><script>
    const svg=document.querySelector("svg");
    svg.innerHTML='<line x2="240"/><rect width="40" height="60"/><text>甲 &amp; 乙</text>';
    document.querySelector("button").addEventListener("click",()=>{
      svg.innerHTML='<g><circle r="40"/><circle r="40" stroke-dasharray="30 70"/></g><text>占比</text>';
      const group=svg.firstElementChild;
      group.addEventListener("click",()=>{
        group.innerHTML='<polygon points="0,0 1,2 2,0"/><polygon points="0,0 2,4 4,0"/>';
        group.insertAdjacentHTML("beforeend",'<path d="M0 0L1 1"/><text>本周</text>');
        group.lastElementChild.outerHTML='<circle r="2"/><text>上周</text>';
        svg.lastElementChild.textContent=Array.from(group.children).every(node=>
          node instanceof SVGElement && node.ownerSVGElement===svg) ? "雷达" : "错误";
      });
    });
  </script>`)]);
  const block=live.web![0]!;
  const page=await startPage(wasm,dom,"",{html:block.html,keys:{},state:{},width:480,datasets:[]},block.js);
  const tags=(node:any)=>node.children.map((child:any)=>child.tag);
  try {
    const [button,bars]=page.step({kind:"ready"}).tree;
    assert.deepEqual(tags(bars),["line","rect","text"]);
    assert.equal(bars.children[2].children.join(""),"甲 & 乙");
    const donut=page.step({kind:"click",id:button.id}).tree[1];
    assert.deepEqual(tags(donut),["g","text"]);
    assert.deepEqual(tags(donut.children[0]),["circle","circle"]);
    const radar=page.step({kind:"click",id:donut.children[0].id}).tree[1];
    assert.deepEqual(tags(radar.children[0]),["polygon","polygon","path","circle","text"]);
    assert.deepEqual(radar.children[1].children,["雷达"]);
  } finally {page.close()}
});

it("executes DOM, D3 and chart-linked events in QuickJS with no host or network capabilities and interrupts loops",async()=>{
  const [wasm,dom,d3]=await Promise.all([readFile(new URL(import.meta.resolve("quickjs-wasi/quickjs.wasm"))).then(bytes=>WebAssembly.compile(bytes)),guestLibrary("dom"),guestLibrary("d3")]);
  const live=compileWeb([part(header+chart+widget)],review);
  const block=live.web![0]!;
  const config={html:block.html,keys:block.inputs,state:live.states,width:600,reduced:false,selected:0,
    datasets:[{rows:[["A","123.4500"],["B","98.1200"]],fields:["region","amount"]}]};
  const page=await startPage(wasm,dom,d3,config,block.js+
    'if([typeof fetch,typeof process,typeof WebSocket,typeof parent,typeof localStorage].some(t=>t!=="undefined")) throw Error("host"); d3.select("body").append("svg").append("circle").attr("r","5");');
  try{
    const first=page.step({kind:"ready"});
    assert.match(JSON.stringify(first.tree),/135\.795/);
    assert.match(JSON.stringify(first.tree),/circle/);
    const id=first.tree[0].children[1].id;
    const next=page.step({kind:"input",id,value:"-20"});
    assert.equal(next.values.w0_0_change_pct,"-20");
    assert.match(JSON.stringify(next.tree),/98\.76/);
    assert.match(JSON.stringify(page.step({kind:"pick",row:1}).tree),/78\.496/);
  }finally{page.close()}
  const dynamic=await startPage(wasm,dom,d3,{...config,keys:{r:"region"},html:'<select id="r"></select><output></output>',
    state:{region:"华南"},defaults:{region:""}},'const r=document.querySelector("select");r.innerHTML="<option>华东</option><option>华南</option>";r.value="华东";r.addEventListener("change",()=>document.querySelector("output").value=r.value)');
  try{
    const restored=dynamic.step({kind:"ready"});
    assert.equal(restored.values.region,"华南");
    assert.deepEqual(restored.tree[1].children,["华南"]);
  }finally{dynamic.close()}
  await assert.rejects(startPage(wasm,dom,d3,config,"while(true){}"),/interrupt/i);
});

it("publishes a checked web answer, preserves SQL precision and signed-in state across restart and keeps data independent of model prose",async()=>{
  const h=await harness((turn,ids,phase)=>{
    if(!turn)return plan;
    if(turn===1)return queries[0]!;
    const source=ids.at(-1)!;
    const value_ref=source+"#row=0&col=1";
    const text=phase===1?"华东 **999.0000** 元（"+value_ref+"）":phase===2?"华东 **123.45** 元（"+value_ref+"）":"华东 123.4500 元";
    return {content:text+html(header.replace(id,source)+chart+widget)};
  },features);
  try{
    const {task,events}=await h.run("查询各区销售并制作可交互调整收入的图表");
    assert.equal(task.status,"succeeded",JSON.stringify(task.error));
    assert.equal(task.evidence_status,"sourced");
    assert.match(task.answer!,/123\.4500/);
    assert.doesNotMatch(task.answer!,/999|script|figure|d4-html/);
    assert.equal(events.filter(e=>e.type==="ui_ready").length,1);
    const get=()=>h.service.readPresentation(task.id,h.owner);
    const original=await get();
    const model=(original.messages[0] as any).createSurface.dataModel;
    assert.deepEqual(model.tables[0].rows,[["华东","123.4500"],["华南","98.1200"]]);
    assert.equal(model.live.web[0].at,task.answer!.length);
    const url=()=>h.base+"/v1/tasks/"+task.id;
    const post=(values:unknown,key:string)=>fetch(url()+"/interaction",{method:"POST",headers:{...h.auth,"content-type":"application/json"},
      body:JSON.stringify({surface_id:task.surface_id,revision:original.revision,idempotency_key:key,action:"state",values})});
    const inputs={selected:1,w0_0_change_pct:"11"};
    const calls=h.declarations.length;
    assert.equal((await post({selected:2},"outside-row")).status,400);
    assert.equal((await post({amount:"1"},"spoof-value")).status,400);
    assert.equal((await post(inputs,"change-pct-11")).status,200);
    assert.equal(h.declarations.length,calls);
    assert.equal((await fetch(url()+"/presentation",{headers:{...h.auth,"x-caller-id":"another"}})).status,404);
    await h.restart();
    assert.deepEqual((await get()).view.inputs,inputs);
    h.reset(1);
    const bad=await h.run("生成地区销售图");
    assert.equal(bad.task.status,"succeeded",JSON.stringify(bad.task.error));
    assert.match(bad.task.answer!,/999/);
    const data = await h.service.readPresentation(bad.task.id,h.owner);
    assert.equal((data.messages[0] as any).createSurface.dataModel.tables[0].rows[0][1],"123.4500");
    h.reset(2);
    const good=await h.run("生成销售图表");
    assert.equal(good.task.evidence_status,"sourced",JSON.stringify(good.task.error));
    assert.ok(good.task.surface_id);
    assert.match(good.task.answer!,/123\.45/);
  }finally{await h.close()}
});
