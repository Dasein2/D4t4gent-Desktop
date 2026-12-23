import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { runInNewContext } from "node:vm";
import { parseHTML } from "linkedom";
import { paintTree } from "../web/presentation/live/elements.js";

// Exercise the host's Lit bindings without mounting a worker or executing model code.
function prop(view: any, suffix: string) {
  const i = view.strings.findIndex((s: string) => s.endsWith(suffix));
  assert.notEqual(i, -1, suffix);
  return view.values[i];
}

it("snaps the pointer to real observations, leaves gaps empty and keeps keyboard selection independent", () => {
  const picks: number[] = [];
  const labels = ["2026-03-01", "2026-03-02", "2026-03-03", "2026-03-10"];
  const values = ["9007199254740993.02",null,"8.0","9.000"];
  const view: any = paintTree({tag:"linechart",props:{labels,values,value:0,onChange:2},children:[]},
    {dispatch:(_id: number, value: number) => picks.push(value)});
  assert.equal(prop(view,"aria-valuetext="), "2026-03-01 9,007,199,254,740,993.02");
  const trend = view.values.find((v: any) => v?.strings?.[0].includes("iu-trend"));
  assert.equal(prop(trend,"<path d=").match(/M/g).length,3);
  const {document}=parseHTML('<div><svg><g class="iu-guide"><circle/></g></svg><span class="iu-tooltip" hidden></span></div>');
  const svg = document.querySelector("svg")!;
  const tip = document.querySelector(".iu-tooltip")!;
  const guide = svg.querySelector("g")!;
  Object.assign(svg,{getBoundingClientRect:()=>({left:0,width:560})});
  const hover = prop(view,"@pointermove=");
  const left = prop(view,"<line x1=");
  hover({currentTarget:svg,clientX:left+(550-left)/9});
  assert.equal(tip.textContent, "2026-03-02 · —");
  assert.equal(guide.querySelector("circle")!.getAttribute("visibility"),"hidden");
  hover({currentTarget:svg,clientX:540});
  assert.equal(tip.textContent, "2026-03-10 · 9.000");
  assert.equal(guide.querySelector("circle")!.getAttribute("visibility"),"inherit");
  assert.deepEqual(picks,[]);
  prop(view,"@keydown=")({currentTarget:svg,key:"End",preventDefault(){}});
  assert.deepEqual(picks,[3]);
  assert.equal(guide.getAttribute("visibility"),"hidden");
  assert.ok(tip.hasAttribute("hidden"));
});

it("bounds the scale density for fractional steps and preserves the real slider value and merge behavior", () => {
  const calls: unknown[][] = [];
  const slider=(max: number, step: number) => paintTree({tag:"slider",props:{
    label:"调整幅度",unit:"%",min:0,max,step,value:1.25,onChange:4,
  },children:[]},{dispatch:(...args:unknown[]) => calls.push(args)});
  const view = slider(5,.25);
  assert.equal(prop(view,"style="),"--iu-tick:5%");
  assert.equal(prop(view,"aria-valuetext="),"1.25%");
  assert.equal(prop(view,"step="),.25);
  prop(view,"@input=")({currentTarget:{valueAsNumber:1.5}});
  assert.deepEqual(calls,[[4,1.5,true]]);
  assert.equal(prop(slider(1000000,.000001),"style="),"--iu-tick:3.125%");
  assert.equal(typeof prop(slider(0,1),"style="),"symbol");
});

it("draws a fresh curve only once, snaps tooltips to original group rows and honors reduced motion", () => {
  const {document}=parseHTML('<d4-analysis data-fresh><section class="d4-figure"><div></div></section></d4-analysis>');
  const node = document.querySelector("div")!;
  const card = node.parentElement!;
  let option: any, motion = true, repaint!: () => void, resize!: () => void, resized = 0;
  const chart = {
    setOption(next: any) { option=next; }, on(){}, dispose(){},
    getWidth:()=>480,getHeight:()=>240,resize(){resized++;},
  };
  Object.assign(node,{clientWidth:480,clientHeight:240});
  const source = readFileSync("web/presentation/html/plots.js","utf8");
  const plot = runInNewContext(source.slice(source.indexOf("const palette=")).replaceAll("export function","function")+"\nplot",{
    init:()=>chart,document,window:{matchMedia:()=>({matches:motion})},
    getComputedStyle:()=>({getPropertyValue:()=>""}),
    ResizeObserver: class { constructor(fn:()=>void){resize=fn;} observe(){} disconnect(){} },
    MutationObserver: class { constructor(fn:()=>void){repaint=fn;} observe(){} disconnect(){} },
  });
  const draw=(host: Element)=>plot(host,{kind:"line",x:"day",y:["amount"]},
    {fields:["day","amount"],rows:[["Mon","1.00"],["Tue","9007199254740993.02"]]},()=>{},
    {labels:["Mon","Tue"],groups:[{name:"A",indices:[0]},{name:"B",indices:[undefined,1]}]});
  draw(node);
  assert.equal(option.series[0].animation,true);
  assert.equal(option.series[0].connectNulls,false);
  assert.equal(option.series[0].data[1],null);
  assert.equal(option.legend.top,4);
  assert.equal(option.legend.bottom,"auto");
  assert.equal(option.tooltip.trigger,"axis");
  assert.equal(option.tooltip.formatter([{seriesIndex:0,dataIndex:1},{seriesIndex:1,dataIndex:1}]),"Tue\nB · amount   9007199254740993.02");
  resize();
  assert.equal(resized,0);
  repaint();
  assert.equal(option.series[0].animation ?? option.animation,false);
  draw(node);
  assert.equal(option.series[0].animation ?? option.animation,false);
  motion=false;
  const second=card.cloneNode(true) as Element;
  card.after(second);
  draw(second.firstElementChild!);
  assert.equal(option.series[0].animation ?? option.animation,false);
  motion=true;
  card.closest("d4-analysis")!.removeAttribute("data-fresh");
  const history=card.cloneNode(true) as Element;
  card.after(history);
  draw(history.firstElementChild!);
  assert.equal(option.series[0].animation ?? option.animation,false);
  assert.equal(option.grid.right,14);
  const days=Array.from({length:10},(_,i)=>["2026-12-"+(10+i),String(i)]);
  Object.assign(node,{clientWidth:320});
  plot(node,{kind:"line",x:"day",y:["amount"]},{fields:["day","amount"],rows:days},()=>{});
  assert.ok(option.grid.right >= option.xAxis.axisLabel.width/2);
  assert.deepEqual(Array.from(option.xAxis.data), days.map(day=>day[0]));
});
