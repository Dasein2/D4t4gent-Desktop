// Bundled as inert text. This module and all generated JavaScript run inside QuickJS only.
import { parseHTML } from "linkedom/worker";
import { sum, add, sub, adjust, change } from "./money.js";

const {html, datasets, state, width, reduced, keys, selected} = globalThis.__config;
const {document,Event,CustomEvent,Node,Element,HTMLElement,SVGElement} =
  parseHTML("<html><head></head><body>"+html+"</body></html>");
const win = globalThis;
// QuickJS ships without ICU. Keep common display formatting local to the VM.
win.Intl ??= { NumberFormat: function NumberFormat(_locale,options={}) {
  const percent=options.style==="percent", currency=options.style==="currency";
  const min=Math.min(18,Math.max(0,options.minimumFractionDigits??(currency?2:0)));
  const max=Math.min(18,Math.max(min,options.maximumFractionDigits??(percent?0:currency?2:3)));
  const format=value=>{
    const number=Number(value)*(percent?100:1);
    if(!Number.isFinite(number)) return "—";
    let [whole,fraction=""]=Math.abs(number).toFixed(max).split(".");
    if(options.useGrouping!==false) whole=whole.replace(/\B(?=(\d{3})+(?!\d))/g,",");
    fraction=fraction.replace(/0+$/,"").padEnd(min,"0");
    const symbol=currency?({CNY:"¥",USD:"$",EUR:"€",GBP:"£"}[options.currency]??options.currency??""):"";
    return (number<0?"-":"")+symbol+whole+(fraction?"."+fraction:"")+(percent?"%":"");
  };
  return {format};
}};
Number.prototype.toLocaleString=function(locale,options){return new Intl.NumberFormat(locale,options).format(this)};
Object.assign(win,{document,Event,CustomEvent,Node,Element,HTMLElement,SVGElement,
  window:win, self:win,console:{log(){},warn(){},error(){},info(){}},innerWidth:width, innerHeight:360,
  selected,datasets,fields:datasets[0]?.fields ?? [], rows:datasets[0]?.rows ?? [],
  sum, add, sub, adjust, change,performance:{now:()=>Date.now()-started},
  matchMedia:query=>({matches:query.includes("reduced-motion") && reduced,media:query,addEventListener(){}}),
  addEventListener:document.addEventListener.bind(document), removeEventListener:document.removeEventListener.bind(document),
  dispatchEvent:document.dispatchEvent.bind(document)});
const started = Date.now();
const schedule = new Map();
let counter=0;
function after(fn,ms,repeat,...args) {
  if (typeof fn!=="function" || schedule.size>=32) return 0;
  const id=++counter, wait=Math.min(60000,Math.max(40,Number(ms)||0));
  schedule.set(id,{fn,args,at:Date.now()+wait,repeat:repeat?wait:0});
  return id;
}
win.setTimeout=(fn,ms,...args)=>after(fn,ms,false,...args);
win.setInterval=(fn,ms,...args)=>after(fn,ms,true,...args);
win.requestAnimationFrame=fn=>after(()=>fn(win.performance.now()),40,false);
win.clearTimeout=win.cancelAnimationFrame=win.clearInterval=id=>schedule.delete(id);

const prop = (tag,key,get,set) => Object.defineProperty(Object.getPrototypeOf(document.createElement(tag)),key,{get,set,configurable:true});
prop("option","value",function(){return this.getAttribute("value")??this.textContent.trim()},function(v){this.setAttribute("value",String(v))});
prop("select","value",function(){return (this.options.find(o=>o.selected)??this.options[0])?.value??""},function(v){
  for (const o of this.options) o.toggleAttribute("selected",o.value===String(v));
});
prop("select","selectedIndex",function(){return this.options.findIndex(o=>o.value===this.value)},function(i){this.value=this.options[i]?.value});
prop("input","checked",function(){return this.hasAttribute("checked")},function(v){this.toggleAttribute("checked",!!v)});
prop("input","valueAsNumber",function(){return Number(this.value)},function(v){this.value=String(v)});
prop("output","value",function(){return this.textContent},function(v){this.textContent=String(v)});

// Linkedom parses bare fragments as HTML, nesting every mark after a self-closing
// <line/> inside that line. Supply the SVG context here, entirely inside QuickJS.
function svgChildren(parent,markup) {
  const holder=parent.ownerDocument.createElement("div");
  holder.innerHTML="<svg>"+(markup??"")+"</svg>";
  const root=holder.firstElementChild;
  // Linkedom stores ownerSVGElement at parse time. Don't retain the temporary root.
  const owner=parent.closest("svg");
  for(const child of root.querySelectorAll("*")) {
    const container=child.parentNode;
    child.ownerSVGElement=container===root?owner:container.localName==="svg"?container:container.ownerSVGElement;
  }
  return root.childNodes;
}
const inner=Object.getOwnPropertyDescriptor(Element.prototype,"innerHTML");
const outer=Object.getOwnPropertyDescriptor(Element.prototype,"outerHTML");
Object.defineProperties(SVGElement.prototype,{
  innerHTML:{...inner,set(markup){this.replaceChildren(...svgChildren(this,markup))}},
  outerHTML:{...outer,set(markup){
    if(this.parentNode instanceof SVGElement) this.replaceWith(...svgChildren(this.parentNode,markup));
    else outer.set.call(this,markup);
  }}
});
SVGElement.prototype.insertAdjacentHTML=function(position,markup){
  const where=String(position).toLowerCase();
  const parent=where==="beforebegin"||where==="afterend"?this.parentNode:this;
  if(!(parent instanceof SVGElement)) return Element.prototype.insertAdjacentHTML.call(this,where,markup);
  const fragment=this.ownerDocument.createDocumentFragment();
  fragment.append(...svgChildren(parent,markup));
  this.insertAdjacentElement(where,fragment);
};

// Virtual layout for drawing code. Actual sizing is delegated to responsive CSS in the inert frame.
for (const key of ["clientWidth","offsetWidth"]) Object.defineProperty(Element.prototype,key,{get(){return Number(this.getAttribute("width"))||win.innerWidth}});
for (const key of ["clientHeight","offsetHeight"]) Object.defineProperty(Element.prototype,key,{get(){return Number(this.getAttribute("height"))||260}});
Element.prototype.getBoundingClientRect=function(){return {x:0,y:0,top:0,left:0,width:this.clientWidth,height:this.clientHeight,right:this.clientWidth,bottom:this.clientHeight}};
const canvases=new WeakMap();
const canvasPrototype=Object.getPrototypeOf(document.createElement("canvas"));
canvasPrototype.getContext=function(kind) {
  if(kind!=="2d") return null;
  if(canvases.has(this)) return canvases.get(this).ctx;
  const calls=[];
  const emit=(k,...a)=>{if(calls.length>=3200) throw Error("drawing too large");calls.push([k,...a]);};
  const ctx=new Proxy({canvas:this,measureText:t=>({width:String(t).length*7})},{
    get(obj,k){return obj[k]??((...a)=>emit(k,...a))},
    set(obj,k,v){obj[k]=v;emit(k,v);return true}
  });
  canvases.set(this,{ctx,calls});
  return ctx;
};
function write(el,v) {
  if(typeof v==="boolean") el.checked=v;
  else el.value=String(v);
}
for (const [id,key] of Object.entries(keys)) {
  const el=document.getElementById(id);
  if(el && Object.hasOwn(state,key)) write(el,state[key]);
}

const handles=new WeakMap();
let uid=0, nodes=new Map();
function encode(node,depth) {
  if (node.nodeType===3) return node.textContent;
  if (node.nodeType!==1) return null;
  if(depth>40||nodes.size>=2400) throw Error("tree too large");
  if (!handles.has(node)) handles.set(node,++uid);
  const id=handles.get(node);
  nodes.set(id,node);
  const a=Array.from(node.attributes,att=>[att.name,att.value]);
  const children=Array.from(node.childNodes,c=>encode(c,depth+1)).filter(c=>c!==null);
  const drawings=canvases.get(node)?.calls.splice(0);
  return {id,tag:node.localName,a,children,drawings};
}
function broadcast(name,detail) {document.dispatchEvent(new CustomEvent(name,{detail}));}
win.__step = input => {
  if(input.kind==="ready"){
    broadcast("DOMContentLoaded");
    broadcast("load");
    // A script may populate a select after the initial parse or reset a restored input in
    // its initializer. Apply previously saved choices after options exist, then recalculate.
    for (const [id,key] of Object.entries(keys)) {
      const el=document.getElementById(id),value=state[key];
      if (!el || !Object.hasOwn(state,key) || value===globalThis.__config.defaults?.[key]) continue;
      if (el.localName==="select" && !el.options.some(o=>o.value===value)) continue;
      if ((typeof value==="boolean"?el.checked:el.value)===value) continue;
      write(el,value);
      for (const type of ["input","change"]) el.dispatchEvent(new Event(type,{bubbles:true}));
    }
  } else if(input.kind==="pick") {
    win.selected=input.row;
    broadcast("selectionchange",{row:win.selected});
  } else if(input.kind==="resize") {
    win.innerWidth=input.width;
    broadcast("resize");
  } else if(input.kind==="timer") {
    for (const [id,timer] of [...schedule]) if(timer.at<=Date.now()){
      if(timer.repeat) timer.at=Date.now()+timer.repeat;
      else schedule.delete(id);
      timer.fn(...timer.args);
    }
  } else {
    const target=nodes.get(input.id);
    if(target){
      if(input.value!==undefined) write(target,input.value);
      if(target.type==="radio" && target.checked) for(const el of document.querySelectorAll("input[type=radio]"))
        if(el!==target && el.name===target.name) el.checked=false;
      const event=new Event(input.kind,{bubbles:true,cancelable:true});
      for(const key of ["key","offsetX","offsetY","clientX","clientY","button"]) if(input[key]!==undefined)event[key]=input[key];
      target.dispatchEvent(event);
    }
  }
};
win.__snapshot = () => {
  const values=Object.create(null);
  for (const [id,key] of Object.entries(keys)) {
    const el=document.getElementById(id);
    if (el) values[key]=typeof state[key]==="boolean"?!!el.checked:String(el.value??"").slice(0,120);
  }
  nodes=new Map();
  const tree=Array.from(document.body.childNodes,c=>encode(c,0)).filter(c=>c!==null);
  const delay=schedule.size?Math.max(40,Math.min(...Array.from(schedule.values(),t=>t.at-Date.now()))):0;
  return JSON.stringify({tree,values,delay});
};
