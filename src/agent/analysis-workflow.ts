import { Type } from "typebox";
import { z } from "zod";
import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { parseResultValueRef } from "../business/types.js";
import { AppError } from "../errors.js";
import { MAX_ANSWER_REFS } from "./review-refs.js";
import type { ToolRuntime } from "./tools.js";

const note = z.string().trim().min(1).max(400);
export const AnalysisPlanInput = z.strictObject({
  kind: z.enum(["lookup", "descriptive", "comparison", "business_decision", "diagnostics", "kpi_readout", "metric_design", "sizing", "data_quality", "validation"]),
  delivery: z.enum(["answer", "table", "chart", "report"]),
  scope_status: z.enum(["ready", "needs_clarification"]),
  metric: note,
  population: note.optional(),
  window: note.optional(),
  baseline: note.optional(),
  grain: note.optional(),
  definition_basis: note,
});
export type AnalysisPlanInput = z.infer<typeof AnalysisPlanInput>;
export type AnalysisPlan = AnalysisPlanInput & { answered_at_lock: number };

const Finding = z.strictObject({
  label: z.string().trim().min(1).max(64).regex(/^[\p{L}\p{N} _（）()%.·-]+$/u),
  value_ref: z.string().max(400),
  column: z.string().min(1).max(256).optional(),
  format: z.enum(["exact", "currency", "percent"]).optional(),
});

// Format decimal text without converting it to a binary float. Never infer a currency unit.
export function findingValue(raw: unknown, format?: string) {
  const value = String(raw);
  if (!["string", "number", "bigint"].includes(typeof raw) || value.length > 256 || !/^-?\d+(?:\.\d+)?$/.test(value))
    throw new AppError("ANALYSIS_REVIEW_REQUIRED", "Findings require an exact numeric cell.");
  if (format !== "currency" && format !== "percent") return value;
  const [whole, fraction = ""] = value.replace(/^-/, "").split(".");
  const digits = format === "percent" ? 4 : 2;
  const cents = BigInt(whole + fraction.padEnd(digits, "0").slice(0, digits)) + BigInt(Number(fraction[digits] ?? 0) >= 5);
  return (value.startsWith("-") && cents ? "-" : "") + String(cents / 100n) + "." + String(cents % 100n).padStart(2, "0") + (format === "percent" ? "%" : "");
}

const cellRef = z.string().trim().min(1).max(400);
const ReviewInput = z.strictObject({
  status: z.enum(["supported", "limited"]),
  refs: z.array(cellRef).max(MAX_ANSWER_REFS).default([]),
  view_refs: z.array(cellRef).max(4).optional(),
  use_answer_refs: z.boolean().describe("Only for an explicitly requested frozen-answer recheck.").optional(),
  findings: z.array(Finding).min(1).max(16).optional(),
  limitations: z.array(note).max(6).default([]),
});
export type AnalysisReview = z.infer<typeof ReviewInput>;
export type ReviewTarget = { refs: string[]; previous?: AnalysisReview; chartSources?: string[] };

// Only the in-flight review holds these cells. Never serialize them to a task, tool reply or prompt.
const checkedNumbers = new WeakMap<AnalysisReview, ReadonlyMap<string,string>>();

/** Keep only disjoint, compatible direct reviews since the last scope/data change.
 * A corrected review, a new status or different limitations starts a fresh set. */
export function precedingBatches(current: AnalysisReview, previous: AnalysisReview, earlier: AnalysisReview[] = []) {
  const batches = [previous, ...earlier];
  if (!current.refs.length || !previous.refs.length || current.status !== previous.status ||
      current.limitations.length !== previous.limitations.length ||
      !current.limitations.every(note => previous.limitations.includes(note)) ||
      !previous.limitations.every(note => current.limitations.includes(note)) ||
      batches.some(batch => batch.refs.some(ref => current.refs.includes(ref))) ||
      batches.reduce((count, batch) => count + batch.refs.length, current.refs.length) > MAX_ANSWER_REFS) return [];
  return batches;
}

/** Only restore a complete batch actually cited in the final prose. Never revive a superseded chart. */
export function includeCitedBatches(current: AnalysisReview, earlier: AnalysisReview[], text: string) {
  const cited = new Set(answerValueRefs(text));
  const batches = earlier.filter(batch => batch.refs.every(ref => cited.has(ref))).reverse();
  if (!batches.length) return current;
  batches.push(current);
  const combined = { ...current, refs: batches.flatMap(batch => batch.refs) };
  const numbers = new Map<string, string>();
  for (const batch of batches)
    for (const [ref, value] of checkedNumbers.get(batch) ?? []) numbers.set(ref, value);
  if (numbers.size) checkedNumbers.set(combined, numbers);
  return combined;
}

const descriptiveGuide = (core: boolean) => `Descriptive statistics guide
Use only the steps relevant to the question. The guide is not a required output format.
- Establish what one row represents, the population, unit, filters and time window. Check whether the data is complete for that scope, sampled, truncated or already aggregated. A distribution of daily averages describes days, not individual events.
- Choose statistics by field and question. For numeric distributions consider valid count, missingness, median and relevant quantiles or spread. For categories use counts and shares with a defined denominator. For time series check coverage, missing periods and whether the latest period is complete. For identifiers check uniqueness and duplicates where relevant.
- Use data_profile for bounded source exploration and result_read(mode="summary") for an overview of saved rows. Summary median is approximate over the first numeric values, distinct counts can be capped, and candidate frequencies may omit the global top categories. Compute a requested percentile or exact Top K directly over the applicable data.
- ${core ? "Use" : "Use result_compute for supported aggregations, shares and rates on complete saved results. For custom calculations use"} result_transform with the saved result as its source and the local table named data. For example, SELECT PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY amount) FROM data computes the median of amount. Query the source when saved data lacks the needed rows, fields, grain or freshness. Avoid paging all rows or repeating an equivalent calculation.
- Check material risks, such as JOIN fan-out, denominator coverage or a flagged outlier. Save the values used for the main findings. Link important values to saved cells when useful. Report the scope and disclose material limitations. A complete saved result can support findings about the saved scope.`;

function reply<T extends Record<string, unknown>>(value: T) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }], details: value };
}

export function analysisWorkflowTools(runtime: ToolRuntime): ToolDefinition[] {
  return [
    defineTool({
      name: "analysis_plan",
      label: "Set analysis and metric scope",
      description: "Record the analysis method, delivery and metric scope. Provide definition_basis (for example, the user's stated calculation or a published metric definition). Use kind=descriptive for distribution, composition or descriptive overviews. "
        + (runtime.loadSkill ? "Use skill_load with statistical-analysis for detailed method guidance when needed. " : "A ready descriptive plan returns a statistics guide. ")
        + "Set needs_clarification and then call ask_user alone if evidence cannot resolve a material choice. Set ready with the confirmed scope after the user answers. No scope tool is needed for an unambiguous simple lookup.",
      parameters: Type.Unsafe<z.infer<typeof AnalysisPlanInput>>(z.toJSONSchema(AnalysisPlanInput, { io: "input" })),
      executionMode: "sequential",
      execute: async (_id, params) => {
        const input = AnalysisPlanInput.safeParse(params);
        if (!input.success) throw new AppError("INVALID_INPUT", "Provide a valid analysis kind, delivery, metric, and definition basis.");
        if (!runtime.setAnalysisPlan) throw new AppError("NO_ACTIVE_TASK", "No running analysis can set its scope");
        const plan = runtime.setAnalysisPlan(input.data);
        const result = reply(plan);
        if (plan.kind === "descriptive" && plan.scope_status === "ready" && !runtime.loadSkill) {
          result.content.push({ type: "text", text: descriptiveGuide(Boolean(runtime.coreTools)) });
        }
        return result;
      },
    }),
  ];
}

export type AnswerCheckKind = "scope" | "no_review" | "refs_mismatch";
export interface AnswerCheck {
  ok: boolean;
  numberMismatch?: boolean;
  conflict?: string;
  /** The answer with any unambiguous bare result id completed to its reviewed cell ref. */
  text: string;
  kind?: AnswerCheckKind;
  missing: string[];
  extra: string[];
  message?: string;
}

const bareValueId = /\b(?:res|art)_[a-z0-9]{8,40}\b(?!#)/g;

/** Models often write the result id and drop the #row=…&col=… suffix. Complete it only when that id leaves exactly one reviewed cell uncited. */
export function completeAnswerRefs(text: string, refs: string[]): string {
  const cited = new Set(answerValueRefs(text));
  const open = new Map<string, string[]>();
  for (const ref of refs) {
    if (cited.has(ref)) continue;
    const id = ref.split("#")[0]!;
    open.set(id, [...(open.get(id) ?? []), ref]);
  }
  if (!open.size) return text;
  const used = new Set<string>();
  return text.replace(bareValueId, token => {
    const only = open.get(token);
    if (only?.length !== 1 || used.has(token)) return token;
    used.add(token);
    return only[0]!;
  });
}

// Compare direct inline citations only. A narrative, an uncited date or a simulation is not
// evidence. Keep decimals as strings, including values outside the JS safe integer range.
export function matchesReviewedNumber(value: string, raw: string) {
  const canonical = (s:string) => s.replace(/^(-?)0+(?=\d)/,"$1").replace(/(\.\d*?)0+$/,"$1").replace(/\.$/,"").replace(/^-0$/,"0");
  const percent = /[%％]$/.test(value);
  const shown = canonical(value.replace(/[,，%％]/g,"").replace(/^\+/,""));
  if (!percent) return shown === canonical(raw) || shown === canonical(findingValue(raw,"currency"));
  const [whole, frac=""] = raw.split(".");
  return shown === canonical(whole+frac.padEnd(2,"0").slice(0,2)+"."+frac.slice(2)) ||
    shown === canonical(findingValue(raw,"percent").slice(0,-1));
}

function mismatchedCell(text: string, cells?: ReadonlyMap<string,string>) {
  if (!cells?.size) return false;
  for (const match of text.matchAll(valueRefs)) {
    const raw = cells.get(match[0]);
    if (raw === undefined) continue;
    const left = text.slice(Math.max(0,match.index!-360),match.index);
    const number = /(?:^|[^\d.,，#=])([+-]?\d+(?:[,，]\d{3})*(?:\.\d+)?[%％]?)[*\x60_ \t]*(?:元|美元|人|笔|次|件|单|个|天|户)?[*\x60_ \t]*[（(\[]?[\x60 \t]*$/.exec(left);
    if (number && !matchesReviewedNumber(number[1]!,raw)) return match[0];
  }
  return false;
}

export function checkAnalysisAnswer(plan: AnalysisPlan | undefined, review: AnalysisReview | undefined, text: string, verifyNumbers = false): AnswerCheck {
  const none = { missing: [] as string[], extra: [] as string[] };
  if (!plan) return { ok: true, text, ...none };
  if (plan.scope_status === "needs_clarification")
    return { ok: false, kind: "scope", text, ...none, message: "The metric scope still needs a user decision." };
  if (!review)
    return { ok: false, kind: "no_review", text, ...none, message: "Run analysis_review before giving a planned analysis answer." };
  const completed = completeAnswerRefs(text, review.refs);
  const cited = new Set(answerValueRefs(completed));
  const missing = review.refs.filter(ref => !cited.has(ref));
  const extra = [...cited].filter(ref => !review.refs.includes(ref));
  const conflict = verifyNumbers && mismatchedCell(completed,checkedNumbers.get(review));
  if (conflict)
    return { ok:false, kind:"refs_mismatch", numberMismatch:true, conflict, text:"", missing, extra,
      message:"正文中引用的数值与已核对的单元格不一致，已停止发布。请按原始精度重新生成。" };
  if (missing.length || extra.length)
    return { ok: false, kind: "refs_mismatch", text: completed, missing, extra, message: "The final answer must cite the same saved values checked by analysis_review." };
  return { ok: true, text: completed, ...none };
}

export function analysisAnswerIssue(plan: AnalysisPlan | undefined, review: AnalysisReview | undefined, text: string) {
  return checkAnalysisAnswer(plan, review, text).message;
}

/** A missing citation or an ambiguous cell swap still needs a placement repair.
 * A report with additional explicit cells can instead be reviewed in place. */
export function reviewTarget(check: AnswerCheck, previous?: AnalysisReview): ReviewTarget | undefined {
  if (check.ok || check.numberMismatch || (check.kind !== "no_review" &&
      (check.kind !== "refs_mismatch" || check.extra.length <= check.missing.length))) return;
  const refs = [...new Set(answerValueRefs(check.text))];
  if (!refs.length || refs.length > MAX_ANSWER_REFS || refs.some(ref => !parseResultValueRef(ref))) return;
  return { refs, previous };
}

/** Follow-up turn that asks the model to repair only the citations of a rejected answer. */
export function answerRepairPrompt(check: AnswerCheck, target?: ReviewTarget): string {
  if (target?.chartSources) return [
    "The prose is reviewed. The frozen chart names additional results from this task. Neither the answer nor the chart may be changed.",
    "Check the scope, grain and exact displayed metric for each of these result IDs: " + target.chartSources.join(", "),
    "Only if appropriate call analysis_review once with use_answer_refs=true, the prior status and view_refs containing one displayed numeric cell per listed source. Omit refs, findings and limitations; the original evidence and limitations are retained. Otherwise decline without a tool call.",
  ].join("\n");
  if (target) return [
    "Your last answer was not accepted because its evidence record is incomplete. The prose, citations and view are frozen.",
    `Check the scope, metric, row, column, units and value of all ${target.refs.length} distinct citations in that answer against the saved evidence. Do not approve incorrect or unsupported claims.`,
    "Only if the cited values are correct call analysis_review with use_answer_refs=true, status and any material limitations. The service supplies the exact existing refs. Omit refs, findings and view_refs. Never upgrade limited to supported. Previous limitations are retained.",
    "Your only action is that single tool call. If uncertain, decline without a tool call. Do not rewrite the answer, query or compute.",
  ].join("\n");
  const lines = ["Your last answer was not accepted because its evidence citations do not match the values checked by analysis_review. Fix only the citations and answer again."];
  if (check.kind === "no_review") lines.push("Call analysis_review with the exact saved value refs of the main findings, then cite each of them in the answer.");
  if (check.missing.length)
    lines.push("Cite each of these checked refs in full beside the matching metric and row, in the same Markdown table cell when applicable. Write the whole ref including #row=…&col=…; a result id alone is not a citation:", ...check.missing.map(ref => `- ${ref}`));
  if (check.extra.length)
    lines.push("Remove these unchecked refs. If an unchecked ref is the only citation beside a finding, replace it with a checked ref for that same value. Never substitute evidence for another metric:", ...check.extra.map(ref => `- ${ref}`));
  lines.push("Keep checked refs next to their original values. You may clean up brackets, separators and dangling '等' inside a citation-only group. Preserve all other wording, numbers, units, and Markdown structure. Do not run queries or calculate new results.");
  return lines.join("\n");
}

const valueRefs = /\bres_[a-z0-9]{8,40}#row=\d{1,8}&col=\d{1,4}\b|\bart_[a-z0-9]{8,32}#(?:cell\[[^\]\s]+\]|row=\d+\b)/g;
const fencedBlocks = /^ {0,3}(\x60{3,}|~{3,})([^\r\n\x60~]*)\r?\n[\s\S]*?(?:^ {0,3}\1[\x60~]*[ \t]*(?=\r?$)|(?![\s\S]))/gm;
const withoutAnswerView = (text: string) => text.replace(fencedBlocks, (block, _fence, info: string) =>
  ["d4t4-view","d4-iui","iui", "d4-html", "d4-ui", "d4t4-ui", "intelligent-ui"].includes(info.trim().split(/\s+/)[0]?.toLowerCase() ?? "") ? "" : block);
export const answerValueRefs = (text: string) => withoutAnswerView(text).match(valueRefs) ?? [];
export const replaceAnswerValueRefs = (text: string, value: (ref: string) => string) => withoutAnswerView(text).replace(valueRefs, value);

const repairRef = `(?:${valueRefs.source}|${bareValueId.source})`;
const repairToken = `(?:\\x60${repairRef}\\x60|${repairRef})`;
// Treat punctuation as citation syntax only if the entire bracketed group contains citations.
const citationList = `[ \\t]*${repairToken}(?:[ \\t]*[,，、][ \\t]*${repairToken})*(?:[ \\t]*等)?[ \\t]*`;
const repairCitations = new RegExp(`${fencedBlocks.source}|[ \\t]*(?:\\(${citationList}\\)|（${citationList}）|\\[${citationList}\\]|${repairToken})`, "gm");

function citationLayout(text: string) {
  let wording = "";
  let cursor = 0;
  const refsByPosition = new Map<number, string[]>();
  text = text.replace(/\r\n/g, "\n");
  for (const match of text.matchAll(repairCitations)) {
    if (match[1]) continue; // Preserve fenced content, including interactive view operands.
    const index = match.index!;
    wording += text.slice(cursor, index);
    cursor = index + match[0].length;
    const refs = match[0].match(valueRefs);
    if (refs) refsByPosition.set(wording.length, [...(refsByPosition.get(wording.length) ?? []), ...refs]);
  }
  return { wording: wording + text.slice(cursor), refsByPosition };
}

export function citationRepairIssue(original: string | undefined, candidate: AnswerCheck, review: AnalysisReview | undefined) {
  if (!candidate.ok) return "refs_mismatch";
  if (original === undefined) return undefined;
  const before = citationLayout(original);
  const after = citationLayout(candidate.text);
  if (before.wording !== after.wording) return "answer_changed";

  const checked = new Set(review?.refs);
  const alreadyCited = new Set([...before.refsByPosition.values()].flat().filter(ref => checked.has(ref)));
  for (const position of new Set([...before.refsByPosition.keys(), ...after.refsByPosition.keys()])) {
    const originalRefs = before.refsByPosition.get(position) ?? [];
    const repairedRefs = after.refsByPosition.get(position) ?? [];
    // A finding with a citation must still have checked evidence at that location.
    if (originalRefs.length && !repairedRefs.length) return "citation_placement_changed";
    const originalChecked = originalRefs.filter(ref => alreadyCited.has(ref));
    const repairedChecked = repairedRefs.filter(ref => alreadyCited.has(ref));
    if (originalChecked.length !== repairedChecked.length || originalChecked.some((ref, i) => ref !== repairedChecked[i]))
      return "citation_placement_changed";
  }
  return undefined;
}
