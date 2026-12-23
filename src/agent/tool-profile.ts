import type { AnalysisPlan } from "./analysis-workflow.js";

// This is a projection of the already-authorized catalog, not an authorization mechanism.
export const TOOL_GROUPS = ["compute", "visuals", "management"] as const;
export type ToolGroup = typeof TOOL_GROUPS[number];
const compute = new Set(["result_compute", "result_transform"]);
const visuals = new Set(["analysis_diagram", "erd_create"]);
const edits = new Set(["job_cancel", "snapshot_create", "snapshot_drop"]);
const management = new Set([...edits, "job_get", "snapshot_list"]);
const readyOnly = new Set(["execute_code"]);

// Retain specialized operations without an equivalent, including source-side datasets.
const coreRegistration = new Set([
  "analysis_plan", "ask_user", "session_info", "data_discover", "object_describe", "data_profile",
  "query_execute", "query_explain", "result_read", "result_transform", "skill_load", "workspace_list", "execute_code",
  ...visuals, ...edits, "dataset_create", "dataset_list", "dataset_drop",
]);

export function selectModelTools<T extends { name: string }>(authorized: readonly T[], core: boolean): T[] {
  return core ? authorized.filter(tool => coreRegistration.has(tool.name)) : [...authorized];
}

/** Explicit groups expire after three idle model turns; implicit capabilities depend on state. */
export class ToolLeases {
  private until = new Map<ToolGroup, number>();
  grant(group: ToolGroup, turn: number) { this.until.set(group, turn + 3); }
  touch(name: string, turn: number) {
    const group = compute.has(name) ? "compute" : management.has(name) ? "management" : visuals.has(name) ? "visuals" : undefined;
    if (group && this.until.has(group)) this.grant(group, turn);
  }
  active(turn: number) {
    for (const [group, end] of this.until) if (turn > end) this.until.delete(group);
    return new Set(this.until.keys());
  }
  clear() { this.until.clear(); }
}

export interface Projection {
  compact: boolean;
  lean: boolean;
  plan?: AnalysisPlan;
  reviewed: boolean;
  saved: boolean;
  workerUnavailable?: boolean;
  groups: ReadonlySet<ToolGroup>;
}

/** Always keep clarification, scope, result reading, discovery and the group selector available. */
export function projectTools<T extends { name: string; parameters: unknown; description: string }>(tools: readonly T[], state: Projection): T[] {
  const ready = state.plan?.scope_status === "ready";
  return tools.filter(({ name }) => {
    if (name === "analysis_review") return false; // ignore stale declarations in restored sessions
    if ((state.compact || state.lean) && !ready && readyOnly.has(name)) return false;
    if (!state.lean) return true;
    if (state.workerUnavailable && compute.has(name)) return false;
    if (management.has(name)) return state.groups.has("management");
    if (compute.has(name)) return state.saved || ready || state.groups.has("compute");
    if (visuals.has(name)) return state.groups.has("visuals");
    return true;
  });
}

export function leanGuidance(names: ReadonlySet<string>) {
  return [
    "Call only currently offered tools. session_info(tool_group=compute|visuals|management) reveals that group for three idle turns.",
    "Saved results or a ready plan reveal local compute. Request visuals only for schema and provenance diagrams.",
    names.has("execute_code") && "Python requires a ready plan.",
    "Never add a plan for a simple lookup just to unlock tools. Request management for snapshot edits or explicit job actions."
  ].filter(Boolean).join("\n");
}

export interface ToolFootprint { count: number; schema_bytes: number; declaration_bytes: number; names?: string[]; output_limit?: number }
/** Only tool declaration metadata and aggregate sizes; never request headers, messages, arguments or credentials. */
export function toolFootprint(payload: unknown): ToolFootprint | undefined {
  if (!payload || typeof payload !== "object") return;
  const request = payload as Record<string, unknown>;
  if (request.tools !== undefined && !Array.isArray(request.tools)) return;
  const tools = request.tools ?? [];
  const declarations = tools.flatMap(item => Array.isArray(item?.functionDeclarations) ? item.functionDeclarations : [item]);
  const schemas = declarations.map(item => item?.function?.parameters ?? item?.parameters ?? item?.input_schema ?? item?.parametersJsonSchema);
  if (schemas.some(value => !value)) return;
  const names = declarations.map(item => item?.function?.name ?? item?.name).filter((name): name is string => typeof name === "string");
  const limit = request.max_tokens ?? request.max_completion_tokens ?? request.max_output_tokens;
  return { count: declarations.length, schema_bytes: Buffer.byteLength(JSON.stringify(schemas)),
    declaration_bytes: Buffer.byteLength(JSON.stringify(tools)), names, ...(typeof limit === "number" && { output_limit: limit }) };
}
