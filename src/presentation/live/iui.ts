import { findClosingBrace, parse, prepare, type AttrValue, type ElementNode, type Expr, type Node } from "@open-intelligent-ui/core";
import { AppError } from "../../errors.js";
import type { AnalysisReview } from "../../agent/analysis-workflow.js";
import type { ViewIssue } from "../../agent/task-errors.js";
import { bindSource } from "./compiler.js";
import { readHeader, WEB_LIMIT, type WebSource } from "./answer-envelope.js";
import { chartTypes, validKey, validScalar, WEB_RESULT_LIMIT, type BoundFigure, type LiveBinding, type LiveProgram, type WebBlock } from "./protocol.js";

function check(ok: unknown, issue: ViewIssue = "unsupported"): asserts ok {
  if (!ok) throw new AppError("INVALID_INPUT", "Invalid Intelligent UI answer", { view_issue: issue });
}

// Open Intelligent UI has a broader application API. This read-only host exposes
// no tools, timers, navigation, storage, file inputs, raw CSS or remote resources.
const tags = new Set((
  "state derive box card row grid grid-item text title badge divider spacer list list-item icon " +
  "article section header footer div span strong b em i p small br h1 h2 h3 h4 h5 h6 details summary " +
  "ol ul li dl dt dd code pre kbd blockquote hr mark sub sup label output button progress meter " +
  "Slider SliderControl SliderIndicator SliderTrack SliderThumb SliderValue Switch SwitchThumb " +
  "Checkbox CheckboxIndicator Tabs TabsIndicator TabsList TabsPanel TabsTab " +
  "Toggle ToggleGroup ToggleGroupItem Button Separator " +
  "svg g path rect circle ellipse line polygon polyline tspan desc"
).split(" "));
const svgTags = new Set("svg g path rect circle ellipse line polygon polyline text tspan title desc".split(" "));
const svgAttrs = new Set(("viewBox preserveAspectRatio width height x y x1 x2 y1 y2 dx dy cx cy r rx ry points d transform " +
  "pathLength fill fill-rule fill-opacity stroke stroke-width stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset " +
  "stroke-opacity opacity text-anchor dominant-baseline font-size font-weight role aria-label aria-hidden").split(" "));
const dataTags = new Set(["Chart", "DataTable", "Metric"]);
const calls = new Set(("cell total add sub change adjust round abs floor ceil min max clamp num number currency percent compact " +
  "sqrt pow sin cos tan log exp trunc sign hypot log2 log10 cbrt").split(" "));

function literal(v: AttrValue): unknown {
  if (v.kind === "static") return v.value;
  if (v.kind !== "expr") return;
  if (v.expr.type === "Literal") return v.expr.value;
  if (v.expr.type === "Unary" && v.expr.op === "-" && v.expr.arg.type === "Literal" &&
      typeof v.expr.arg.value === "number") return -v.expr.arg.value;
}

// Walk the parser's AST. Do not evaluate a model expression on the server.
// In particular, a writable expression is allowed only inside an explicit UI event.
function expression(e: Expr, writes?: Set<string>, depth = 0): void {
  check(depth < 36, "complexity");
  const read = (arg: Expr) => expression(arg, undefined, depth + 1);
  switch (e.type) {
    case "Literal": check(e.value === null || typeof e.value === "string" || validScalar(e.value)); return;
    case "Ident": check(validKey(e.name)); return;
    case "Unary": check(e.op !== "await"); return read(e.arg);
    case "Binary": case "Logical": read(e.left); return read(e.right);
    case "Cond": read(e.test); read(e.then); return read(e.else);
    case "Call": {
      const c = e.callee;
      check(c.type === "Ident" ? calls.has(c.name) :
        c.type === "Member" && c.object.type === "Ident" && c.object.name === "Math" &&
        !c.computed && typeof c.property === "string" && calls.has(c.property));
      for (const a of e.args) { check(a.type !== "Spread"); read(a); }
      return;
    }
    case "Array":
      check(e.items.length <= 36, "complexity");
      for (const a of e.items) { check(a.type !== "Spread"); read(a); }
      return;
    case "Assign": case "Update": {
      const target = e.target;
      check(writes && target.type === "Ident" && validKey(target.name));
      writes.add(target.name);
      if (e.type === "Assign") read(e.value);
      return;
    }
    case "Block":
      check(writes && e.body.length <= 8);
      for (const child of e.body) expression(child, writes, depth + 1);
      return;
    default: check(false);
  }
}

function field(value: string, fields: string[]) {
  if (fields.includes(value)) return value;
  value = value.trim();
  if (fields.includes(value)) return value;
  const matches = fields.filter(f => f.toLowerCase() === value.toLowerCase());
  return matches.length === 1 ? matches[0] : undefined;
}

const chartKeys = new Map([
  ["xField","x"], ["yField","y"], ["xKey","x"], ["yKey","y"], ["chartType","type"], ["kind","type"],
  ["valueField","value"], ["valueKey","value"], ["zField","z"], ["zKey","z"], ["seriesField","series"],
]);
const chartAttrs = new Set(["type","dataset","x","y","value","z","series","title","row","aria-label"]);
// Presentation hints never enter the host options. Unknown semantic options
// (e.g. aggregation) fall back to the source instead of changing the meaning.
const chartHints = new Set((
  "legend showLegend color colors palette colorScale colorScheme minColor maxColor width height tooltip showTooltip " +
  "showLabels showValues showGrid xLabel yLabel xAxisLabel yAxisLabel xAxisName yAxisName valueLabel unit format smooth"
).split(" "));

function chartAttribute(key: string, value: AttrValue): unknown {
  if (value.kind === "expr" && value.expr.type === "Array" && (key === "y" || chartHints.has(key))) {
    check(value.expr.items.length <= 36, "complexity");
    return value.expr.items.map(item => {
      check(item.type === "Literal" && typeof item.value === "string");
      return item.value;
    });
  }
  const v = literal(value);
  check(v !== undefined);
  return v;
}

/** The renderer expects heatmap y=[vertical dimension, intensity]. Normalize
 * both provider conventions here and never choose between competing fields. */
function chartMeasures(attrs: Map<string, unknown>, fields: string[], heatmap: boolean) {
  const raw = attrs.get("y");
  const names: string[] = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : [];
  if (attrs.has("y") && !names.length) return;
  const y: string[] = [];
  for (const name of names) {
    const f = field(name,fields);
    if (!f) return;
    y.push(f);
  }
  for (const key of ["value","z"]) {
    if (!attrs.has(key)) continue;
    const v = attrs.get(key);
    const f = typeof v === "string" && field(v,fields);
    if (!f || (key === "z" && !heatmap)) return;
    const slot = heatmap ? 1 : 0;
    if (y.length === slot) y.push(f);
    else if (y.length !== slot + 1 || y[slot] !== f) return;
  }
  const measures = [...new Set(y)];
  if (!measures.length || measures.length > 8 || (heatmap && (y.length !== 2 || measures.length !== 2))) return;
  return measures;
}

function figure(node: ElementNode, bindings: LiveBinding[], local?: number): BoundFigure {
  check(node.children.every(n => n.type === "text" && !n.value.trim()));
  const attrs = new Map<string, unknown>();
  let invalid = false;
  for (const {name,value} of node.attrs) {
    const key = chartKeys.get(name) ?? name;
    const v = chartAttribute(key,value);
    if (chartHints.has(key)) continue;
    if (!chartAttrs.has(key)) {
      // Even on fallback, reject attempts to select another source, supply
      // raw rows/options or introduce executable content.
      check(validKey(key.replaceAll("-","_")) &&
        !/^(?:on|src|href|url|action|form|target|style|class|id$|slot|data|rows|source|result|query|options?|html|inner|outer|ref|hidden|dangerously)/i.test(key));
      invalid = true;
      continue;
    }
    if (attrs.has(key)) {
      check(key !== "dataset", "result_id");
      if (attrs.get(key) !== v) invalid = true;
    }
    attrs.set(key,v);
  }
  const raw = attrs.get("dataset");
  const dataset = !attrs.has("dataset") ? local ?? (bindings.length === 1 ? 0 : -1)
    : /^(?:0|[1-9]\d*)$/.test(String(raw)) ? Number(raw) : -1;
  const source = bindings[dataset];
  check(source, "result_id");
  const fields = source.fields;
  const title = String(attrs.get("title") ?? attrs.get("aria-label") ?? "").slice(0, 100);
  const table: BoundFigure = {kind:"table", dataset, title, x:fields[0]!, y:[]};
  const fail = (): BoundFigure => ({...table, title:"", fallback:"fields"});
  if (invalid) return fail();
  const type = String(attrs.get("type") ?? "").trim().toLowerCase();
  const kind = node.name === "DataTable" ? "table" : node.name === "Metric" ? "metric" :
    type === "column" ? "bar" : type === "doughnut" ? "donut" : type;
  if (kind === "table") return table;
  if (!chartTypes.some(t => t === kind)) return fail();
  const measures = chartMeasures(attrs,fields,kind === "heatmap");
  if (!measures) return fail();
  const series = attrs.has("series") ? field(String(attrs.get("series")),fields) : undefined;
  const choices = fields.filter(f => !measures.includes(f) && f !== series);
  const x = attrs.has("x") ? field(String(attrs.get("x")),fields)
    : kind === "metric" ? fields[0] : choices.length === 1 ? choices[0] : undefined;
  if (!x || (kind !== "metric" && measures.includes(x))) return fail();
  if (attrs.has("series") && (!series || series === x || measures.includes(series) ||
      !["bar","line","area"].includes(kind) || measures.length !== 1)) return fail();
  if (["pie","donut","funnel","scatter","metric"].includes(kind) && measures.length !== 1) return fail();
  const row = attrs.has("row") ? Number(attrs.get("row")) : undefined;
  if (row !== undefined && (kind !== "metric" || !Number.isInteger(row) || row < 0)) return fail();
  return {kind:kind as BoundFigure["kind"],dataset,title,x,y:measures,...(series && {series}),...(row !== undefined && {row})};
}

/** A source declaration is resolved before a chart is considered. A missing
 * index can never move a second same-shaped result under the first title. */
export function compileIui(parts: WebSource[], review?: AnalysisReview, preview = false,
    columns?: ReadonlyMap<string, readonly string[]>, dataOnly = false): LiveProgram {
  check(!dataOnly || (!preview && parts.length > 0 && parts.length <= 6 &&
    parts.reduce((n,p) => n + Buffer.byteLength(p.source),0) <= WEB_LIMIT), "complexity");
  const bindings: LiveBinding[] = [], web: WebBlock[] = [];
  const states: LiveProgram["states"] = {};
  const controls: NonNullable<LiveProgram["controls"]> = {};
  let count = 0, plots = 0;
  for (const [i,part] of parts.entries()) {
    check(part.iui && (preview || part.closed) && part.source, "missing");
    let raw = part.source, local: number | undefined;
    if (readHeader(raw)) {
      const parsed = bindSource(raw, review, columns, WEB_RESULT_LIMIT);
      raw = parsed.source;
      for (const b of [parsed.binding!, ...parsed.additional]) {
        const prior = bindings.find(item => item.id === b.id);
        if (prior) check(JSON.stringify(prior.fields) === JSON.stringify(b.fields), "header_conflict");
        else bindings.push(b);
      }
      check(bindings.length <= WEB_RESULT_LIMIT, "header");
      if (!parsed.additional.length) local = bindings.findIndex(b => b.id === parsed.binding!.id);
    }
    check(!review || bindings.length, "header");
    const pending = !part.closed;
    const block: WebBlock = {at:part.at, html:"", css:"", js:"", inputs:{}, figures:[], ...(pending && {pending})};
    raw = prepare(raw).text;
    const doc = parse(raw, {streaming:pending});
    check(dataOnly || !doc.diagnostics.some(d => d.code === "blocked-tag"));
    const writes = new Set<string>();
    const replacements: {start:number; end:number; text:string}[] = [];
    const visit = (nodes: Node[], depth: number, conditional = false, repeats = 1) => {
      check(depth <= 26, "complexity");
      for (const node of nodes) {
        count += repeats;
        check(count <= 1600, "complexity");
        // A recovery rebuilds a fresh document exclusively from trusted slots.
        // Never carry over a model-authored wrapper, handler or state, or move
        // a chart out of a branch, loop, SVG or a user-supplied custom control.
        if (dataOnly) {
          if (node.type !== "element" || node.svg) continue;
          if (!dataTags.has(node.name)) {
            if (/^(card|box|row|grid|grid-item|div|section|article|header|footer)$/.test(node.name))
              visit(node.children, depth+1);
            continue;
          }
        }
        if (node.type === "text") continue;
        if (node.type === "expr") { expression(node.expr); continue; }
        if (node.type === "if") {
          for (const branch of node.branches) {
            if (branch.test) expression(branch.test);
            visit(branch.children, depth+1, true, repeats);
          }
          continue;
        }
        if (node.type === "each") {
          check(node.list.type === "Array" && !node.key && repeats === 1 && node.pattern.type === "Ident");
          expression(node.list);
          visit(node.children,depth+1,true,Math.max(1,node.list.items.length));
          if (node.empty) visit(node.empty,depth+1,true);
          continue;
        }
        check(node.type === "element");
        if (dataTags.has(node.name)) {
          check(!conditional && !node.svg && ++plots <= 8, "complexity");
          const end = endOfFigure(raw,node);
          // The upstream parser can omit a malformed attribute. In particular
          // do not let a broken dataset expression select the default result.
          check(!doc.diagnostics.some(d => d.code === "bad-expression" && d.pos >= node.pos && d.pos < end), "result_id");
          let f: BoundFigure;
          try {
            f = figure(node,bindings,local);
          } catch (err) {
            if (!dataOnly || !(err instanceof AppError) || err.details?.view_issue !== "unsupported") throw err;
            // Preserve the exact dataset selector. Never reinterpret an
            // alternate source selector as the first permitted dataset.
            check(!node.attrs.some(a => /^(?:data|source|result|query)/i.test(a.name) && a.name !== "dataset"), "result_id");
            f = figure({ ...node, name:"DataTable", attrs:node.attrs.filter(a=>a.name==="dataset"), children:[] },bindings,local);
            f.fallback = "fields";
          }
          const slot = block.figures.push(f)-1;
          replacements.push({start:node.pos,end,text:`<ResultView slot="${slot}"/>`});
          continue;
        }
        check(tags.has(node.name) && (!node.svg || svgTags.has(node.name)));
        for (const {name,value} of node.attrs) {
          if (node.svg) check(svgAttrs.has(name));
          if (node.name === "state" || node.name === "derive") {
            check(!conditional && validKey(name) && !["selected","persist","key"].includes(name), "state");
            if (node.name === "state") {
              const v = literal(value), key = "i" + i + "_" + name;
              check(validKey(key) && validScalar(v) && !Object.hasOwn(states,key), "state");
              states[key] = v;
              block.inputs[name] = key;
              controls[key] = {label:name};
              continue;
            }
          } else {
            check(/^(?:[\w-]+|(?:bind|on):[\w-]+)$/.test(name) && validKey(name.replaceAll(/[-:]/g,"_")) &&
              !/^(?:on(?!:)|src|href|url|action|form|target|style|class|id$|slot|popover|name$|data-|auto|is$|as$|html|inner|outer|ref$|contenteditable|hidden$|dangerously)/i.test(name));
            if (node.svg && /^(fill|stroke)$/i.test(name))
              check(value.kind === "static" && /^#[a-f0-9]{3,8}$|^[a-z]+$/i.test(String(value.value)));
            if (name.startsWith("bind:")) {
              check(/^bind:(value|checked|pressed)$/.test(name) && value.kind==="expr" && value.expr.type==="Ident");
              writes.add(value.expr.name);
            }
          }
          if (name.startsWith("on:")) check(/^on:(click|change|input)$/.test(name) && value.kind==="expr");
          if (value.kind==="expr") expression(value.expr, name.startsWith("on:") ? writes : undefined);
          if (value.kind==="template") for (const p of value.parts) if (typeof p !== "string") expression(p);
        }
        visit(node.children,depth+1,conditional,repeats);
      }
    };
    visit(doc.children,0);
    check([...writes].every(name => Object.hasOwn(block.inputs,name)), "state");
    // No custom program survives a parse error. Independently parsed data views
    // remain usable, with no partial event handlers or executable text attached.
    if (dataOnly) {
      block.iui = replacements.map(r=>r.text).join("\n");
      if (block.iui) web.push(block);
      continue;
    }
    if (doc.diagnostics.length && !pending) {
      check(replacements.length && doc.diagnostics.every(d => d.code === "bad-expression" || d.code === "unclosed-element"), "syntax");
      block.iui = replacements.map(r=>r.text).join("\n");
    } else {
      for (const r of replacements.reverse()) raw = raw.slice(0,r.start) + r.text + raw.slice(r.end);
      block.iui = raw;
    }
    check(!!block.iui && (pending || block.figures.length || doc.children.some(n =>
      n.type === "element" && !["state","derive"].includes(n.name) || n.type === "text" && n.value.trim())), "missing");
    web.push(block);
  }
  if (dataOnly) {
    check(bindings.length, "header");
    if (!plots) {
      check(bindings.length === 1, "result_id");
      web.push({at:parts[0]!.at,html:"",css:"",js:"",inputs:{},iui:'<ResultView slot="0"/>',
        figures:[{kind:"table",dataset:0,title:"",x:bindings[0]!.fields[0]!,y:[],fallback:"missing"}]});
    }
  }
  if (bindings.length) states.selected=0;
  check(Object.keys(states).length <= 16, "state");
  return {version:1,program:"",web,states,controls,...(bindings.length && {binding:bindings[0]}),
    ...(bindings.length > 1 && {additional:bindings.slice(1)})};
}

// Offsets come from the same parser as the renderer. Consume only an empty
// literal data tag, respecting quoted titles containing a ">".
function endOfFigure(source: string, node: ElementNode) {
  let quote = "";
  for (let i = node.pos + 1; i < source.length; i++) {
    const ch = source[i]!;
    if (quote) {
      if (ch === "\\" && source[i+1] === quote) i++;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === "{") {
      i = findClosingBrace(source,i);
      check(i !== -1, "syntax");
      continue;
    }
    if (ch === "'" || ch === '"') quote = ch;
    if (ch !== ">") continue;
    if (source[i-1] === "/") return i+1;
    const close = /^\s*<\/(\w+)\s*>/.exec(source.slice(i+1));
    check(close?.[1] === node.name);
    return i+1+close[0].length;
  }
  throw new AppError("INVALID_INPUT","Missing chart terminator",{view_issue:"syntax"});
}
