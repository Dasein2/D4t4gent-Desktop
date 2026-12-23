import css from "./frame.css" with {type:"text"};

// The browser only paints a DOM projection. Scripts have no path into this document.
// Same-origin allows the parent to paint and measure. NEVER grant allow-scripts.
const shell = '<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'; connect-src \'none\'; frame-src \'none\'; worker-src \'none\'"></head><body></body></html>';
const elements = new Set(("div span main article section header footer aside nav h1 h2 h3 h4 h5 h6 p details summary blockquote pre code kbd samp strong em small sub sup b i u mark br hr s del ins ul ol li dl dt dd bdi bdo time address abbr fieldset legend label input select optgroup option textarea output meter progress button table caption col colgroup thead tbody tfoot tr th td figure figcaption canvas svg").split(" "));
const shapes = new Set("svg g defs clippath mask title desc rect line circle ellipse text tspan path polygon polyline lineargradient radialgradient stop pattern marker".split(" "));
const svgNames = {clippath:"clipPath",lineargradient:"linearGradient",radialgradient:"radialGradient"};
const attributes = new Set(("id class title style role lang dir hidden tabindex disabled readonly checked selected multiple required min max minlength maxlength step value type name placeholder rows cols open for colspan rowspan scope width height size autocomplete align min max low high optimum span").split(" "));
const graphics = new Set(("x y x1 x2 y1 y2 cx cy r rx ry d dx dy points viewbox preserveaspectratio fill stroke opacity transform font-size font-family font-weight text-anchor dominant-baseline alignment-baseline offset stop-color stop-opacity gradientunits gradienttransform markerwidth markerheight refx refy orient marker-end marker-start mask clip-path vector-effect pathlength textlength lengthadjust color cursor").split(" "));
const unsafeStyle = /@(?:import|font-face|namespace)|(?:url|image|image-set|cross-fade|paint|src|expression)\s*\(|\\|:visited/i;
const controlTag = /^(?:input|textarea|select)$/;
const safeInput = /^(?:text|number|range|checkbox|radio|date|time|month|week|color|button|search|datetime-local)$/;
const canvasMethods = new Set("clearRect fillRect strokeRect beginPath closePath moveTo lineTo rect roundRect arc arcTo ellipse bezierCurveTo quadraticCurveTo fill stroke fillText strokeText setLineDash translate rotate scale transform resetTransform setTransform save restore clip".split(" "));
const canvasProps = new Set("fillStyle strokeStyle lineWidth lineCap lineJoin lineDashOffset font textAlign textBaseline globalAlpha".split(" "));

function draw(el,calls) {
  if(!Array.isArray(calls)||!calls.length||calls.length>3200)return;
  const ctx=el.getContext("2d");
  if(!ctx)return;
  for(const c of calls){
    if(!Array.isArray(c)||typeof c[0]!=="string"||c.length>9) continue;
    const [name,...args]=c;
    if(name==="setLineDash" && Array.isArray(args[0]) && args[0].length<=16 && args[0].every(Number.isFinite)){
      ctx.setLineDash(args[0]);continue;
    }
    if(!args.every(v=>typeof v==="boolean" || typeof v==="string" && v.length<200 || Number.isFinite(v)&& Math.abs(v)<1e6)) continue;
    try{
      if(canvasMethods.has(name))ctx[name](...args);
      else if(canvasProps.has(name))ctx[name]=args[0];
    }catch{ /* Ignore malformed drawing commands without affecting HTML controls. */ }
  }
}
function setAttributes(el,attrs,svg,tag) {
  if (!Array.isArray(attrs)||attrs.length>80) throw Error("attributes");
  const keep=new Set();
  for(const pair of attrs) {
    if(!Array.isArray(pair)) continue;
    const [name,value]=pair;
    if(typeof name!=="string"||typeof value!=="string"||!/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(name))continue;
    const key=name.toLowerCase();
    if(!attributes.has(key)&&!/^aria-|^data-/.test(key)&& !(svg&&(graphics.has(key)||/^(?:stroke|fill)-/.test(key)))) continue;
    if(key==="type" && (tag!=="input"||!safeInput.test(value)))continue;
    if(tag==="canvas"&&["height","width"].includes(key)&&(!/^\d{1,4}$/.test(value)||Number(value)>2048)) continue;
    if((key==="style"||svg)&&unsafeStyle.test(value.replace(/url\(#[\w-]+\)/g,"")))continue;
    if(key==="autocomplete")continue;
    const attr=svg ? ({viewbox:"viewBox",preserveaspectratio:"preserveAspectRatio",gradientunits:"gradientUnits",gradienttransform:"gradientTransform",markerwidth:"markerWidth",markerheight:"markerHeight",refx:"refX",refy:"refY"}[key]??name):key;
    if(el.getAttribute(attr)!==value)el.setAttribute(attr,value);
    keep.add(attr);
  }
  if(controlTag.test(tag)){el.setAttribute("autocomplete","off");keep.add("autocomplete");}
  for(const attr of Array.from(el.attributes)) if(!keep.has(attr.name)) el.removeAttribute(attr.name);
}

// Patch by VM-issued identity, so a render during a drag doesn't replace the focused control.
function paint(parent,tree,ids,reverse,depth=0,vector=false) {
  if(!Array.isArray(tree)||depth>40||tree.length>3000)throw Error("tree");
  const doc=parent.ownerDocument;
  let cursor=parent.firstChild;
  for(const node of tree){
    let el;
    if(typeof node==="string"){
      el=cursor?.nodeType===3?cursor:doc.createTextNode(node);
      if(el.data!==node)el.data=node;
    } else {
      if(!node||!Number.isSafeInteger(node.id)||typeof node.tag!=="string"||ids.has(node.id)||ids.size>=2400)throw Error("node");
      const tag=node.tag.toLowerCase(),svg=vector||tag==="svg";
      if(!(svg?shapes:elements).has(tag))continue;
      el=cursor?.nodeType===1 && reverse.get(cursor)===node.id && cursor.localName.toLowerCase()===tag ? cursor :
        svg ? doc.createElementNS("http://www.w3.org/2000/svg",svgNames[tag]??tag) : doc.createElement(tag);
      ids.add(node.id);
      reverse.set(el,node.id);
      setAttributes(el,node.a,svg,tag);
      paint(el,node.children,ids,reverse,depth+1,svg);
      if(tag==="canvas") draw(el,node.drawings);
      if(tag==="input"){
        if(el.type==="checkbox"||el.type==="radio") el.checked=el.hasAttribute("checked");
        else if(el.hasAttribute("value")&&el.value!==el.getAttribute("value"))el.value=el.getAttribute("value");
      }
      if(tag==="select"){
        const opt=el.querySelector("option[selected]");
        if(opt && el.value!==opt.value)el.value=opt.value;
      }
    }
    if(el!==cursor)parent.insertBefore(el,cursor);
    cursor=el.nextSibling;
  }
  while(cursor){const next=cursor.nextSibling;cursor.remove();cursor=next;}
}

export function createPage(container,block,state,tables,callbacks){
  const frame=document.createElement("iframe");
  frame.setAttribute("sandbox","allow-same-origin");
  frame.referrerPolicy="no-referrer";
  frame.title=callbacks.title;
  frame.className="web-document";
  frame.style.height="84px";
  const reverse=new WeakMap();
  let worker, doc, dead=false, busy=false, timer, timeout, idle, visible=true, delay=0, ready=false;
  const queue=[];
  let lastWidth;
  const resize=new ResizeObserver(()=>{
    measure();
    const width=Math.max(240,frame.clientWidth);
    if(lastWidth!==width && worker && !block.pending){
      lastWidth=width;
      post({kind:"resize",width});
    }
  });
  const watch=new IntersectionObserver(entries=>{
    visible=!!entries[0]?.isIntersecting;
    if(visible){
      clearTimeout(idle);
      if(!worker && doc && !dead){try{start()}catch{fail();return;}}
      tick();
    } else {
      clearTimeout(timer);
      idle=setTimeout(()=>{worker?.terminate();worker=null;busy=false;clearTimeout(timeout);queue.length=0;},30000);
    }
  },{rootMargin:"240px"});
  const theme=new MutationObserver(setTheme);
  function setTheme(){
    if(doc)doc.documentElement.toggleAttribute("data-dark",getComputedStyle(document.documentElement).colorScheme==="dark");
  }
  function measure(){
    if(!doc||dead)return;
    const height=Math.ceil(Math.max(doc.body.offsetHeight,doc.body.scrollHeight))+5;
    frame.style.height=Math.min(1300,Math.max(36,height))+"px";
  }
  function destroy(){
    dead=true;clearTimeout(timer);clearTimeout(timeout);clearTimeout(idle);
    resize.disconnect();watch.disconnect();theme.disconnect();worker?.terminate();worker=null;
    frame.remove();
  }
  function fail(){
    if(dead)return;
    destroy();
    callbacks.error();
  }
  function tick(){
    clearTimeout(timer);
    if(visible&&worker&&delay&&!block.pending)timer=setTimeout(()=>post({kind:"timer"}),Math.min(60000,Math.max(40,delay)));
  }
  function post(message){
    if(!worker||dead)return;
    if(busy){
      if(message.kind==="timer")return;
      if(message.kind==="input"&&queue.at(-1)?.kind==="input"&&queue.at(-1).id===message.id)queue.pop();
      if(queue.length<24)queue.push(message);
      return;
    }
    busy=true;
    clearTimeout(timer);
    timeout=setTimeout(fail,message.kind==="start"?6000:1300);
    worker.postMessage(message);
  }
  function start(){
    if(dead||worker)return;
    const {selected,inputs,defaults}=callbacks.current();
    lastWidth=Math.max(240,frame.clientWidth);
    ready=false;
    worker=new Worker("/presentation/web-worker.js");
    worker.onerror=worker.onmessageerror=fail;
    worker.onmessage=({data})=>{
      clearTimeout(timeout);
      if(dead)return;
      if(data?.failed){fail();return;}
      busy=false;
      try{
        // Don't rewind a thumb or a text caret when there is a newer input.
        if(!queue.some(e=>e.kind==="input")){
          paint(doc.body,data.tree,new Set(),reverse);
          measure();
          if(!block.pending && !callbacks.readonly)callbacks.sync(data.values,ready);
        }
        ready=true;
        delay=Number(data.delay)||0;
        if(queue.length)post(queue.shift()); else tick();
      }catch{fail();}
    };
    post({kind:"start",js:block.pending?"":block.js,config:{html:block.html,keys:block.inputs,
      datasets:tables.map(({rows,fields})=>({fields,rows})),state:inputs??state, selected:selected??0,
      width:lastWidth,defaults,reduced:matchMedia("(prefers-reduced-motion: reduce)").matches}});
  }
  function relay(event){
    if(dead||block.pending||callbacks.readonly||!event.isTrusted)return;
    const target=event.target, id=reverse.get(target);
    if(!id)return;
    // A still-visible snapshot can receive a click while its offscreen VM is being restored.
    // Queue that event behind the start message instead of dropping the user's first input.
    if(!worker){try{start()}catch{fail();return;}}
    const message={kind:event.type,id};
    if(controlTag.test(target.localName)){
      message.value=target.type==="checkbox"||target.type==="radio"?target.checked:String(target.value).slice(0,120);
    }
    if(event.type==="keydown")message.key=event.key;
    if(event.type==="click")for(const key of ["clientX","clientY","offsetX","offsetY","button"])message[key]=event[key];
    post(message);
  }
  frame.addEventListener("load",()=>{
    if(dead || doc)return;
    doc=frame.contentDocument;
    const style=doc.createElement("style");
    style.textContent=css+"\n"+(unsafeStyle.test(block.css.replace(/url\(#[\w-]+\)/g,""))?"":block.css);
    doc.head.append(style);
    setTheme();
    theme.observe(document.documentElement,{attributes:true,attributeFilter:["class","data-theme","style"]});
    doc.body.inert=Boolean(block.pending||callbacks.readonly);
    for(const type of ["click","input","change","keydown"])doc.addEventListener(type,relay,true);
    resize.observe(doc.body);
    try{start()}catch{fail()}
  });
  frame.srcdoc=shell;
  container.append(frame);
  watch.observe(frame);
  return {destroy,pick:row=>post({kind:"pick",row})};
}
