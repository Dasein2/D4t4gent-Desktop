/** Wire values used by both ends. Model-defined actions have no host capabilities. */
export type LiveScalar = number | boolean | string;
export type LiveState = Record<string, LiveScalar>;
export interface LiveControl { label?: string; unit?: string; options?: string[] }
export interface LiveBinding { id: string; fields: string[] }
export const WEB_RESULT_LIMIT = 6;
export const LEGACY_RESULT_LIMIT = 4;
/** Native HTML fragments never share the application's document or JS environment. */
export const chartTypes = ["bar","line","area","pie","donut","scatter","funnel","heatmap","table","metric"] as const;
export interface BoundFigure {
  kind: typeof chartTypes[number];
  dataset: number;
  title: string;
  x: string;
  y: string[];
  row?: number;
  series?: string;
  fallback?: "fields" | "incompatible" | "missing";
}
export interface WebBlock {
  /** UTF-16 insertion point in the validated answer, never a second copy of the prose. */
  at: number;
  /** Canonical Open Intelligent UI markup. ResultView slots index this block’s verified figures. */
  iui?: string;
  html: string;
  css: string;
  js: string;
  figures: BoundFigure[];
  inputs: Record<string, string>;
  pending?: boolean;
  /** Only set on server-rebuilt blocks. Never a model-supplied message. */
  missingTables?: number;
}
export interface LiveProgram {
  web?: WebBlock[];
  legacyTable?: boolean;
  version: 1;
  program: string;
  states: LiveState;
  controls?: Record<string, LiveControl>;
  binding?: LiveBinding;
  additional?: LiveBinding[];
}

export function liveBindings(live: LiveProgram): LiveBinding[] {
  return live.binding ? [live.binding, ...(live.additional ?? [])] : [];
}

export const liveTags = new Set([
  "fragment", "box", "row", "column", "grid", "card", "stack", "group", "section", "title", "heading", "text", "note", "label",
  "strong", "badge", "divider", "details", "button", "slider", "choice", "select", "tabs", "toggle", "checkbox", "input",
  "number", "metric", "value", "progress", "bars", "chart", "linechart", "table", "cell", "source",
  "svg", "rect", "line", "circle", "path", "ellipse", "polygon", "polyline", "g",
]);

export function validKey(key: string) {
  return /^[a-zA-Z][a-zA-Z0-9_]{0,39}$/.test(key) && !Object.hasOwn(Object.prototype, key) && key !== "prototype";
}
export function validScalar(v: unknown): v is LiveScalar {
  return typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER)
    || (typeof v === "string" && v.length <= 120 && !/[\u0000-\u001f\u007f]/.test(v));
}

/** The client can only send choices, never rows, code, binding paths, or trusted computed amounts. */
export function liveState(defaults: LiveState, input: unknown, rowCount?: number): LiveState | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input)) return;
  // Defaults are model-authored too. A removed summary row is never a valid selection,
  // including on the first render or when a partial input omitted the selector.
  const state = { ...defaults, ...input };
  const entries = Object.entries(state);
  if (entries.length > 16) return;
  for (const [name, v] of entries) {
    if (!validKey(name) || !Object.hasOwn(defaults, name) || !validScalar(v) || typeof v !== typeof defaults[name]) return;
    if (name === "selected" && rowCount !== undefined && (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v >= rowCount)) return;
  }
  return state;
}
