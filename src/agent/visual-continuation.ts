import type { AnalysisWorkspace } from "../analysis/workspace.js";
import { parseResultValueRef, resultValueRef } from "../business/types.js";
import type { DbSession } from "../db/session.js";
import { AppError } from "../errors.js";
import { checkAnalysisAnswer, findingValue, type AnalysisPlan, type AnalysisReview } from "./analysis-workflow.js";
import { isVisualChange } from "./completion.js";
import type { TaskRecord } from "./runtime.js";

/** Reuse only the resolved parent when the entire request changes its presentation.
 * No decision here authorizes a new binding. Publication still validates every projected field. */
export async function visualContinuation(task: TaskRecord, parent: TaskRecord | undefined, owner: string,
    workspace: Pick<AnalysisWorkspace, "authorizedLineages"> | undefined,
    db: Pick<DbSession, "id" | "readResult" | "assertAssetAccess">) {
  const context = task.context;
  if (!workspace || !parent || !context || context.reply_to !== parent.id || parent.session_id !== task.session_id ||
      db.id !== task.session_id || task.id === parent.id || task.analysis_plan || task.analysis_review ||
      task.attachments?.length || task.clarifications?.length || task.results.length || !isVisualChange(task.goal) ||
      context.recovery || context.view_revision || context.selected_view || context.canvas_id || context.tables?.length ||
      context.target_scope !== parent.context?.target_scope || context.restricted_result_id || context.visualization?.result_id ||
      parent.context?.restricted_result_id || parent.visual_plan?.allow_query === false) return;

  const { analysis_plan: previous, analysis_review: checked, answer } = parent;
  const bound = parent.evidence_status === "bound";
  if (parent.status !== "succeeded" || !answer || (!bound && parent.evidence_status !== "reviewed") ||
      previous?.scope_status !== "ready" || checked?.status !== "supported" || checked.limitations.length ||
      !checked.refs.length || checked.refs.length > 16 || new Set(checked.refs).size !== checked.refs.length) return;
  const citations = checkAnalysisAnswer(previous, checked, answer);
  if (!citations.ok || citations.text !== answer) return;

  const cells = checked.refs.map(parseResultValueRef);
  const ids = new Set<string>();
  for (const [index, cell] of cells.entries()) {
    if (!cell || resultValueRef(cell.id, cell.row, cell.column) !== checked.refs[index]) return;
    ids.add(cell.id);
  }
  if (ids.size > 4) return;

  const resultIds = [...ids];
  const columns = new Map<string, readonly string[]>();
  const lines = answer.split("\n");
  if (bound && lines.length !== cells.length) return;
  db.assertAssetAccess();
  const { lineages, recheck } = await workspace.authorizedLineages(task.session_id, owner, resultIds);
  for (const [index, id] of resultIds.entries()) {
    const lineage = lineages[index]!;
    const meta = lineage[0]!;
    if (meta.rowCount < 1 || meta.rowCount > 500 || meta.bytes > 4_194_304 ||
        lineage.some(m => m.business || m.synthetic || m.error || m.truncated !== "none")) return;
    // One bounded read per result. Reading separately for every finding would rescan the same file.
    const page = await db.readResult(id, 0, meta.rowCount);
    if (page.id !== id || page.offset !== 0 || page.rows.length !== meta.rowCount || page.rowCount !== meta.rowCount ||
        page.nextOffset !== null || page.truncated !== "none" || page.synthetic || page.columns.length !== meta.columns.length ||
        page.columns.some((column, i) => column.name !== meta.columns[i]?.name || column.type !== meta.columns[i]?.type))
      throw new AppError("RESULT_FAILED", "已保存的结果发生变化，请重新分析。");
    const names = page.columns.map(column => column.name);
    columns.set(id, names);
    for (const [i, cell] of cells.entries()) {
      if (cell?.id !== id) continue;
      const row = page.rows[cell.row], name = names[cell.column];
      if (!row || row.length !== names.length || !name || meta.privacy?.masked_columns.includes(name)) return;
      // Only a service-written summary can become another bound answer. Reconfirm its exact
      // formatted values against the saved cells. Free prose remains reviewed, never bound.
      if (bound && !(["exact", "currency", "percent"] as const).some(format =>
        lines[i]!.endsWith(" **" + findingValue(row[cell.column], format) + "**（" + checked.refs[i] + "）")))
        throw new AppError("RESULT_FAILED", "已保存的数值与原复核摘要不一致，请重新分析。");
    }
  }
  recheck();
  db.assertAssetAccess();
  const plan: AnalysisPlan = { ...previous, delivery: "chart", answered_at_lock: 0 };
  const review: AnalysisReview = { status: "supported", refs: [...checked.refs], limitations: [] };
  return { plan, review, resultIds, columns, summary: bound ? answer : undefined, fallback: answer };
}
