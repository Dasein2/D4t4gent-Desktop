import { html, nothing, svg } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { draw } from "./vector.js";
import "./table.js";
import { calendarSeries, captions } from "./series.js";
import { isoCalendar } from "../../../src/presentation/trend-model.ts";

const text = (v, fallback = "") => ["string", "number", "boolean"].includes(typeof v) ? String(v).slice(0, 1800) : fallback;
const list = x => Array.isArray(x) ? x.slice(0, 500) : [];
const number = (v, fallback = 0) => Number.isFinite(Number(text(v,"NaN"))) ? Number(text(v)) : fallback;
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const handler = v => (Number.isInteger(v) && v >= 0 && v < 2048) || (typeof v === "string" && v.length <= 2048);
function readable(value, digits) {
  const s = text(value, "—");
  if (!/^-?\d{1,96}(\.\d{1,36})?$/.test(s)) return s;
  const [whole, fraction] = s.split(".");
  if (Number.isInteger(digits) && digits >= 0 && digits <= 10) {
    const trimmed = (fraction || "").padEnd(digits + 1, "0");
    const amount = (BigInt(whole.replace("-","") + trimmed.slice(0, digits)) + BigInt(trimmed[digits] >= "5" ? 1 : 0)).toString().padStart(digits + 1, "0");
    return (whole.startsWith("-") && BigInt(amount) ? "-" : "") + readable(digits ? amount.slice(0, -digits) + "." + amount.slice(-digits) : amount);
  }
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (fraction ? "." + fraction : "");
}

function plot(p, pick, lines, selectable, incomplete) {
  const labels = list(p.labels), values = list(p.values);
  const points = values.map(v => v === null || v === "" ? NaN : number(v, NaN));
  const numeric = points.filter(Number.isFinite);
  if (!numeric.length) return html`<span class="iu-note">暂无可绘制的数据</span>`;
  const selected = clamp(Math.round(number(p.value ?? p.selected)), 0, points.length-1);
  const lo = Math.min(...numeric), hi = Math.max(...numeric);
  const label = i => text(labels[i], String(i+1)) + (incomplete?.has(labels[i]) ? "（不完整）" : "");
  const amount = i => readable(values[i], p.digits) + text(p.unit);
  const title = text(p.label ?? p.title);
  if (!lines && points.length <= 16) {
    const min = Math.min(lo, 0), extent = Math.max(hi, 0) - min || 1;
    const width = n => 100 * Math.abs(n) / extent;
    return html`<div class="iu-fields" role="group" aria-label=${title || "分组对比"}>
      ${title ? html`<span class="iu-label">${title}</span>` : nothing}
      ${points.map((n, i) => {
        const value = Number.isFinite(n) ? n : 0;
        const stats = html`<span>${label(i)}</span>
          <span class="iu-track"><span class="iu-fill" style=${"width:"+width(value)+"%;margin-left:"+width(Math.min(0,value)-min)+"%"}></span></span>
          <span class="iu-val">${amount(i)}</span>`;
        return selectable ? html`<button type="button" class="iu-rank" ?disabled=${!pick} aria-pressed=${selected===i} @click=${()=>pick?.(i)}>${stats}</button>`
          : html`<div class="iu-rank">${stats}</div>`;
      })}
    </div>`;
  }
  const min = lines ? lo : Math.min(0, lo), max = lines ? hi : Math.max(0, hi);
  const dates=labels.map(value=>Date.parse(isoCalendar(value)??""));
  const time=lines && points.length>1 && dates.length===points.length &&
    dates.every((v,i)=>Number.isFinite(v)&&(!i||v>dates[i-1]));
  const steps=time ? dates.slice(1).map((v,i)=>v-dates[i]) : [];
  const daily=steps.includes(86400000);
  const joined=i=>i && Number.isFinite(points[i-1]) && (!daily || steps[i-1]===86400000);
  const scale=new Intl.NumberFormat("zh-CN",{maximumSignificantDigits:5,notation:Math.max(Math.abs(lo),Math.abs(hi))>=100000?"compact":"standard"});
  const ticks=max===min?[min]:[max,max*.75+min*.25,(min+max)/2,min*.75+max*.25,min];
  const marks=ticks.map(v=>scale.format(v));
  if (new Set(marks).size<marks.length) ticks.forEach((v,i)=>{marks[i]=String(v);});
  const left=Math.min(136,Math.max(48,Math.max(...marks.map(v=>v.length))*7.5+14)),width=550-left;
  const x = i => left + width * (points.length === 1 ? .5 : time ? (dates[i]-dates[0])/(dates.at(-1)-dates[0]):i/(points.length-1));
  const y = n => max === min ? 80 : 147 - 134 * ((n-min)/(max-min));
  const d = points.map((v,i) => Number.isFinite(v) ? (joined(i) ? "L" : "M") + x(i) + " " + y(v) : "").join(" ");
  const positions = points.map((_,i)=>x(i));
  const pointAt = event => {
    const rect = event.currentTarget.getBoundingClientRect();
    const click=(event.clientX-rect.left)*560/rect.width;
    let a=0,b=positions.length-1;
    while(b-a>1) {
      const middle=(a+b)>>1;
      if(positions[middle]<click) a=middle;
      else b=middle;
    }
    return Math.abs(positions[a]-click)<=Math.abs(positions[b]-click)?a:b;
  };
  let hovered;
  const leave = event => {
    const chart=event.currentTarget;
    chart.parentElement.querySelector(".iu-tooltip").hidden=true;
    chart.querySelector(".iu-guide").setAttribute("visibility","hidden");
    hovered=undefined;
  };
  const hover = event => {
    const index=pointAt(event);
    if(index===hovered)return;
    hovered=index;
    const chart=event.currentTarget, tip=chart.parentElement.querySelector(".iu-tooltip");
    const guide=chart.querySelector(".iu-guide"), dot=guide.querySelector("circle");
    guide.setAttribute("transform","translate("+positions[index]+" 0)");
    guide.setAttribute("visibility","visible");
    dot.setAttribute("visibility",Number.isFinite(points[index])?"inherit":"hidden");
    if(Number.isFinite(points[index])) dot.setAttribute("cy",String(y(points[index])));
    tip.textContent=label(index)+" · "+amount(index);
    tip.style.left=clamp(positions[index]/5.6,20,80)+"%";
    tip.hidden=false;
  };
  const keyDown = event => {
    if (!pick) return;
    const next = {ArrowLeft:selected-1,ArrowRight:selected+1,Home:0,End:points.length-1}[event.key];
    if (typeof next !== "number") return;
    event.preventDefault();
    leave(event);
    pick(clamp(next,0,points.length-1));
  };
  return html`<div class="iu-fields">
    <div class="iu-between"><span class="iu-label">${title}</span>
      <span class="iu-readout" aria-live="polite">${label(selected)}　<strong>${amount(selected)}</strong></span></div>
    <div class="iu-plot-area">
    <svg class="iu-line" viewBox="0 0 560 160" role=${pick ? "slider" : "img"} aria-label=${title || "数据序列"}
      tabindex=${pick?0:nothing} aria-valuemin=${pick?0:nothing} aria-valuemax=${pick?points.length-1:nothing}
      aria-valuenow=${pick?selected:nothing} aria-valuetext=${pick?label(selected)+" "+amount(selected):nothing}
      @click=${event=>pick?.(pointAt(event))} @keydown=${keyDown} @pointermove=${hover}
      @pointerleave=${leave} @pointercancel=${leave}>
      ${ticks.map((t,i)=>svg`<line x1=${left} x2="551" y1=${y(t)} y2=${y(t)} stroke="var(--edge)" stroke-dasharray="3 4"/>
        <text x=${left-8} y=${y(t)+4} font-size="12" text-anchor="end" fill="var(--iu-muted)">${marks[i]}</text>`)}
      ${min<0&&max>0?svg`<line x1=${left} x2="551" y1=${y(0)} y2=${y(0)} stroke="var(--iu-muted)"/>`:nothing}
      ${lines ? svg`<g class="iu-trend"><path d=${d} stroke="var(--accent)" stroke-width="2.7" fill="none" stroke-linejoin="round"/>
        ${points.map((v,i)=>Number.isFinite(v) && (points.length<=32||!joined(i)&&(!joined(i+1)||!Number.isFinite(points[i+1]))) ? svg`<circle cx=${x(i)} cy=${y(v)} r="2.6" fill="var(--accent)"/>` : nothing)}</g>`
        : points.map((v,i)=>Number.isFinite(v) ? svg`<line x1=${x(i)} x2=${x(i)} y1=${y(0)} y2=${y(v)}
            stroke=${i===selected?"var(--accent)":"var(--iu-muted)"} stroke-width=${Math.max(0.65, 380 / points.length)}/>` : nothing)}
      <line x1=${x(selected)} x2=${x(selected)} y1="6" y2="154" stroke="var(--link)" stroke-dasharray="4 3"/>
      ${Number.isFinite(points[selected]) ? svg`<g class="iu-selected-point" transform=${"translate("+positions[selected]+" "+y(points[selected])+")"}>
        <circle r="10" fill="var(--link)" opacity=".15"/><circle r="5.5" stroke="var(--panel)" stroke-width="2" fill="var(--link)"/></g>` : nothing}
      <g class="iu-guide" visibility="hidden" pointer-events="none" aria-hidden="true">
        <line y1="6" y2="154" stroke="var(--link)" opacity=".55"/><circle r="4.5" fill="var(--panel)" stroke="var(--link)" stroke-width="2"/>
      </g>
    </svg>
    <span class="iu-tooltip" aria-hidden="true" hidden></span>
    </div>
    ${pick && points.length>1 ? html`<input type="range" style=${"width:"+(width/5.6)+"%;margin-left:"+(left/5.6)+"%"} aria-label=${title || "选择数据点"} aria-valuetext=${label(selected)+" "+amount(selected)}
      min="0" max=${points.length-1} step="1" .value=${String(selected)} @input=${e=>pick(e.currentTarget.valueAsNumber,true)} />` : nothing}
    <div class="iu-between iu-note" style=${"margin-left:"+(left/5.6)+"%"}><span>${label(0)}</span><span>${label(points.length-1)}</span></div>
    ${numeric.length<points.length||daily&&steps.some(v=>v>86400000)?html`<span class="iu-note">缺少观测的区间已断开，空值不计作零。</span>`:nothing}
  </div>`;
}

function table(p,binding,openRef,names,selectedRow) {
  const rows = list(p.rows), headers = list(p.headers);
  const cols = Math.min(16, Math.max(headers.length, ...rows.map(row=>list(row).length)));
  if (!cols) return nothing;
  return html`<d4-live-table .headers=${headers.slice(0,cols)} .rows=${rows.map(row=>list(row).slice(0,cols))}
    .names=${names} .selectedRow=${selectedRow}
    .binding=${binding} .inspect=${openRef} .caption=${text(p.label,"数据表")}></d4-live-table>`;
}

/** All markup, handlers and CSS here are host-owned. No spread, unsafeHTML, URL or HTML property sinks. */
export function paintTree(tree, { dispatch, binding, tables = binding ? [binding] : [], openRef, readonly = false, limits }) {
  const captionsByTable = tables.map((table,i) => captions(tree,table,i));
  // Resolve before rendering. A table may precede its chart. Multiple charts have no single selection.
  const plots = [];
  function findPlots(node) {
    if (!node?.props) return;
    if (["bars","chart","linechart"].includes(node.tag)) plots.push(node);
    node.children.forEach(findPlots);
  }
  if (binding) findPlots(tree);
  const seriesByNode = new Map();
  let selectedRow, selectedDataset;
  for (const node of plots.slice(0,3)) {
    const p = node.props;
    const series = calendarSeries(p,tables[p.dataset ?? 0],limits);
    if (!series) continue;
    const selected = clamp(Math.round(number(p.value ?? p.selected)),0,series.dates.length-1);
    if (plots.length === 1 && (p.value ?? p.selected) !== undefined) { selectedRow = selected; selectedDataset = p.dataset ?? 0; }
    seriesByNode.set(node,{...series,selected});
  }
  function render(node) {
    if (typeof node !== "object" || !node) return text(node);
    const { tag, props: p, children } = node;
    const dataset = p.dataset ?? 0;
    const binding = tables[dataset];
    const names = captionsByTable[dataset] ?? new Map();
    const focus = selectedDataset === dataset ? selectedRow : undefined;
    const action = p.onChange ?? p.onInput ?? p.onSelect;
    const pick = !readonly && !p.disabled && handler(action) ? (value, merge=false) => dispatch(action,value,merge) : undefined;
    const label = text(p.label ?? p.title);
    const unit = text(p.unit);
    const body = () => {
      const keys = children.map((c,i) => c?.props?.key === undefined ? i : text(c.props.key));
      return new Set(keys).size === keys.length ? repeat(children, (_,i)=>keys[i], render) : children.map(render);
    };
    switch (tag) {
      case "fragment": return body();
      case "box": case "group": case "column": case "section": case "stack": case "row": case "grid": case "card":
        return html`<div class=${"iu-container iu-"+tag} style=${"--iu-gap:"+clamp(number(p.gap,12),0,32)+"px;--iu-cols:"+clamp(Math.round(number(p.columns,2)),1,4)}>
          ${label ? html`<h3>${label}</h3>` : nothing}${body()}</div>`;
      case "heading": case "title": return html`<h3>${body()}</h3>`;
      case "text": case "label": return html`<span class="iu-text">${body()}</span>`;
      case "strong": return html`<strong>${body()}</strong>`;
      case "note": return html`<span class="iu-note">${body()}</span>`;
      case "badge": return html`<span class="iu-badge">${body()}</span>`;
      case "divider": return html`<hr>`;
      case "details": return html`<details><summary>${label||"查看详情"}</summary><div class="iu-container">${body()}</div></details>`;
      case "button": return html`<button class="iu-btn" type="button" ?disabled=${readonly || !handler(p.onClick) || Boolean(p.disabled)}
        aria-pressed=${p.active===true||p.selected===true} @click=${()=>dispatch(p.onClick,true)}>${label || body()}</button>`;
      case "slider": {
        const min = number(p.min), max = Math.max(min,number(p.max,100)), value = clamp(number(p.value),min,max);
        const step = Math.max(1e-6,number(p.step,1));
        // A tick always spans an integer number of steps, even for a fractional range.
        // One CSS gradient bounds the work independently of the number of possible values.
        const count = (max-min)/step;
        const spacing = count>=1 && Number.isFinite(count) ? 100*Math.ceil(count/32)/count : 0;
        return html`<label class="iu-fields iu-slider"><span class="iu-between"><span>${label||"调整参数"}</span><output>${readable(value)}${unit}</output></span>
          <span class="iu-ruler" style=${spacing?"--iu-tick:"+spacing+"%":nothing}>
            <input type="range" min=${min} max=${max} step=${step} .value=${String(value)}
              ?disabled=${!pick} aria-label=${label||"调整参数"} aria-valuetext=${String(value)+unit} @input=${e=>pick?.(e.currentTarget.valueAsNumber,true)}>
          </span></label>`;
      }
      case "toggle": case "checkbox":
        return html`<label class="iu-switch"><input type="checkbox" ?disabled=${!pick} .checked=${Boolean(p.checked ?? p.value)}
          @change=${e=>pick?.(e.currentTarget.checked)}>${label || body()}</label>`;
      case "input": case "number": {
        const isNum = tag === "number" || p.type === "number" || typeof p.value === "number";
        return html`<label class="iu-fields">${label || (isNum ? "数值" : "筛选")}${unit}
          <input type=${isNum?"number":"text"} autocomplete="off" maxlength="120" .value=${text(p.value)} ?disabled=${!pick}
            placeholder=${isNum?"":"仅输入筛选条件，请勿填写隐私信息"}
            @input=${e=>{const el=e.currentTarget; if(!isNum||Number.isFinite(el.valueAsNumber))pick?.(isNum?el.valueAsNumber:el.value,true);}}></label>`;
      }
      case "tabs": case "choice": case "select": {
        const options = list(p.options ?? p.labels).map((item,i)=>({label:text(item?.label ?? item), value:item?.value ?? (typeof p.value==="number" ? i : item)}));
        const active = options.findIndex(item=>item.value===p.value);
        if (options.length>9 || tag==="select") return html`<label class="iu-fields">${label||"选择"}
          <select data-db-native ?disabled=${!pick} @change=${e=>pick?.(options[e.currentTarget.selectedIndex].value)}>
            ${options.map((o,i)=>html`<option .selected=${i===active}>${o.label}</option>`)}
          </select></label>`;
        return html`<div class="iu-options" role="group" aria-label=${label||"选择"}>${label?html`<span class="iu-label">${label}</span>`:nothing}
          ${options.map((item,i)=>html`<button type="button" class="iu-btn" aria-pressed=${i===active} ?disabled=${!pick} @click=${()=>pick?.(item.value)}>${item.label}</button>`)}</div>`;
      }
      case "source": case "cell": {
        if (!binding) return nothing;
        const i=number(p.row, -1), j=binding.fields.indexOf(p.field);
        if (!Number.isInteger(i) || !binding.rows[i] || j < 0) return nothing;
        const caption = label||p.field;
        const short = i === focus && names.get(p.field);
        const amount = readable(binding.rows[i][j])+unit;
        return html`<button type="button" class="iu-cell" aria-label=${caption+"，"+amount+"，查看原始证据"} @click=${()=>openRef(binding.id+"#row="+i+"&col="+binding.columns[j],"",caption)}>
          <span>${short || caption} ↗</span><strong>${amount}</strong></button>`;
      }
      case "metric": case "value":
        return html`<div class="iu-metric"><span>${label||"当前读数"}</span>
          <strong aria-live="polite">${p.value === undefined ? body() : readable(p.value,p.digits)}${unit}</strong>
          ${p.hint ? html`<span>${text(p.hint)}</span>` : nothing}</div>`;
      case "progress": return html`<label class="iu-fields">${label}<progress max=${Math.max(1,number(p.max,100))} value=${number(p.value)}></progress></label>`;
      case "bars": case "chart": case "linechart": {
        const line = tag === "linechart" || (tag === "chart" && (p.type === "line" || p.kind === "line"));
        const series = seriesByNode.get(node);
        const props = series ? { ...p, label: label || names.get(series.measure) || series.measure, labels:series.dates } : p;
        return plot(props, pick, line, handler(action), series?.incomplete);
      }
      case "table": return table(p,binding,openRef,names,focus);
      case "svg": return draw(node, readonly ? undefined : dispatch);
      default: return nothing;
    }
  }
  return render(tree);
}
