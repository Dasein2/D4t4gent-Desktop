import type { Binding } from "../bindings.js";
import type { AnalysisReview } from "../../agent/analysis-workflow.js";
import { reviewedSources } from "../../agent/review-refs.js";
import { parseResultValueRef } from "../../business/types.js";
import { detailCount, isTotalLabel } from "../grain.js";
import { requireUI } from "../spec.js";
export { isTotalLabel };

/** Check the original row before projection. Never expose a hidden dimension to the guest,
 * or let dropping that dimension silently turn a total into another detail value. */
export function checkLiveProjection(row: readonly unknown[], columns: readonly number[]) {
  requireUI(!row.some((value, index) => isTotalLabel(value) && !columns.includes(index)),
    "Include the grouping column to reconcile a total, or query only detail rows");
}

/** A detail row and a grand total are different grains. Only peel off a proved trailing
 * total. Keep its exact cells in the authorization digest and preserve every detail row index.
 * Ambiguous mixed-grain input must go back through a single-grain query or the original table. */
export function detailBinding(table: Binding, review?: AnalysisReview): Binding {
  const {rows,columns,id,fields} = table;
  if (rows.length < 2) return table;
  if (!rows.some(row => row.some(isTotalLabel))) return table;
  const last = rows.at(-1)!;
  const detail = rows.slice(0,-1);
  let reconciled = false;
  try {
    reconciled = detailCount(rows, 0, fields.slice(1).map((_, i) => i + 1)) === detail.length;
  } catch { /* A missing, non-numeric or rounded measure cannot establish the identity. */ }
  if (!review && !reconciled) return table;
  requireUI(reconciled, "Use a single grain without subtotals or totals");
  if (review) requireUI(reviewedSources(review).some(ref=>{
    const cell = parseResultValueRef(ref);
    return cell?.id === id && cell.row < detail.length && columns.includes(cell.column);
  }),"Review a displayed detail cell");
  return {...table,rows:detail,summary:last};
}
