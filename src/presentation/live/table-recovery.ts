import { parseFragment, type DefaultTreeAdapterMap } from "parse5";
import { parse, prepare, type Node } from "@open-intelligent-ui/core";
import type { AnalysisReview } from "../../agent/analysis-workflow.js";
import { readHeader, WEB_LIMIT, type WebSource } from "./answer-envelope.js";
import { sourceResolver } from "./compiler.js";
import { WEB_RESULT_LIMIT, type LiveBinding, type LiveProgram, type WebBlock } from "./protocol.js";

type Slot = { binding?: LiveBinding };
interface Table { slot?: Slot; title: string }
interface Section { at: number; tables: Table[]; iui?: boolean }

// Only unconditional, literal DataTables are recoverable here. A malformed
// selector must never turn into a default dataset, even if the parser drops it.
function iuiTables(raw: string, slots: Slot[], local: Slot[]): Table[] | undefined {
  const doc = parse(prepare(raw).text);
  if (doc.diagnostics.length) return;
  const tables: Table[] = [];
  let count = 0;
  function visit(nodes: Node[], depth: number): boolean {
    if (depth > 26) return false;
    for (const node of nodes) {
      if (++count > 1600) return false;
      if (node.type === "text") continue;
      if (node.type !== "element" || node.svg) return false;
      if (node.name !== "DataTable") {
        if (!/^(card|box|row|grid|grid-item|div|section|article|header|footer|title|text|badge|divider|spacer|strong)$/.test(node.name)
            || !visit(node.children, depth + 1)) return false;
        continue;
      }
      if (node.children.some(n => n.type !== "text" || n.value.trim())) return false;
      const attrs = new Map<string, string>();
      for (const { name, value } of node.attrs) {
        if (!["dataset", "title", "aria-label"].includes(name) || attrs.has(name)) return false;
        const v = value.kind === "static" ? value.value
          : value.kind === "expr" && value.expr.type === "Literal" ? value.expr.value : undefined;
        if (typeof v !== "string" && typeof v !== "number") return false;
        attrs.set(name, String(v));
      }
      const index = attrs.get("dataset");
      const slot = index === undefined ? (local.length === 1 ? local[0] : slots.length === 1 ? slots[0] : undefined)
        : /^(0|[1-9]\d*)$/.test(index) ? slots[Number(index)] : undefined;
      tables.push({ slot, title: (attrs.get("title") ?? attrs.get("aria-label") ?? "").slice(0, 100) });
    }
    return true;
  }
  return visit(doc.children, 0) ? tables : undefined;
}

/** Extract declarations and table positions only. No markup, code, rows or state survives.
 * An unknown ID occupies its original slot. Never slide a later result under that title. */
export function tableSections(parts: WebSource[] | undefined, columns: ReadonlyMap<string, readonly string[]>,
    review: AnalysisReview | undefined, requested: boolean, at: number): Section[] | undefined {
  if (!columns.size) return;
  const slots: Slot[] = [], sections: Section[] = [];
  const byId = new Map<string, Slot>();
  const resolve = sourceResolver(review, columns);
  let count = 0;
  if (parts && (parts.length > 6 || parts.reduce((n,p) => n + Buffer.byteLength(p.source), 0) > WEB_LIMIT)) return;
  for (const part of parts ?? []) {
    if (!part.closed) return;
    let raw = part.source;
    const local: Slot[] = [];
    while (/^data\b/i.test(raw)) {
      let header: ReturnType<typeof readHeader>;
      try { header = readHeader(raw); } catch { /* An invalid field list gets no data. */ }
      if (!header) {
        // Only skip a whole, identifiable declaration. Never guess where the next one starts.
        const invalid = /^data[ \t]+(?:(res_\w+)[ \t]+)?\[[^\n]*\][ \t]*;?[ \t]*\r?\n/i.exec(raw);
        if (!invalid) return;
        header = { id: invalid[1], fields: [], rest: raw.slice(invalid[0].length).trim() };
      }
      let binding: LiveBinding | undefined;
      try { if (header.fields.length) binding = resolve(header); }
      catch { /* Keep the hole, including when a projection is ambiguous. */ }
      const id = header.id ?? binding?.id;
      const prior = id && byId.get(id);
      if (prior) {
        if (part.iui && local.includes(prior)) return;
        if (JSON.stringify(prior.binding?.fields) !== JSON.stringify(header.fields)) prior.binding = undefined;
        local.push(prior);
      } else {
        if (slots.length === WEB_RESULT_LIMIT) return;
        const slot = { binding };
        if (id) byId.set(id, slot);
        slots.push(slot);
        local.push(slot);
      }
      raw = header.rest;
    }
    if (part.iui) {
      let tables: Table[] | undefined;
      try { tables = iuiTables(raw, slots, local); } catch { return; }
      if (!tables?.length || (count += tables.length) > 8) return;
      sections.push({ at: part.at, tables, iui: true });
      continue;
    }
    const tables: Table[] = [];
    const stack: DefaultTreeAdapterMap["childNode"][] = parseFragment(raw).childNodes.reverse();
    while (stack.length) {
      const node = stack.pop()!;
      if (!("tagName" in node)) continue;
      if (node.tagName !== "figure") {
        for (let i = node.childNodes.length - 1; i >= 0; i--) stack.push(node.childNodes[i]!);
        continue;
      }
      const attrs = Object.fromEntries(node.attrs.map(a => [a.name, a.value]));
      if (attrs["data-chart"] !== "table") continue;
      if (++count > 8) return;
      const index = attrs["data-dataset"];
      const slot = index === undefined ? (local.length === 1 ? local[0] : slots.length === 1 ? slots[0] : undefined)
        : /^(0|[1-9]\d*)$/.test(index) ? slots[Number(index)] : undefined;
      tables.push({ slot, title: (attrs["data-title"] ?? attrs["aria-label"] ?? "").slice(0, 100) });
    }
    if (tables.length) sections.push({ at: part.at, tables });
  }
  if (!count && requested && slots.length) sections.push({ at, tables: slots.map(slot => ({ slot, title: "" })) });
  return sections.length ? sections : undefined;
}

/** Re-index only after the exact original slots have been resolved. The normal runtime
 * revalidates all fields, rows, lineage, permissions and aggregate limits before publishing. */
export function tableProgram(sections: Section[], include?: ReadonlySet<string>): LiveProgram | undefined {
  const bindings: LiveBinding[] = [];
  const web = sections.map(({ at, tables, iui }) => {
    const block: WebBlock = { at, html: "", js: "", css: "", inputs: {}, figures: [] };
    const markup: string[] = [];
    for (const { slot, title } of tables) {
      const b = slot?.binding;
      if (!b || (include && !include.has(b.id))) {
        block.missingTables = (block.missingTables ?? 0) + 1;
        if (iui) markup.push("<text>此表格的数据来源未通过校验，已跳过。</text>");
        continue;
      }
      let dataset = bindings.indexOf(b);
      if (dataset < 0) dataset = bindings.push(b) - 1;
      if (iui) markup.push(`<ResultView slot="${block.figures.length}"/>`);
      block.figures.push({ kind: "table", dataset, x: b.fields[0]!, y: [], title });
    }
    if (iui) block.iui = markup.join("\n");
    return block;
  });
  const [binding, ...additional] = bindings;
  if (!binding) return;
  return { version: 1, program: "", web, states: { selected: 0 }, controls: {}, binding,
    ...(additional.length && { additional }) };
}
