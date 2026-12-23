import { compileIui } from "./iui.js";
import { parse } from "@babel/parser";
import { parseFragment, serialize, type DefaultTreeAdapterMap } from "parse5";
import type { AnalysisReview } from "../../agent/analysis-workflow.js";
import type { ViewIssue } from "../../agent/task-errors.js";
import { AppError } from "../../errors.js";
import { bindSource } from "./compiler.js";
import { readHeader, WEB_LIMIT, type WebSource } from "./answer-envelope.js";
import { chartTypes, validScalar, WEB_RESULT_LIMIT, type BoundFigure, type LiveBinding, type LiveProgram, type WebBlock } from "./protocol.js";
import type { Binding } from "../bindings.js";

type Element = DefaultTreeAdapterMap["element"];
function check(value: unknown, issue: ViewIssue = "program"): asserts value {
  if (!value) throw new AppError("INVALID_INPUT", "Invalid interactive answer", { view_issue: issue });
}
function figure(attrs: Record<string, string>, bindings: LiveBinding[], localTable: number): BoundFigure {
  const raw = attrs["data-dataset"];
  const dataset = raw === undefined ? (attrs["data-chart"] === "table" ? localTable : 0)
    : /^(0|[1-9]\d*)$/.test(raw) ? Number(raw) : -1;
  const source = bindings[dataset];
  check(Number.isInteger(dataset) && source, "binding");
  const kind = attrs["data-chart"] as BoundFigure["kind"];
  check(chartTypes.includes(kind), "unsupported");
  const x = attrs["data-x"] ?? source.fields[0]!;
  const y = (attrs["data-y"] ?? "").split(",").map(v => v.trim()).filter(Boolean);
  check(source.fields.includes(x) && y.every(f => source.fields.includes(f)) &&
    new Set(y).size === y.length && y.length <= 8, "fields");
  if (kind !== "table") check(y.length && (kind === "metric" || !y.includes(x)), "fields");
  if (["pie","donut","funnel","metric","scatter"].includes(kind)) check(y.length === 1, "fields");
  if (kind === "heatmap") check(y.length === 2, "fields");
  const row = attrs["data-row"] === undefined ? undefined : Number(attrs["data-row"]);
  check(row === undefined || (kind === "metric" && Number.isInteger(row) && row >= 0), "fields");
  // A trusted chart accepts field references, never literal series, scripts or an options object.
  check(Object.keys(attrs).every(key => ["data-chart","data-dataset","data-x","data-y","data-title","data-row","aria-label","id","class"].includes(key)), "unsupported");
  return { kind, dataset, x, y, title: (attrs["data-title"] || attrs["aria-label"] || "").slice(0, 100), row };
}

/** An older provider may still emit a plain heading or empty figure tags.
 * Route these through the current data compiler. Never translate HTML scripts,
 * interpolated content or stored snapshots into instructions for the renderer. */
export function normalizeGeneratedWeb(parts?: WebSource[]): WebSource[] | undefined {
  if (parts?.length !== 1 || parts[0]!.iui || !parts[0]!.closed) return parts;
  const part = parts[0]!;
  const match = /^((?:data[ \t]+[^\n]+\n)+)?([\s\S]+)$/.exec(part.source);
  if (!match || !/^\s*<(?:figure|h[1-6]|title)\b/i.test(match[2]!)) return parts;
  let malformed = false;
  const root = parseFragment(match[2]!, {onParseError: () => { malformed = true; }});
  if (malformed) return parts;
  const nodes: string[] = [];
  for (const el of root.childNodes) {
    if ("value" in el && !el.value.trim()) continue;
    if (!("tagName" in el)) return parts;
    if (/^(?:h[1-6]|title)$/.test(el.tagName) && !el.attrs.length && el.childNodes.length === 1) {
      const text = el.childNodes[0]!;
      if (!("value" in text) || /[<>{}&]/.test(text.value)) return parts;
      nodes.push("<title>" + text.value + "</title>");
      continue;
    }
    if (el.tagName !== "figure" || el.childNodes.length || !el.attrs.some(a => a.name === "data-chart")) return parts;
    const attrs: string[] = [];
    for (const {name, value} of el.attrs) {
      if (!/^(?:data-(?:chart|x|y|title|dataset|row|series)|aria-label)$/.test(name) || /[<>{}&"\r\n]/.test(value))
        return parts;
      const key = name === "data-chart" ? "type" : name.replace(/^data-/, "");
      attrs.push(key + '="' + value + '"');
    }
    nodes.push("<Chart " + attrs.join(" ") + "/>");
  }
  return nodes.length ? [{...part, iui:true, source:(match[1] ?? "") + nodes.join("\n")}] : parts;
}

/** Parse, never execute. Scripts and styles are extracted independently. Every generated DOM
 * mutation is filtered again by the client, even when the original markup was harmless. */
export function compileWeb(parts: WebSource[], review?: AnalysisReview, preview = false,
  columns?: ReadonlyMap<string, readonly string[]>): LiveProgram {
  check(parts.length && parts.length <= 6 && parts.reduce((n,p)=> n + Buffer.byteLength(p.source),0) <= WEB_LIMIT, "complexity");
  if (parts.some(p => p.iui)) return compileIui(parts,review,preview,columns);
  const bindings: LiveBinding[] = [], web: WebBlock[] = [];
  const states: LiveProgram["states"] = {};
  const controls: NonNullable<LiveProgram["controls"]> = {};
  let total = 0, plots = 0;
  for (const [i, part] of parts.entries()) {
    check((preview || part.closed) && part.source, "missing");
    let raw = part.source;
    let localTable: number | undefined;
    if (readHeader(raw)) {
      const parsed = bindSource(raw, review, columns, WEB_RESULT_LIMIT);
      raw = parsed.source;
      for (const b of [parsed.binding!, ...parsed.additional]) {
        const prior = bindings.find(item => item.id === b.id);
        if (prior) check(JSON.stringify(prior.fields) === JSON.stringify(b.fields), "header_conflict");
        else bindings.push(b);
      }
      check(bindings.length <= WEB_RESULT_LIMIT, "header");
      // Some replies declare one source next to each table instead of sharing a preamble.
      if (!parsed.additional.length) localTable = bindings.findIndex(b => b.id === parsed.binding!.id);
    }
    check(!review || bindings.length, "header");
    check(raw.startsWith("<"), "syntax");
    const pending = !part.closed;
    if (pending) raw = raw.replace(/<[^>]*$/, "");
    const root = parseFragment(raw, { sourceCodeLocationInfo: true });
    const block: WebBlock = { at: part.at, html: "", css: "", js: "", figures: [], inputs: {}, ...(pending && { pending }) };
    const visit = (parent: typeof root | Element, depth: number) => {
      check(depth <= 44, "complexity");
      parent.childNodes = parent.childNodes.filter(node => {
        check(++total < 3600, "complexity");
        if (!("tagName" in node)) return node.nodeName !== "#comment";
        const tag = node.tagName.toLowerCase();
        const attrs = Object.fromEntries(node.attrs.map(a => [a.name.toLowerCase(),a.value]));
        check(!/^(iframe|frame|object|embed|audio|video|img|image|source|link|base|meta|template|foreignobject|portal|form|use|animate|set)$/.test(tag), "unsupported");
        check(!node.attrs.some(a => /^(on|src|href|action|formaction|target|ping|poster|autofocus|contenteditable)/i.test(a.name)), "unsupported");
        if (tag === "script" || tag === "style") {
          if (!node.sourceCodeLocation?.endTag) {
            check(pending, "syntax");
            return false;
          }
          const code = node.childNodes.map(child => "value" in child ? child.value : "").join("");
          if (tag === "style") {
            check(!/@import|url\s*\(|@font-face/i.test(code), "unsupported");
            block.css += code + "\n";
          } else if (!pending) {
            check(!attrs.type || attrs.type === "text/javascript", "unsupported");
            block.js += code + "\n";
          }
          return false;
        }
        if (attrs["data-chart"] !== undefined) {
          check(tag === "figure" && ++plots <= 8 && !node.childNodes.some(n => !("value" in n) || n.value.trim()), "unsupported");
          block.figures.push(figure(attrs,bindings,localTable ?? (bindings.length === 1 ? 0 : -1)));
          return false;
        }
        if (tag === "input" || tag === "select" || tag === "textarea") {
          const type = (attrs.type ?? "text").toLowerCase();
          check(!["file","password","image","submit","hidden"].includes(type), "unsupported");
          const id = attrs.id;
          if (id && /^[a-zA-Z][a-zA-Z0-9_-]{0,29}$/.test(id)) {
            const key = "w" + i + "_" + Object.keys(block.inputs).length + "_" + id.replaceAll("-","_");
            check(!Object.hasOwn(block.inputs,id), "state");
            const opts = node.childNodes.filter((c): c is Element => "tagName" in c && c.tagName === "option");
            const opt = opts.find(o=>o.attrs.some(a=>a.name==="selected")) ?? opts[0];
            const content = (v: Element) => v.childNodes.map(c => "value" in c ? c.value : "").join("");
            const value = tag === "select" && opt ? opt.attrs.find(a=>a.name==="value")?.value ?? content(opt) :
              tag === "textarea" ? content(node) : type === "checkbox" || type === "radio" ? "checked" in attrs :
              attrs.value ?? (type === "range" ? String((Number(attrs.min ?? 0) + Number(attrs.max ?? 100))/2) : "");
            check(validScalar(value), "state");
            states[key] = value;
            controls[key] = { label: (attrs["aria-label"] || id).slice(0,64) };
            block.inputs[id] = key;
          }
        }
        visit(node, depth+1);
        return true;
      });
    };
    visit(root,0);
    if (block.js) {
      const ast = parse(block.js,{ sourceType:"script", strictMode:true, attachComment:false });
      check(ast.program.body.length, "syntax");
    }
    block.html = serialize(root).trim();
    check(block.html || block.figures.length || block.js, "missing");
    web.push(block);
  }
  if (review || bindings.length) {
    // A second source can supply a denominator in a simulation without a second chart.
    // Every source is authorized, anchored and linked separately by the outer view.
    if (review && !preview) check(plots > 0, "fields");
    states.selected = 0;
  }
  check(Object.keys(states).length <= 16, "state");
  return {version:1,program:"",web,states,controls,...(bindings.length && {binding:bindings[0]}),
    ...(bindings.length > 1 && {additional:bindings.slice(1)})};
}

/** No inverse lookup by value. One original index supplies the label, measure and evidence. */
export function validateFigures(live: LiveProgram, tables: Binding[]) {
  for (const block of live.web ?? []) for (const figure of block.figures) {
    const data = tables[figure.dataset];
    check(data && data.rows.length, "binding");
    if (figure.kind === "table") continue;
    const issue = plotIssue(figure, data, block.iui !== undefined);
    if (!issue) continue;
    if (block.iui === undefined) check(false, issue); // legacy snapshots keep their validation semantics
    // The source is already authorized. Preserve the projection and its row
    // references, never the failed chart's claim about what those rows mean.
    Object.assign(figure, {kind:"table", title:"", x:data.fields[0], y:[], fallback:"incompatible"});
    delete figure.row;
    delete figure.series;
  }
}

function plotIssue(figure: BoundFigure, data: Binding, iui: boolean): ViewIssue | undefined {
  const {kind, x, y, row, series} = figure;
  if (row !== undefined && !data.rows[row]) return "binding";
  const fields = kind === "heatmap" ? y.slice(1) : kind === "scatter" ? [x,...y] : y;
  const indices = fields.map(field => data.fields.indexOf(field));
  for (const j of indices) {
    const values = data.rows.map(r => r[j]);
    if (j < 0 || !values.some(v => v !== null) || !values.every(v => v === null ||
        (typeof v === "string" || typeof v === "number") && /^-?\d+(?:\.\d+)?$/.test(String(v)) && Number.isFinite(Number(v))))
      return "fields";
    if (["pie","donut","funnel"].includes(kind) &&
        (!values.every(v => v !== null && Number(v) >= 0) || !values.some(v => Number(v) > 0))) return "binding";
  }
  if (!iui) return;
  if (kind === "heatmap") {
    // The renderer builds category keys from strings. Do not draw conflicting
    // evidence on top of one another or collapse an absent dimension to "—".
    const xi = data.fields.indexOf(x), yi = data.fields.indexOf(y[0]!);
    const cells = new Set<string>();
    for (const row of data.rows) {
      if (row[xi] == null || row[yi] == null || !String(row[xi]).trim() || !String(row[yi]).trim()) return "fields";
      const key = JSON.stringify([String(row[xi]), String(row[yi])]);
      if (cells.has(key)) return "fields";
      cells.add(key);
    }
  }
  if (kind === "scatter" && !data.rows.some(r => indices.every(j => r[j] !== null))) return "fields";
  if (series) {
    const xi = data.fields.indexOf(x), si = data.fields.indexOf(series);
    const keys = new Set<string>(), names = new Set<string>();
    if (xi < 0 || si < 0) return "fields";
    for (const r of data.rows) {
      const key = JSON.stringify([String(r[xi]),String(r[si])]);
      if (r[xi] === null || r[si] === null || keys.has(key)) return "fields";
      keys.add(key);
      names.add(String(r[si]));
    }
    if (names.size > 8) return "fields";
  }
}
