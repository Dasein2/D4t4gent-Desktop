import type { AnalysisReview } from "../agent/analysis-workflow.js";
import { reviewedSources } from "../agent/review-refs.js";
import type { AnalysisWorkspace } from "../analysis/workspace.js";
import { parseResultValueRef, resultValueRef } from "../business/types.js";
import type { ResultStore } from "../results/store.js";
import { requireUI } from "./spec.js";
import { checkLiveProjection, detailBinding } from "./live/grain.js";
import { AppError } from "../errors.js";
import { WEB_RESULT_LIMIT, type LiveBinding } from "./live/protocol.js";

type Cell = string | number | boolean | null;
export interface Binding {
  id: string;
  fields: string[];
  columns: number[];
  rows: Cell[][];
  /** Display-only annotations, in projected field order. Empty entries retain the raw field. */
  captions?: string[];
  /** Exactly reconciled trailing grand total. Excluded from interactive detail rows. */
  summary?: Cell[];
}
/** Whether a bound dataset is a source query or a result computed from saved data. */
export interface BoundSource {
  id: string;
  computed: boolean;
}

function columnIndex(columns: readonly { name: string }[], field: string) {
  const index = columns.findIndex(c => c.name === field);
  if (index < 0 || index > 9999 || columns.filter(c => c.name === field).length !== 1)
    throw new AppError("INVALID_INPUT", "Missing or ambiguous field", { reason: "invalid_fields" });
  return index;
}

export class DataBindingResolver {
  constructor(private workspace: AnalysisWorkspace, private results: ResultStore) {}

  async resolve(owner: string, session: string, review: AnalysisReview | undefined, bindings: LiveBinding[], includeLabels = true) {
    const ids = bindings.map(binding => binding.id);
    requireUI(ids.length > 0 && ids.length <= WEB_RESULT_LIMIT && new Set(ids).size === ids.length, "Invalid result count or duplicate result");
    const { lineages, recheck } = await this.workspace.authorizedLineages(session, owner, ids);
    const tables: Binding[] = [];
    const limitations = new Set<string>();
    let bytes = 0;
    for (const [i, id] of ids.entries()) {
      const lineage = lineages[i]!;
      const meta = lineage[0]!;
      requireUI(lineage.every(m => !m.business && !m.error), "Unavailable result");
      if (review) requireUI(lineage.every(m => !m.synthetic && m.truncated === "none"),
        "Use complete, non-synthetic, single-grain results with complete upstream data");
      if (lineage.some(m => m.synthetic)) limitations.add("包含模拟数据，请与实际观测区分。");
      if (lineage.some(m => m.truncated !== "none")) limitations.add("数据已截断，仅展示已保存的部分。");
      requireUI(meta.rowCount > 0 && meta.rowCount <= 500 && meta.bytes <= 4_194_304, "Prepare 1–500 rows within 4 MiB");
      const fields = bindings[i]!.fields;
      requireUI(fields.length > 0 && fields.length <= 12 && new Set(fields).size === fields.length, "Use 1–12 unique fields");
      requireUI(!fields.some(field => meta.privacy?.masked_columns.includes(field)), "Do not bind masked fields");
      const columns = fields.map(f => columnIndex(meta.columns, f));
      const data: Binding = { id, fields, columns, rows: [] };
      if (includeLabels) {
        const names = columns.map(index => meta.columns[index]!.displayName ?? "");
        if (names.some(Boolean)) data.captions = names;
      }
      // Inspect the bounded list of exact refs once per table, not once for every projected cell.
      const anchored = !review || reviewedSources(review).some(ref => {
        const cell = parseResultValueRef(ref);
        return cell?.id === id && cell.row < meta.rowCount && columns.includes(cell.column)
          && resultValueRef(id, cell.row, cell.column) === ref;
      });
      if (!anchored) throw new AppError("INVALID_INPUT", "Review at least one exact displayed cell per dataset", { reason: "invalid_fields" });
      for await (const row of this.results.iterateRows(id)) {
        requireUI(row.length === meta.columns.length && data.rows.length < meta.rowCount, "Inconsistent saved row");
        if (review && meta.rowCount > 1) checkLiveProjection(row, columns);
        const values = columns.map(col => {
          const v = row[col];
          requireUI(v === null || typeof v === "boolean" || (typeof v === "string" && v.length <= 1024)
            || (typeof v === "number" && Number.isFinite(v) && (!Number.isInteger(v) || Number.isSafeInteger(v))), "Unsupported or oversized cell");
          return v as Cell;
        });
        bytes += Buffer.byteLength(JSON.stringify(values));
        requireUI(bytes <= 512_000, "Presentation data exceeds 500 KiB");
        data.rows.push(values);
      }
      requireUI(data.rows.length === meta.rowCount, "Inconsistent saved row count");
      tables.push(detailBinding(data, review));
    }
    recheck();
    const sources: BoundSource[] = ids.map((id, i) => ({ id, computed: Boolean(lineages[i]![0]!.lineage_v2 ?? lineages[i]![0]!.lineage) }));
    return { tables, sources, limitations: [...limitations] };
  }
}
