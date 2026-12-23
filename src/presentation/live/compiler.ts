import { parse } from "@babel/parser";
import type { Node, JSXElement, JSXFragment, VariableDeclaration, Expression } from "@babel/types";
import { AppError } from "../../errors.js";
import { parseResultValueRef } from "../../business/types.js";
import type { AnalysisReview } from "../../agent/analysis-workflow.js";
import { reviewedSources } from "../../agent/review-refs.js";
import type { ViewIssue } from "../../agent/task-errors.js";
import type { LiveProgram, LiveScalar, LiveControl } from "./protocol.js";
import { LEGACY_RESULT_LIMIT, liveTags, validKey, validScalar } from "./protocol.js";
import { readHeader, SOURCE_LIMIT } from "./answer-envelope.js";
export { liveHeaderLines, livePrefixLength, splitLiveAnswer, SOURCE_LIMIT } from "./answer-envelope.js";

function check(ok: unknown, reason: string, view_issue: ViewIssue = "program"): asserts ok {
  if (!ok) throw new AppError("INVALID_INPUT", reason, { view_issue });
}

function simpleValue(expr: Expression): LiveScalar {
  if (expr.type === "BooleanLiteral" || expr.type === "NumericLiteral" || expr.type === "StringLiteral") return expr.value;
  if (expr.type === "UnaryExpression" && expr.operator === "-" && expr.argument.type === "NumericLiteral") return -expr.argument.value;
  throw new AppError("INVALID_INPUT", "Initialize each state with a scalar literal", { view_issue: "state" });
}

/** Add only missing JSX end tags outside quoted strings or expression containers. Never guess incomplete JS. */
function closeMarkup(markup: string) {
  const stack: string[] = [];
  let braces = 0, quote = "", start = -1;
  for (let i = 0; i < markup.length; i++) {
    const char = markup[i]!;
    if (quote) {
      if (char === "\\") i++;
      else if (char === quote) quote = "";
    } else if ((braces || start !== -1) && ["'", '"', "`"].includes(char)) quote = char;
    else if (char === "{") braces++;
    else if (char === "}") braces--;
    else if (braces === 0) {
      if (char === "<") start = i;
      if (char === ">" && start >= 0) {
        const tag = markup.slice(start + 1, i).trim();
        if (tag.startsWith("/")) {
          if (stack.pop() !== tag.slice(1)) return markup;
        } else if (!tag.endsWith("/")) stack.push(tag.split(/\s/)[0]!);
        start = -1;
      }
    }
    check(stack.length <= 20 && braces <= 40, "UI nesting is too deep", "complexity");
  }
  if (start !== -1) markup = markup.slice(0, start);
  return markup + stack.reverse().map(name => "</" + name + ">").join("");
}

function childrenOf(node: Node): Node[] {
  const children: Node[] = [];
  for (const v of Object.values(node)) {
    for (const c of Array.isArray(v) ? v : [v]) {
      if (c && typeof c === "object" && typeof c.type === "string" && Number.isInteger(c.start)) children.push(c);
    }
  }
  return children.sort((a, b) => a.start! - b.start!);
}

/** A date or number comparison in JSX text can look like a malformed opening tag.
 * Repair only the exact token rejected by Babel. Confirm the repaired locations
 * are text nodes, never JS operators, attributes, or executable expressions. */
function parseProgram(body: string) {
  const escaped: number[] = [];
  for (;;) {
    try {
      const ast = parse(body, { plugins: ["jsx"], sourceType: "script", strictMode: true, attachComment: false });
      return { body, ast, escaped };
    } catch (error) {
      const { reasonCode, pos } = error as { reasonCode?: string; pos?: number };
      if (reasonCode !== "UnexpectedToken" || pos == null || escaped.length >= 4 ||
          !/^(?:=[ \t]*)?[+-]?(?:\d|\.\d)/.test(body.slice(pos))) throw error;
      const at = /<[ \t]*$/.exec(body.slice(0, pos))?.index;
      if (at === undefined || at <= (escaped.at(-1) ?? -1)) throw error;
      escaped.push(at);
      body = body.slice(0, at) + "&lt;" + body.slice(at + 1);
    }
  }
}

/** Both complete views and table recovery resolve a declaration against exactly the same scope. */
export function sourceResolver(review?: AnalysisReview, reviewedColumns?: ReadonlyMap<string, readonly string[]>) {
  const cells = reviewedSources(review).map(parseResultValueRef).filter(cell => cell !== undefined);
  // Direct answers bind only handles observed by the server. Older views keep their receipt.
  const allowed = new Set(review ? cells.map(cell => cell.id) : reviewedColumns?.keys());
  return (header: { id?: string; fields: string[] }) => {
    const fields = header.fields;
    let id = header.id ?? (allowed.size === 1 ? [...allowed][0] : undefined);
    if (!id && allowed.size > 1) {
      // The review's column names are a disambiguator only. Never pick the first result,
      // match by value, or replace an explicit ID. The binder still reauthorizes every row.
      const projection = fields;
      const complete = [...allowed].every(key => reviewedColumns?.get(key)?.length);
      const matches = [...allowed].filter(key => {
        const columns = reviewedColumns?.get(key);
        return columns && projection.every(f => columns.includes(f));
      });
      const columns = matches.length === 1 ? reviewedColumns?.get(matches[0]!) : undefined;
      if (!complete || !columns || !projection.every(f => columns.indexOf(f) === columns.lastIndexOf(f)) ||
          review && !cells.some(c => c.id === matches[0] && projection.some(field => field === columns[c.column]))) {
        throw new AppError("INVALID_INPUT", "Specify the saved result ID for this projection", { reason: "missing_result_id" });
      }
      id = matches[0];
    }
    check(id && allowed.has(id), "Use an available result ID", "unreviewed");
    return { id, fields };
  };
}

export function bindSource(source: string, review?: AnalysisReview, reviewedColumns?: ReadonlyMap<string, readonly string[]>,
  limit = LEGACY_RESULT_LIMIT) {
  const bindings: NonNullable<LiveProgram["binding"]>[] = [];
  const resolve = sourceResolver(review, reviewedColumns);
  while (true) {
    const header = readHeader(source);
    if (!header) break;
    check(bindings.length < limit, "Too many saved results", "header");
    const { id, fields } = resolve(header);
    check(!bindings.some(b => b.id === id), "Declare each result once", "header_conflict");
    bindings.push({ id, fields });
    source = header.rest;
  }
  const [binding, ...additional] = bindings;
  check(!/^data\s+(?:res_|\[)/i.test(source), "Malformed data declaration", "header");
  check(binding || !review, "An analysis view must reference reviewed data", "header");
  check(source.length, "Missing UI markup", "missing");
  return { source, binding, additional };
}

/**
 * Parse only. All code, including callback bodies, is destined for a separate QuickJS heap in a
 * browser worker. No server JS transformation plugin, execution, imports or host function bridge.
 */
export function compileLive(source: string, review?: AnalysisReview, preview = false,
  reviewedColumns?: ReadonlyMap<string, readonly string[]>): LiveProgram {
  check(source.length, "Missing UI source", "missing");
  check(Buffer.byteLength(source) <= SOURCE_LIMIT, "UI source limit exceeded", "complexity");
  const parsed = bindSource(source, review, reviewedColumns);
  source = parsed.source;
  const { binding, additional } = parsed;
  const start = /^(?:\s*return\s*\(?\s*)?[ \t]*<(?=[A-Za-z>])/m.exec(source);
  check(start, "Start JSX on a new line");
  const declarations = source.slice(0, start.index).trim();
  let markup = source.slice(start.index + start[0].length - 1).trim().replace(/;$/, "");
  if (start[0].includes("(")) markup = markup.replace(/\)\s*$/, "");
  if (preview) markup = closeMarkup(markup);
  const { body, ast, escaped } = parseProgram(declarations + "\n;(<>" + markup + "</>);");
  const states: Record<string, LiveScalar> = Object.create(null);
  const setters = new Map<string,string>();
  const controls: Record<string,LiveControl> = Object.create(null);
  const replacements = new Map<Node, string>();
  const hooks = (d: VariableDeclaration) => {
    for (const entry of d.declarations) {
      const call = entry.init;
      if (call?.type !== "CallExpression" || call.callee.type !== "Identifier" || call.callee.name !== "useState") continue;
      const [key, setter] = entry.id.type === "ArrayPattern" ? entry.id.elements : [];
      check(key?.type === "Identifier" && setter?.type === "Identifier" && validKey(key.name)
        && !Object.hasOwn(states, key.name) && Object.keys(states).length < 16, "Invalid or repeated useState key", "state");
      check(call.arguments.length === 1, "useState takes one initial value", "state");
      const initial = simpleValue(call.arguments[0] as Expression);
      check(validScalar(initial), "Unsupported state value", "state");
      states[key.name] = initial;
      setters.set(setter.name,key.name);
      replacements.set(call, "__state(" + JSON.stringify(key.name) + "," + JSON.stringify(initial) + ")");
    }
  };
  const last = ast.program.body.pop();
  check(last?.type === "ExpressionStatement" && last.expression.type === "JSXFragment", "Expected UI markup");
  for (const stmt of ast.program.body) {
    check(["VariableDeclaration", "FunctionDeclaration", "EmptyStatement"].includes(stmt.type), "Only declarations may precede JSX", "unsupported");
    if (stmt.type === "VariableDeclaration") hooks(stmt);
  }
  let count = 0, nextHandler = 0;
  const tags: string[] = [];
  function emit(node: Node, depth = 0): string {
    check(++count <= 1800 && depth <= 64, "UI program too complex", "complexity");
    const replacement = replacements.get(node);
    if (replacement) return replacement;
    if (node.type === "JSXElement" || node.type === "JSXFragment") return element(node, depth);
    if (node.type === "Identifier") check(!node.name.startsWith("__") && !["useState", "eval", "Function", "globalThis", "fetch",
      "document", "window", "navigator", "postMessage", "require", "importScripts", "WebAssembly", "Worker"].includes(node.name), "Unsupported global", "unsupported");
    check(!["Import", "ImportExpression", "MetaProperty", "RegExpLiteral"].includes(node.type), "Unsupported expression", "unsupported");
    let pos = node.start!, out = "";
    for (const child of childrenOf(node)) {
      if (child.start! < pos) continue; // shorthand property identifier
      out += body.slice(pos, child.start!) + emit(child, depth + 1);
      pos = child.end!;
    }
    return out + body.slice(pos, node.end!);
  }
  function element(node: JSXElement | JSXFragment, depth: number): string {
    const args: string[] = [];
    let tag = "fragment";
    if (node.type === "JSXElement") {
      const open = node.openingElement;
      check(open.name.type === "JSXIdentifier", "Use a built-in element", "unsupported");
      tag = open.name.name.toLowerCase();
      check(liveTags.has(tag), "Unknown element", "unsupported");
      check(tags.length < 128, "Too many elements", "complexity");
      tags.push(tag);
      const props: string[] = [], names = new Set<string>();
      const slots: string[] = [];
      // Descriptive hints only. An executable expression never supplies labels to the follow-up.
      let input: string | undefined;
      const control: LiveControl = {};
      for (const attr of open.attributes) {
        check(attr.type === "JSXAttribute" && attr.name.type === "JSXIdentifier", "Only named attributes", "unsupported");
        const key = attr.name.name;
        check(validKey(key) && !names.has(key) && !/^(?:href|src|html|style|className|srcDoc|dangerouslySetInnerHTML)$/i.test(key)
          && (!/^on/i.test(key) || ["onClick", "onChange", "onInput", "onSelect"].includes(key)), "Unsupported attribute", "unsupported");
        names.add(key);
        // Allocate by source position, even for handlers inside a branch that isn't visible yet.
        if (key.startsWith("on")) slots.push(JSON.stringify(key) + ":" + nextHandler++);
        const v = attr.value;
        let value = "true";
        if (v?.type === "StringLiteral") {
          value = JSON.stringify(v.value);
          if ((key === "label" || key === "unit") && validScalar(v.value)) control[key] = v.value;
        }
        else if (v) {
          check(v.type === "JSXExpressionContainer" && v.expression.type !== "JSXEmptyExpression", "Invalid attribute", "unsupported");
          if (["onChange","onInput","onSelect"].includes(key) && v.expression.type === "Identifier") input = setters.get(v.expression.name);
          if (key === "options" && v.expression.type === "ArrayExpression" && v.expression.elements.length <= 24) {
            const options = v.expression.elements.flatMap(e=>e?.type==="StringLiteral" && validScalar(e.value) ? [e.value] : []);
            if (options.length === v.expression.elements.length) control.options = options;
          }
          value = "(" + emit(v.expression, depth + 1) + ")";
        }
        props.push(JSON.stringify(key) + ":" + value);
      }
      if (slots.length) props.push('"__slots":{' + slots.join(",") + "}");
      if (input && Object.keys(control).length) controls[input] = control;
      args.push(JSON.stringify(tag), "{" + props.join(",") + "}");
    } else args.push('"fragment"', "{}");
    for (const child of node.children) {
      if (child.type === "JSXText") {
        for (let i = escaped.length - 1; i >= 0; i--) {
          if (escaped[i]! >= child.start! && escaped[i]! < child.end!) escaped.splice(i, 1);
        }
        const value = child.value.replace(/\s*\n\s*/g, " ").trim();
        if (value) args.push(JSON.stringify(value));
      } else if (child.type === "JSXExpressionContainer") {
        if (child.expression.type !== "JSXEmptyExpression") args.push("__safe(()=>(" + emit(child.expression, depth + 1) + "))");
      } else {
        check(child.type !== "JSXSpreadChild", "Invalid child", "unsupported");
        args.push("__safe(()=>(" + emit(child, depth + 1) + "))");
      }
    }
    return "__node(" + args.join(",") + ")";
  }
  // A row selector is common enough to offer by default when used as a pair.
  const defaultSelection = binding && !Object.hasOwn(states, "selected") && !/\b(?:const|let|var|function)\s+(?:selected|setSelected)\b/.test(declarations)
    && /\bselected\b/.test(markup) && /\bsetSelected\b/.test(markup);
  if (defaultSelection) {
    check(Object.keys(states).length < 16, "Too many inputs", "state");
    states.selected = 0;
  }
  const prologue = (defaultSelection ? 'const [selected,setSelected]=__state("selected",0);\n' : "")
    + ast.program.body.map(stmt => emit(stmt)).join("\n");
  const program = prologue + "\nreturn " + emit(last.expression) + ";";
  check(!escaped.length, "Invalid comparison outside JSX text");
  check(tags.length > 0, "Empty UI");
  check(Buffer.byteLength(program) <= 32_768, "Oversized UI", "complexity");
  return { version: 1, program, states, ...(tags.includes("table") && { legacyTable: true }),
    ...(Object.keys(controls).length && { controls }), ...(binding && { binding }),
    ...(additional.length > 0 && { additional }) };
}
