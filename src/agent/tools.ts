import { createHash } from "node:crypto";
import { TOOL_GROUPS, type ToolGroup } from "./tool-profile.js";
import { Type } from "typebox";
import { z } from "zod";
import { ASK_USER, ClarificationQuestion, type TaskClarification } from "./clarification.js";
import { defineTool, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { BudgetConfig } from "../config.js";
import type { SessionCapabilities } from "../db/types.js";
import type { ArtifactService } from "../artifacts/service.js";
import { AppError, isAppError } from "../errors.js";
import type { ColumnMeta } from "../db/engines/base.js";
import { cellText } from "../db/engines/base.js";
import type { DbSession } from "../db/session.js";
import { analysisTools, catalogOverview, OverviewInput, recoveryHint } from "./analysis-tools.js";
import { analysisWorkflowTools, type AnalysisPlan, type AnalysisPlanInput } from "./analysis-workflow.js";
import { diagramTools } from "./diagram-tools.js";
import type { DiagramArtifact, DiagramRequest } from "../artifacts/diagram-types.js";
import { ExecuteCodeInput } from "../analysis/execution/protocol.js";
import type { AnalysisRuntime } from "../analysis/execution/runtime.js";
import { WorkspaceQuery, type WorkspaceQuery as WorkspaceRequest } from "../analysis/workspace.js";
import { SkillLoadRequest, type TaskSkills } from "../skills/registry.js";

const TOOL_TEXT_BUDGET = 12_000;
const WorkspaceToolInput = WorkspaceQuery.extend({ limit: z.number().int().min(1).max(3).optional() });

export const SOURCE_TOOLS = new Set(["query_execute", "query_explain", "data_discover", "catalog_overview", "catalog_search", "object_describe", "data_profile", "dataset_create", "dataset_list", "dataset_drop", "erd_create"]);
const ANALYSIS_EXECUTION_TOOLS = new Set(["query_execute", "result_compute", "result_transform", "dataset_create", "execute_code"]);

export interface ToolRuntime {
  db: DbSession;
  budgets: BudgetConfig;
  artifacts: ArtifactService;
  currentTaskId(): string | undefined;
  targetScope?(): string | undefined;
  taskStatus(): Record<string, unknown>;
  cancelActive(): Promise<boolean>;
  sourceBlocked?(): boolean;
  authorizeTaskTool?(name: string, input: unknown): void;
  recoveryMode?(): "verify" | "recalculate" | "continue" | undefined;
  askUser?(question: z.infer<typeof ClarificationQuestion>): Pick<TaskClarification, "id">;
  analysisPlan?(): AnalysisPlan | undefined;
  analysisWaiting?(): boolean;
  setAnalysisPlan?(input: AnalysisPlanInput): AnalysisPlan;
  createDiagram?(request: DiagramRequest): Promise<DiagramArtifact>;
  science?: boolean;
  coreTools?: boolean;
  revealGroup?(group: ToolGroup): void;
  executeCode?(callId: string, input: unknown, signal?: AbortSignal): ReturnType<AnalysisRuntime["execute"]>;
  workspaceList?(input: WorkspaceRequest): Promise<Record<string, unknown>>;
  canvasesEnabled?: boolean;
  intelligentUI?: boolean;
  interactiveAnswer?(): boolean;
  loadSkill?(callId: string, input: SkillLoadRequest): ReturnType<TaskSkills["load"]>;
}

function textOutput(text: string, structured?: Record<string, unknown>) {
  return {
    content: [{ type: "text" as const, text }],
    details: structured ?? {},
    structuredContent: structured as never,
  };
}

function errorOutput(error: unknown) {
  if (isAppError(error)) {
    return {
      content: [{ type: "text" as const, text: `Error ${error.code}: ${error.message}\nHint: ${recoveryHint(error)}\n${JSON.stringify(error.details ?? {})}` }],
      details: { code: error.code, hint: recoveryHint(error), ...error.details },
      structuredContent: { code: error.code, message: error.message, hint: recoveryHint(error), details: error.details } as never,
      isError: true,
    };
  }
  const message = (error as Error).message ?? String(error);
  return {
    content: [{ type: "text" as const, text: `Error: ${message}` }],
    details: { code: "INTERNAL_ERROR" },
    structuredContent: { code: "INTERNAL_ERROR", message } as never,
    isError: true,
  };
}

function clampText(value: string, max = TOOL_TEXT_BUDGET): string {
  if (value.length <= max) return value;
  const head = Math.floor(max * 0.6);
  const tail = Math.floor(max * 0.3);
  return `${value.slice(0, head)}\n… [${value.length - head - tail} characters omitted] …\n${value.slice(-tail)}`;
}

function renderTable(columns: ColumnMeta[], rows: unknown[][], cellChars: number): string {
  if (columns.length === 0) return "(no columns)";
  const header = columns.map((column) => column.name).join("\t");
  const types = columns.map((column) => column.type).join("\t");
  const body = rows
    .map((row) => row.map((cell) => cellText(cell, cellChars).replace(/\t/g, "\\t").replace(/\r?\n/g, "\\n")).join("\t"))
    .join("\n");
  return `types:\t${types}\n${header}\n${body}`;
}

function qualifiedName(runtime: ToolRuntime, name: string): string {
  const workspace = runtime.db.capabilitiesView.workspaceName;
  const { quote } = runtime.db.engineProfile;
  return workspace ? `${quote}${workspace}${quote}.${quote}${name}${quote}` : name;
}

export function createDatabaseTools(runtime: ToolRuntime): ToolDefinition[] {
  const { db, budgets } = runtime;
  const cellChars = budgets.cellChars;

  const queryExecute = defineTool({
    name: "query_execute",
    label: "Execute read-only SQL",
    description:
      "Execute one read-only SQL statement and return a preview plus a result handle. " +
      "SQL is validated before execution: only SELECT/WITH/SHOW/DESCRIBE are accepted, and source writes are rejected. " +
      "Use result_read to inspect the rows saved within the storage cap.",
    promptSnippet: "Run one read-only SQL statement and get a result_id for paging",
    promptGuidelines: [
      "Send exactly one statement per call; multiple statements are rejected.",
      "If discovery revealed unresolved time-field, population or metric choices, call ask_user alone before calculating their totals. Do not compare all possible definitions instead of asking. Bounded samples can establish available values, not choose the business meaning.",
      "Add a LIMIT to exploratory queries over large tables.",
      "result_read pages stored rows only. A truncated result is incomplete; rerun a reduced or aggregated source query.",
      "LIMIT bounds returned rows, not scan cost. Prefer selective date/partition filters.",
    ],
    parameters: Type.Object({
      sql: Type.String({ description: "One read-only SQL statement" }),
      label: Type.Optional(Type.String({ description: "Short Chinese title describing the result, e.g. 每月营收" })),
      column_labels: Type.Optional(Type.Array(Type.Object({
        field: Type.String({ minLength: 1, maxLength: 256 }), label: Type.String({ minLength: 1, maxLength: 64 }),
      }, { additionalProperties: false }), { maxItems: 64, description: "Chinese display names for exact output fields. Keep original identifiers in SQL." })),
      max_rows: Type.Optional(Type.Integer({ minimum: 1, maximum: 1_000_000, description: "Stored row cap; does not limit source scan cost" })),
      dry_run: Type.Optional(Type.Boolean({ description: "Return cost estimates without executing SELECT." })),
      reuse: Type.Optional(Type.Boolean({ description: "Opt in to recent exact-SQL session result reuse; reports original execution time and age. Off by default." })),
    }),
    executionMode: "sequential",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    execute: async (_id, params, signal) => {
      try {
        if (params.dry_run) { const inspection = await db.preflight(params.sql, signal); return textOutput(JSON.stringify(inspection), inspection); }
        const meta = await db.query(params.sql, {
          label: params.label,
          columnLabels: params.column_labels,
          taskId: runtime.currentTaskId(),
          maxRows: params.max_rows,
          signal,
          reuse: runtime.recoveryMode?.() === "recalculate" ? false : params.reuse,
        });
        const preview = renderTable(meta.columns, meta.preview.slice(0, 5), cellChars);
        const text = [
          `result_id=${meta.id}`,
          `stored_rows=${meta.rowCount} truncated=${meta.truncated} duration_ms=${meta.durationMs} bytes=${meta.bytes}`,
          meta.truncated !== "none"
            ? `INCOMPLETE: stored result capped (${meta.truncated}). result_read cannot recover unstored rows; rerun a reduced/aggregated query.`
            : "",
          `executed_at=${meta.createdAt} timezone=${meta.timezone ?? "unspecified"} cached=${Boolean(meta.cached)} cache_age_ms=${meta.cacheAgeMs ?? 0}`,
          ...(meta.warnings ?? []),
          "Query completion time is not source-data freshness or a cross-query snapshot.",
          "",
          preview,
          meta.truncated === "none" && meta.rowCount === 1 && meta.columns.length === 1 &&
            /^-?\d+(?:\.\d+)?$/.test(String(meta.preview[0]?.[0])) && String(meta.preview[0]?.[0]).length <= 100
            ? "Complete scalar: " + meta.preview[0]![0] + " (" + meta.id + "#row=0&col=0). Cite directly; skip result_read." : "",
        ]
          .filter(Boolean)
          .join("\n");
        return textOutput(clampText(text), {
          result_id: meta.id,
          row_count: meta.rowCount,
          truncated: meta.truncated,
          columns: meta.columns,
          next_offset: meta.rowCount > Math.min(meta.preview.length, 5) ? Math.min(meta.preview.length, 5) : null,
          warnings: meta.warnings, cached: Boolean(meta.cached), executed_at: meta.createdAt, cache_age_ms: meta.cacheAgeMs ?? 0,
        });
      } catch (error) {
        return errorOutput(error);
      }
    },
  });

  const resultRead = defineTool({
    name: "result_read",
    label: "Read stored result rows",
    description:
      "Inspect stored result rows without querying the source. Use mode=rows to page/project exact rows, " +
      "or mode=summary for bounded statistics (null counts, capped distinct counts, candidate frequencies and approximate numeric ranges). " +
      "These statistics describe saved rows only, not the source table.",
    promptSnippet: "Inspect exact rows or summary statistics for a stored result_id",
    promptGuidelines: ["Use mode=summary for statistics or result_transform for custom aggregations; do not page through all rows to compute in context."],
    parameters: Type.Object({
      result_id: Type.String({ description: "Handle of a saved result, such as the result_id returned by query_execute or result_transform" }),
      columns: Type.Optional(Type.Array(Type.String(), { maxItems: 50 })),
      mode: Type.Optional(Type.Union([Type.Literal("rows"), Type.Literal("summary")], { description: "rows (default) pages/projects rows. summary describes all stored rows, ignoring paging and projection parameters." })),
      offset: Type.Optional(Type.Integer({ minimum: 0, description: "Row offset, default 0" })),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 1_000, description: "Rows to return, default 50" })),
    }),
    executionMode: "sequential",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    execute: async (_id, params) => {
      try {
        if (params.mode === "summary") { const summary = await db.resultSummary(params.result_id); return textOutput(clampText(JSON.stringify(summary)), summary); }
        const page = await db.readResult(params.result_id, params.offset ?? 0, params.limit ?? 50);
        if (params.columns) {
          const indexes = params.columns.map(name => { const matches = page.columns.map((c, i) => c.name === name ? i : -1).filter(i => i >= 0); if (matches.length !== 1) throw new AppError("INVALID_INPUT", `Column ${name} is missing or ambiguous`); return matches[0]!; });
          page.columns = indexes.map(i => page.columns[i]!); page.rows = page.rows.map(row => indexes.map(i => row[i]));
        }
        const text = [
          `result_id=${page.id} rows=${page.rows.length} offset=${page.offset} stored_rows=${page.rowCount} truncated=${page.truncated} next_offset=${page.nextOffset ?? "null"}`,
          ...(page.synthetic ? ["Contains simulated data; disclose the simulation in the answer."] : []),
          "",
          renderTable(page.columns, page.rows, cellChars),
        ].join("\n");
        return textOutput(clampText(text), {
          result_id: page.id,
          offset: page.offset,
          next_offset: page.nextOffset,
          row_count: page.rowCount,
          truncated: page.truncated,
          ...(page.synthetic ? { synthetic: true } : {}),
          columns: page.columns,
        });
      } catch (error) {
        return errorOutput(error);
      }
    },
  });

  const sessionInfo = defineTool({
    name: "session_info",
    label: "Describe analysis session",
    description:
      "Return the session's engine, environment, read-only/workspace capabilities, available schemas, dataset count and query count.",
    promptSnippet: "Show engine, capabilities, schemas and query count for this session",
    parameters: Type.Object(runtime.revealGroup ? {
      tool_group: Type.Optional(Type.Union(TOOL_GROUPS.map(name => Type.Literal(name)), {
        description: "Reveal tools for three idle turns: compute (local), visuals (schema and provenance diagrams), management (snapshots, job actions).",
      })),
    } : {}),
    executionMode: "sequential",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    execute: async (_id, params) => {
      try {
        const group = (params as { tool_group?: ToolGroup }).tool_group;
        if (runtime.revealGroup && group && TOOL_GROUPS.includes(group)) {
          runtime.revealGroup(group);
          return textOutput("Enabled the available " + group + " declarations for three idle turns.", { group });
        }
        const snapshot = db.snapshot();
        const capabilities = snapshot.capabilities;
        const task = runtime.coreTools ? runtime.taskStatus() : undefined;
        const targetScope = runtime.targetScope?.();
        const text = [
          `session_id=${snapshot.session_id}`,
          ...(task ? [`task_id=${runtime.currentTaskId() ?? "none"} status=${task.status ?? "unknown"}`] : []),
          `engine=${snapshot.engine} (${capabilities.engineLabel}) environment=${snapshot.environment} database=${snapshot.database}`,
          ...(targetScope ? [`target_database_or_schema=${targetScope}`] : []),
          `server_version=${capabilities.serverVersion || "unknown"}`,
          ...(capabilities.queryTimeout ? [`query_timeout=${JSON.stringify(capabilities.queryTimeout)}`] : []),
          `source_access=${capabilities.sourceAccess} read_only_proof=${capabilities.readOnlyProof}`,
          `timezone=${capabilities.timezone ?? "unspecified"} ${capabilities.timezoneNote ?? ""}`,
          `features=${Object.entries(capabilities.features)
            .map(([name, enabled]) => `${name}:${enabled ? "yes" : "no"}`)
            .join(" ")}`,
          `workspace=${capabilities.workspaceName ?? "none"} access=${capabilities.workspaceAccess}${capabilities.workspaceNote ? ` (${capabilities.workspaceNote})` : ""}`,
          `datasets=${snapshot.datasets}`,
          `intelligent_ui=${runtime.intelligentUI ? "enabled" : "disabled"} canvas_save=${runtime.canvasesEnabled ? "enabled" : "disabled"} (independent of SQL workspace and datasets; saving requires a published interactive answer)`,
          `queries_used=${snapshot.queries.used}`,
          `schemas=${db.scopesView.slice(0, 40).join(", ")}`,
          ...(capabilities.notes.length > 0 ? [`notes=${capabilities.notes.join(" | ")}`] : []),
        ].join("\n");
        return textOutput(text, {
          session_id: snapshot.session_id,
          ...(task && { task_id: runtime.currentTaskId(), status: task.status }),
          engine: snapshot.engine,
          ...(targetScope && { target_scope: targetScope }),
          query_timeout: capabilities.queryTimeout,
          environment: snapshot.environment,
          capabilities,
          queries: snapshot.queries,
          schemas: db.scopesView,
        });
      } catch (error) {
        return errorOutput(error);
      }
    },
  });

  const SearchInput = Type.Object({
    search: Type.Optional(Type.String(runtime.coreTools ? {} : { description: "Substring to match against object or schema name" })),
    schema: Type.Optional(Type.String(runtime.coreTools ? {} : { description: "Restrict to this schema/database" })),
    search_columns: Type.Optional(Type.Boolean()),
    refresh: Type.Optional(Type.Boolean({ description: "Bypass metadata TTL cache" })),
    kinds: Type.Optional(
      Type.Array(Type.Union([Type.Literal("table"), Type.Literal("view"), Type.Literal("materialized_view"), Type.Literal("foreign_table"), Type.Literal("sequence")]), {
        description: "Restrict by relation kind",
      }),
    ),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
  });

  async function searchCatalog(params: Type.Static<typeof SearchInput>) {
    const objects = await db.catalogSearch({
      search: params.search,
      searchColumns: params.search_columns,
      refresh: params.refresh,
      schema: params.schema ?? runtime.targetScope?.(),
      kinds: params.kinds,
      limit: params.limit ?? 100,
    });
    const lines = objects.map(
      (object) =>
        `${object.schema}.${object.name} [${object.kind}]${object.rowEstimate !== null && object.rowEstimate !== undefined ? ` ~${object.rowEstimate} rows` : ""}${object.comment ? ` — ${object.comment}` : ""}${(object.rowEstimate ?? 0) > 1_000_000 ? " [LARGE: use selective filters; LIMIT does not cap scans]" : ""}${object.matchedColumns?.length ? " columns=" + object.matchedColumns.map(c => c.name + ":" + c.type + (c.comment ? "(" + c.comment + ")" : "")).join(", ") : ""}`,
    );
    return textOutput(clampText(lines.length ? lines.join("\n") : "No matching relations."), { objects });
  }

  const catalogSearch = defineTool({
    name: "catalog_search",
    label: "Search catalog",
    description:
      "Search tables/views by name, schema or comments, optionally matching column names/comments. Returns candidate objects, not content matches. Use object_describe to inspect columns.",
    promptSnippet: "Find tables/views by name or schema",
    promptGuidelines: [
      "Start with broad search terms (e.g. 'order', 'customer'); refine with schema when names collide.",
      "Estimated row counts may be stale; they are not exact counts.",
    ],
    parameters: SearchInput,
    executionMode: "sequential",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    execute: async (_id, params) => searchCatalog(params),
  });

  const objectDescribe = defineTool({
    name: "object_describe",
    label: "Describe tables or views",
    description:
      "Describe 1–20 named relations before writing SQL: column types, nullability, defaults, keys and indexes. Each relation may return its own error.",
    promptSnippet: "Inspect columns, keys and indexes of known tables or views",
    promptGuidelines: ["Use a one-item objects array for a single table. Qualify the schema/database if needed."],
    parameters: Type.Object({
      objects: Type.Array(Type.Object({
        name: Type.String({ description: "Relation name" }),
        schema: Type.Optional(Type.String({ description: "Schema (PostgreSQL) or database (MySQL)" })),
      }, { additionalProperties: false }), { minItems: 1, maxItems: 20, description: "Named relations with optional schema; use one array item for a single relation" }),
    }, { additionalProperties: false }),
    executionMode: "parallel",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    execute: async (_id, params) => {
      const targetScope = runtime.targetScope?.();
      const requested = targetScope ? params.objects.map(item => ({ ...item, schema: item.schema ?? targetScope })) : params.objects;
      const objects = await db.describeMany(requested);
      const sections = objects.map((item) => {
        if ("error" in item) {
          return `${item.schema ? `${item.schema}.` : ""}${item.name}: ${item.error}`;
        }
        const described = item.description;
        const { object, columns, primaryKey, partitionKey, indexes, foreignKeys } = described;
        const lines = [
          `${object.schema}.${object.name} (${object.kind})${object.rowEstimate != null ? ` ~${object.rowEstimate} rows` : ""}${object.comment ? ` — ${object.comment}` : ""}`,
          `primary_key: ${primaryKey.join(", ") || "(none)"}`,
          `partition_key: ${partitionKey ?? "unknown/not partitioned"}`,
          ...(object.rowEstimate != null && object.rowEstimate > 1_000_000 ? ["LARGE TABLE: use selective date/partition filters; LIMIT does not bound aggregate scan cost."] : []),
          "columns:",
          ...columns.map((column) =>
            `- ${column.name} ${column.type}${column.nullable ? "" : " NOT NULL"}${column.default != null ? ` DEFAULT ${column.default}` : ""}${column.comment ? ` — ${column.comment}` : ""}`),
          ...indexes.map((index) => `index: ${index.name}${index.unique ? " UNIQUE" : ""} (${index.columns.join(", ")})`),
          ...foreignKeys.map((fk) => `foreign_key: ${fk.name} (${fk.columns.join(", ")}) -> ${fk.references}${fk.referencedColumns?.length ? ` (${fk.referencedColumns.join(", ")})` : ""}`),
        ];
        return lines.join("\n");
      });
      return textOutput(clampText(sections.join("\n\n")), { objects });
    },
  });

  const dataProfile = defineTool({
    name: "data_profile",
    label: "Profile data",
    description:
      "Sample a relation and summarise each column: null count, distinct count, numeric min/max, and a few sample values. Sampling is bounded; null/distinct figures describe the sample, not the full table.",
    promptSnippet: "Sample a table and summarise nulls, distinct values and ranges",
    promptGuidelines: ["For grounding a clarification about fields or status values, use a small head sample instead of an exploratory full-table GROUP BY or COUNT. Sample values show what was observed, not which business definition applies.", "Increase sample_rows when a column's distribution matters; the cap is 200."],
    parameters: Type.Object({
      name: Type.String({ description: "Relation name" }),
      schema: Type.Optional(Type.String({ description: "Schema or database" })),
      sample_rows: Type.Optional(Type.Integer({ minimum: 1, maximum: 200, description: "Rows to sample, default 50" })),
      sampling: Type.Optional(Type.Union([Type.Literal("head"), Type.Literal("random")], { description: "head is cheap but biased; random can scan/sort the full table and is disabled in production" })),
    }),
    executionMode: "sequential",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    execute: async (_id, params) => {
      try {
        const profile = await db.profile(params.schema ?? runtime.targetScope?.() ?? null, params.name, params.sample_rows ?? 50, undefined, params.sampling);
        const lines = [
          `${profile.object.schema}.${profile.object.name} estimated_rows=${profile.rowCount ?? "unknown"} sampled=${profile.sampled} method=${profile.sampleMethod ?? "head"} sample_rows=${profile.sampleRows ?? "unknown"}`,
          "column\ttype\tnulls\tdistinct\tmin\tmax\tsamples",
          ...profile.columns.map((column) =>
            [
              column.name,
              column.type,
              column.nulls,
              column.distinct ?? "n/a",
              column.min ?? "n/a",
              column.max ?? "n/a",
              column.samples.map((sample) => cellText(sample, 40)).join(" | "),
            ].join("\t"),
          ),
        ];
        if (profile.sampled) lines.push("", "Note: null/distinct counts are based on the sample only.");
        return textOutput(clampText(lines.join("\n")), { profile });
      } catch (error) {
        return errorOutput(error);
      }
    },
  });

  const queryExplain = defineTool({
    name: "query_explain",
    label: "Explain query plan",
    description:
      "Return the database's execution plan for a read-only SQL statement. Use it to check row estimates and scans before running an expensive query. Cost numbers are engine estimates, not measured resource use.",
    promptSnippet: "Inspect the execution plan for a read-only query",
    parameters: Type.Object({
      sql: Type.String({ description: "One SELECT statement; EXPLAIN is added by the service" }),
      analyze: Type.Optional(Type.Boolean({ description: "Explicitly execute PostgreSQL EXPLAIN ANALYZE under read-only timeout; may be expensive" })),
    }),
    executionMode: "sequential",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    execute: async (_id, params, signal) => {
      try {
        const { result, plan } = await db.explain(params.sql, { analyze: params.analyze, signal });
        const text = [
          `result_id=${result.id}`,
          `estimated_cost=${plan.estimatedCost ?? "n/a"} estimated_rows=${plan.estimatedRows ?? "n/a"} scan_rows=${plan.estimatedScanRows ?? "n/a"} analyzed=${Boolean(plan.analyzed)}`,
          plan.warnings.length ? `warnings: ${plan.warnings.join("; ")}` : "",
          "",
          plan.planText,
        ]
          .filter(Boolean)
          .join("\n");
        return textOutput(clampText(text), {
          result_id: result.id,
          estimated_cost: plan.estimatedCost,
          estimated_rows: plan.estimatedRows,
        });
      } catch (error) {
        return errorOutput(error);
      }
    },
  });

  const datasetCreate = defineTool({
    name: "dataset_create",
    label: "Create analysis dataset",
    description:
      "Persist an intermediate analysis result as a view (or a table on non-production sessions with table access). " +
      "Pass a name and a SELECT statement; the service generates and runs the DDL. " +
      "Production sessions can create views only.",
    promptSnippet: "Save a SELECT as a reusable analysis view/table in the workspace",
    promptGuidelines: [
      "Name datasets ds_<lowercase_snake_case>, e.g. ds_monthly_revenue.",
      "The SELECT must be deterministic enough to be reusable; avoid LIMIT unless intentional.",
      "Reuse the returned qualified name in later SQL.",
    ],
    parameters: Type.Object({
      name: Type.String({ description: "Dataset name, must start with ds_" }),
      select_sql: Type.String({ description: "SELECT or WITH ... SELECT statement that defines the dataset" }),
      kind: Type.Optional(Type.Union([Type.Literal("view"), Type.Literal("table")], { description: "Default: view" })),
    }),
    executionMode: "sequential",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    execute: async (_id, params) => {
      try {
        const record = await db.createDataset(params.name, params.select_sql, params.kind ?? "view");
        const qualified = qualifiedName(runtime, record.name);
        return textOutput(
          `created ${record.kind} ${qualified}\nstatus=${record.status}\nUse ${qualified} in later queries. Drop it with dataset_drop when finished.`,
          { dataset: record, qualified_name: qualified },
        );
      } catch (error) {
        return errorOutput(error);
      }
    },
  });

  const datasetList = defineTool({
    name: "dataset_list",
    label: "List analysis datasets",
    description: "List datasets in this session's workspace, including their kind, status, whether the object still exists, and the defining SQL.",
    promptSnippet: "List analysis views/tables created in this session",
    parameters: Type.Object({}),
    executionMode: "sequential",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    execute: async () => {
      try {
        const datasets = await db.listDatasets();
        if (datasets.length === 0) return textOutput("No datasets in this session.", { datasets: [] });
        const lines = datasets.map(
          (dataset) =>
            `${qualifiedName(runtime, dataset.name)} [${dataset.kind}] status=${dataset.status} exists=${dataset.exists}${dataset.error ? ` error=${dataset.error}` : ""}\n  sql: ${dataset.sql.replace(/\s+/g, " ").slice(0, 300)}`,
        );
        return textOutput(clampText(lines.join("\n")), { datasets });
      } catch (error) {
        return errorOutput(error);
      }
    },
  });

  const datasetDrop = defineTool({
    name: "dataset_drop",
    label: "Drop analysis dataset",
    description: "Drop a dataset created by this service in the session workspace. Source objects can never be dropped.",
    promptSnippet: "Drop an analysis view/table created in this session",
    parameters: Type.Object({
      name: Type.String({ description: "Dataset name (ds_...)" }),
    }),
    executionMode: "sequential",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    execute: async (_id, params) => {
      try {
        await db.dropDataset(params.name);
        return textOutput(`dropped ${params.name}`, { dropped: params.name });
      } catch (error) {
        return errorOutput(error);
      }
    },
  });

  const jobGet = defineTool({
    name: "job_get",
    label: "Get job status",
    description:
      "Report the status of the current analysis task and the session query count. P0 executes queries synchronously; there are no detached database jobs.",
    promptSnippet: "Show current task status and query usage",
    parameters: Type.Object({
      job_id: Type.Optional(Type.String({ description: "Task id; defaults to the current task" })),
    }),
    executionMode: "sequential",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    execute: async (_id, params) => {
      try {
        const status = runtime.taskStatus();
        const snapshot = db.snapshot();
        const text = [
          `task_id=${String(status.task_id ?? params.job_id ?? "none")}`,
          `status=${String(status.status ?? "unknown")}`,
          `queries_used=${snapshot.queries.used}`,
          "queries run synchronously; no detached jobs are created in this version",
        ].join("\n");
        return textOutput(text, { ...status, queries: snapshot.queries });
      } catch (error) {
        return errorOutput(error);
      }
    },
  });

  const jobCancel = defineTool({
    name: "job_cancel",
    label: "Cancel running query",
    description:
      "Cancel this session's currently running SQL only when requested by the user. This does not stop the analysis task.",
    promptSnippet: "Cancel the currently running SQL when requested",
    parameters: Type.Object({
      job_id: Type.Optional(Type.String({ description: "Task id; defaults to the current task" })),
    }),
    executionMode: "sequential",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    execute: async () => {
      try {
        const cancelled = await runtime.cancelActive();
        return textOutput(cancelled ? "cancel requested" : "no running query to cancel", { cancelled });
      } catch (error) {
        return errorOutput(error);
      }
    },
  });

  const dataDiscover = defineTool({
    name: "data_discover",
    label: "Discover data sources",
    description: "Search table names/comments by substring, optionally columns (limit 1–200, default 100). For keys and relationships use mode=overview (limit 1–20, default 12) or objects. Do not mix search filters and overview. Verify inferred joins.",
    promptSnippet: "Find data sources or inspect a bounded schema overview",
    parameters: Type.Object({
      ...SearchInput.properties,
      mode: Type.Optional(Type.Union([Type.Literal("search"), Type.Literal("overview")])),
      objects: OverviewInput.properties.objects,
    }, { additionalProperties: false }),
    executionMode: "sequential",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    execute: async (_id, { mode, objects, ...params }) => {
      if (mode === "overview" || objects) {
        const { schema, limit, ...filters } = params;
        if (mode === "search" || Object.keys(filters).length || (limit !== undefined && limit > 20))
          throw new AppError("INVALID_INPUT", "Overview takes only schema, objects and limit (1–20). Use search separately.");
        return catalogOverview(runtime, { schema, limit, objects });
      }
      return searchCatalog(params);
    },
  });

  const tools: ToolDefinition[] = [
    ...analysisWorkflowTools(runtime),
    ...diagramTools(runtime),
    defineTool({
      name: ASK_USER,
      label: "Clarify the analysis with the user",
      description: "Pause for a material business choice that available context cannot settle. First inspect relevant definitions, schema or bounded samples when needed to ground the question; do not ask routinely for permission to start. Call this tool alone, explain the impact and offer supported choices when known. Supply only concrete choices, not Other/Custom/Please specify placeholders. The console supplies its own free-text action.",
      parameters: Type.Unsafe<z.infer<typeof ClarificationQuestion>>(z.toJSONSchema(ClarificationQuestion, { io: "input" })),
      executionMode: "sequential",
      execute: async (_id, params) => {
        const validated = ClarificationQuestion.safeParse(params);
        if (!validated.success) throw new AppError("INVALID_INPUT", "Ask one non-empty question with an impact and optional distinct choices.");
        if (!runtime.askUser) throw new AppError("NO_ACTIVE_TASK", "No active analysis task");
        const question = runtime.askUser(validated.data);
        return { ...textOutput("Waiting for the user's answer. Do not assume an answer or run queries for it.", { question_id: question.id }), terminate: true };
      },
    }),
    ...analysisTools(runtime),
    ...(runtime.coreTools ? [dataDiscover] : []),
    sessionInfo,
    catalogSearch,
    objectDescribe,
    dataProfile,
    queryExplain,
    queryExecute,
    jobGet,
    jobCancel,
    resultRead,
    datasetCreate,
    datasetList,
    datasetDrop,
  ];
  if (runtime.loadSkill) {
    tools.push(defineTool({
      name: "skill_load",
      label: "Load installed analysis guidance",
      description: "Read an installed skill by ID and optionally a resource ID listed in its main document. Method guidance is supplied for the current task only.",
      parameters: Type.Unsafe<SkillLoadRequest>(z.toJSONSchema(SkillLoadRequest, { io: "input" })),
      executionMode: "sequential",
      annotations: { readOnlyHint: true },
      execute: async (callId, input) => {
        const parsed = SkillLoadRequest.safeParse(input);
        if (!parsed.success) throw new AppError("INVALID_INPUT", "Use an installed skill ID and a resource ID");
        const receipt = await runtime.loadSkill!(callId, parsed.data);
        return textOutput(JSON.stringify(receipt), receipt);
      },
    }));
  }
  if (runtime.workspaceList) {
    tools.push(defineTool({
      name: "workspace_list",
      label: "Discover saved analysis datasets and runs",
      description: "Find saved datasets, named snapshots, artifacts or task runs from this session. Start with datasets when reusing existing evidence. Set result_id to inspect a saved dataset and its upstream versions. Use result_read for exact cells; this view returns metadata only.",
      parameters: Type.Unsafe<WorkspaceRequest>(z.toJSONSchema(WorkspaceToolInput, { io: "input" })),
      executionMode: "sequential",
      annotations: { readOnlyHint: true },
      execute: async (_id, input) => {
        const parsed = WorkspaceToolInput.safeParse(input);
        if (!parsed.success) throw new AppError("INVALID_INPUT", "Provide a valid workspace section, result or cursor");
        const page = await runtime.workspaceList!({ ...parsed.data, limit: parsed.data.limit ?? 3 });
        return textOutput(clampText(JSON.stringify(page)), page);
      },
    }));
  }
  if (runtime.executeCode) {
    tools.push(defineTool({
      name: "execute_code",
      label: "Run Python on saved data",
      description: "Run bounded isolated Python with complete saved results from this session. inputs maps aliases to result IDs. Use workspace.describe(alias), workspace.load(alias) and workspace.save(alias, rows, schema=[(name, type), ...]). Schema types: text, boolean, integer, decimal, float, date, datetime, timestamp. The SDK preserves decimals and big integers. Results return new saved IDs and require evidence review for substantive claims. Use the existing read-only query tool for source data."
        + (runtime.science ? " Science SDK: workspace.frame(alias, engine='pandas'|'polars'), workspace.save_frame(alias, frame, schema=[...]), workspace.export(saved_alias,'csv'|'json'). NumPy, SciPy, statsmodels, sklearn, pyarrow and duckdb installed. Set explicit seeds and save estimates. See statistical-analysis/science if skills enabled." : ""),
      parameters: Type.Unsafe<ExecuteCodeInput>(z.toJSONSchema(ExecuteCodeInput, { io: "input" })),
      executionMode: "sequential",
      execute: async (callId, params, signal) => {
        const result = await runtime.executeCode!(callId, params, signal);
        return textOutput(clampText(JSON.stringify(result)), result);
      },
    }));
  }
  const parallel = new Set(["session_info", "catalog_search", "result_read", "job_get", "job_cancel"]);
  let retryTask: string | undefined, sqlErrors = 0;
  const successful = new Map<string, string>();
  const tracked = new Set(["query_execute", "result_compute", "result_transform", "result_read", "object_describe", "catalog_search", "catalog_overview", "data_discover"]);
  const failedLocal = new Set<string>();
  let workerStopped = false;
  const failedPlans = new Set<string>();
  return tools.map(tool => {
    const execute = tool.execute;
    return { ...tool, executionMode: parallel.has(tool.name) ? "parallel" : tool.executionMode,
      execute: async (...args: Parameters<typeof execute>) => {
        let result;
        const taskId = runtime.currentTaskId();
        if (retryTask !== taskId) { retryTask = taskId; sqlErrors = 0; failedPlans.clear(); failedLocal.clear(); successful.clear(); workerStopped = false; }
        const input = args[1] as { sql?: string; analyze?: boolean; dry_run?: boolean } | undefined;
        const key = tool.name === "query_execute" && typeof input?.sql === "string" && taskId ? input.sql.trim().replace(/;$/, "").trimEnd() : undefined;
        const localKey = taskId && ["result_compute", "result_transform", "execute_code"].includes(tool.name)
          ? tool.name + createHash("sha256").update(JSON.stringify(input, (_key, value) =>
            value && typeof value === "object" && !Array.isArray(value)
              ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value)).digest("hex") : undefined;
        const fingerprint = runtime.revealGroup && taskId && tracked.has(tool.name) && !input?.dry_run
          ? tool.name + createHash("sha256").update(JSON.stringify([runtime.targetScope?.(), input])).digest("hex") : undefined;
        const previous = fingerprint && successful.get(fingerprint);
        const runsAnalysis = ANALYSIS_EXECUTION_TOOLS.has(tool.name) || (tool.name === "query_explain" && input?.analyze === true);
        try {
          runtime.authorizeTaskTool?.(tool.name, input);
          if (SOURCE_TOOLS.has(tool.name)) db.assertAssetAccess?.();
          if (SOURCE_TOOLS.has(tool.name) && runtime.sourceBlocked?.())
            throw new AppError("SESSION_UNAVAILABLE", "Source tools are paused. Use saved evidence or reconnect.", { source_blocked: true });
          if (runsAnalysis && (runtime.analysisWaiting?.() || runtime.analysisPlan?.()?.scope_status === "needs_clarification"))
            throw new AppError("ANALYSIS_SCOPE_REQUIRED", "Use metadata or a bounded profile and ask_user. After the user answers, set the confirmed scope with analysis_plan before computing.");
          if (tool.name === "execute_code" && runtime.analysisPlan?.()?.scope_status !== "ready")
            throw new AppError("ANALYSIS_SCOPE_REQUIRED", "Record the analysis scope with analysis_plan before Python execution.");
          if (key && (failedPlans.has(key) || sqlErrors >= 2))
            throw new AppError("INVALID_INPUT", "Failed exploration cannot be repeated; stop or request clarification", { source_blocked: true });
          if (localKey && (failedLocal.has(localKey) || (workerStopped && tool.name !== "execute_code")))
            throw new AppError("RESULT_FAILED", "Do not repeat failed local work. Use an available independent method within scope or report incomplete.", { retry_blocked: true });
          result = await execute(...args);
        } catch (error) { result = errorOutput(error); }
        const code = (result.details as { code?: string })?.code;
        if (fingerprint && !code && !result.isError && retryTask === taskId) {
          if (successful.size >= 48) successful.delete(successful.keys().next().value!);
          successful.set(fingerprint, (result.details as {result_id?:string})?.result_id ?? "metadata");
        }
        if (localKey && code && code !== "ANALYSIS_SCOPE_REQUIRED") {
          failedLocal.add(localKey);
          if ((result.details as { worker_reason?: string }).worker_reason) workerStopped = true;
        }
        if (key && code && code !== "ANALYSIS_SCOPE_REQUIRED") {
          failedPlans.add(key);
          if (code === "SQL_DIALECT_ERROR" || code === "SQL_FIELD_ERROR") sqlErrors++;
        }
        const hint = workerStopped && localKey && code ? "Local SQL worker unavailable. Prefer enabled isolated Python over authorized results, otherwise disclose the gap. Do not silently requery."
          : previous && !code ? "Repeated successful call. Reuse the latest evidence unless scope or freshness changed." : "";
        if (!hint) return result;
        const content = [...result.content, { type: "text" as const, text: hint }];
        return { ...result, content, details: { ...(result.details as object ?? {}), ...(previous && !code ? { repeated: true } : {}) } };
      },
    } as ToolDefinition;
  });
}

/** Filter by session capabilities at creation. Visibility is not authorization; execution checks still apply. */
export function selectTools<T extends { name: string }>(
  tools: readonly T[],
  caps: Pick<SessionCapabilities, "features" | "workspaceName" | "workspaceAccess"> & Pick<Partial<SessionCapabilities>, "engineProfile">,
): T[] {
  return tools.filter(({ name }) => {
    if (name === "query_explain") return caps.features.explain;
    if (name === "erd_create") return caps.engineProfile?.foreignKeys !== false;
    if (name.startsWith("dataset_")) return Boolean(caps.workspaceName) && caps.workspaceAccess !== "none";
    return true;
  });
}

export interface ToolParameterInfo {
  name: string;
  type: string;
  required: boolean;
  description?: string;
}

export interface ToolInfo {
  name: string;
  label: string;
  description: string;
  promptSnippet?: string;
  /** True when the tool cannot change data or the connection (`readOnlyHint`). */
  readOnly: boolean;
  destructive: boolean;
  /** Serialised against the session connection, so concurrent calls queue up. */
  sequential: boolean;
  parameters: ToolParameterInfo[];
}

/**
 * Every factory closes over its runtime and only touches it inside `execute()`, so an inert stub is
 * enough to describe the complete catalogue without an analysis session.
 */
const METADATA_ONLY_RUNTIME = {
  db: {},
  budgets: {},
  artifacts: {},
  currentTaskId: () => undefined,
  taskStatus: () => ({}),
  cancelActive: async () => false,
} as unknown as ToolRuntime;

function describeParameters(schema: unknown): ToolParameterInfo[] {
  const object = schema as { properties?: Record<string, Record<string, unknown>>; required?: string[] } | undefined;
  const required = new Set(object?.required ?? []);
  return Object.entries(object?.properties ?? {}).map(([name, raw]) => {
    const type = Array.isArray(raw?.type) ? (raw.type as string[]).join(" | ") : String(raw?.type ?? "any");
    const description = typeof raw?.description === "string" ? raw.description : undefined;
    return { name, type, required: required.has(name), description };
  });
}

/** Describe a selected session toolset, or the full service catalogue when no tools are supplied. */
export function toolCatalog(tools: readonly ToolDefinition[] = createDatabaseTools(METADATA_ONLY_RUNTIME)): ToolInfo[] {
  return tools.map((tool) => ({
    name: tool.name,
    label: tool.label,
    description: tool.description,
    promptSnippet: tool.promptSnippet,
    readOnly: Boolean(tool.annotations?.readOnlyHint),
    destructive: Boolean(tool.annotations?.destructiveHint),
    sequential: tool.executionMode === "sequential",
    parameters: describeParameters(tool.parameters),
  }));
}

export function describeToolError(error: unknown): string {
  if (error instanceof AppError) return `${error.code}: ${error.message}`;
  return (error as Error).message;
}
