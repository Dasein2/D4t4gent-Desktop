import type { ColumnMeta } from "../db/engines/base.js";

/** Historical snapshots are readable as evidence. Rendering options are never executed. */
export const CHART_TYPES = ["bar", "line", "area", "heatmap", "table", "pie", "donut", "scatter", "kpi", "funnel"] as const;
export type ChartType = typeof CHART_TYPES[number];

export type ValueFormat = "integer" | "decimal" | "percent" | "compact";

export interface AxisSpec {
  field: string;
  /**
   * How labels are ordered when `order` is absent. There is deliberately no "string" default:
   * sorting "10" next to "2" is the classic broken category axis, so the caller states numeric or
   * label explicitly, or accepts the SQL row order.
   */
  sort?: "numeric" | "label";
  /** Explicit category universe, e.g. the seven weekdays. Defines the axis even for empty cells. */
  order?: Array<string | number>;
  title?: string;
}

export interface ValueSpec {
  field: string;
  title?: string;
  format?: ValueFormat;
}

export interface SeriesSpec {
  field: string;
  stack?: "none" | "stacked" | "percent";
}

export interface ColorSpec {
  scale?: "sequential" | "diverging";
  /** Clip the colour ramp so one outlier does not flatten every other cell into one shade. */
  clip?: "none" | "p95" | "p99";
}

export interface ChartSpec {
  result_id: string;
  type: ChartType;
  title?: string;
  /** Category axis (bar/line) or the first heatmap axis. */
  x?: AxisSpec;
  /** Second heatmap axis. */
  y?: AxisSpec;
  /** Multi-series field for bar/line: one SQL column, not a pivot by the caller. */
  series?: SeriesSpec;
  value?: ValueSpec;
  color?: ColorSpec;
  value_sort?: "asc" | "desc";
  unit?: string;
  scope?: { metric: string; population?: string; window?: string; baseline?: string; grain?: string; definition_basis: string };
}

export type ColumnRole = "x" | "y" | "value" | "series" | "column";

export interface ArtifactColumn extends ColumnMeta {
  role: ColumnRole;
}

/**
 * Long-format snapshot of the rows the chart was built from, restricted to the columns that the
 * spec uses. `row_key` names the columns that address a single point; it is what refs resolve
 * against.
 */
export interface ArtifactData {
  columns: ArtifactColumn[];
  row_key: string[];
  rows: unknown[][];
}

export interface ArtifactSource {
  upload?: import("../results/store.js").ResultMeta["upload"];
  result_id: string;
  sql: string;
  session_id: string;
  task_id?: string;
  executed_at: string;
  timezone?: string;
  lineage?: { parent_result_id: string; operation: string; parameters?: unknown };
  lineage_v2?: import("../results/store.js").ExecutionLineage;
  synthetic?: true;
  row_count: number;
  truncated: "none" | "rows" | "bytes";
}

export interface ChartTop {
  /** Stable address of this number inside the artifact, for reports and drill-down. */
  ref: string;
  label: string;
  value: number;
}

export interface ChartSummary {
  chart_id: string;
  type: ChartType;
  /** e.g. "7×24" for a heatmap grid, "24×2" for categories × series. */
  shape: string;
  cells: number;
  missing: number;
  value_min: number | null;
  value_max: number | null;
  clip: { kind: "p95" | "p99"; at: number } | null;
  top: ChartTop[];
  /** Deterministic one-liner handed back to the model. Numbers appear with their refs. */
  text: string;
}

export interface Artifact {
  id: string;
  session_id: string;
  task_id?: string;
  kind: "chart";
  status: "ready" | "failed";
  spec: ChartSpec;
  spec_version: number;
  spec_hash: string;
  data?: ArtifactData;
  summary?: ChartSummary;
  source: ArtifactSource;
  created_at: string;
  error?: string;
  archived?: boolean;
}
