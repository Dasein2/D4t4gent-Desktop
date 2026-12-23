import type { TaskRecord } from "./runtime.js";
import type { ResultMeta } from "../results/store.js";
import type { WebSource } from "../presentation/live/answer-envelope.js";
import { liveBindings, type BoundFigure, type LiveBinding, type LiveProgram } from "../presentation/live/protocol.js";
import { requestedFigures } from "./completion.js";
import { tableOnly, tableRequest } from "./table-request.js";

type Request = ReturnType<typeof requestedFigures>;

// Never infer a projection from the last result, an upload, an inherited session
// or a model-supplied ID. The binder still rechecks access, lineage and cells.
export function missingSource(task: TaskRecord, answer: string, results: ResultMeta[],
    observed: ReadonlyMap<string, readonly string[]>, web?: WebSource[]): WebSource[] | undefined {
  if ((!answer && !web) || task.analysis_review || task.deliveries?.failed || task.deliveries?.queryFailed ||
      observed.size !== 1 || task.attachments?.length || task.context?.selected_view || task.context?.recovery) return;
  const { chart, table: explicitTable, noTable } = requestedFigures(task);
  const table = !noTable && (explicitTable || !!tableRequest(task));
  if (!chart && !table) return;
  const part = web?.[0];
  if (web && (web.length !== 1 || !part?.iui || !part.closed || /\bdata\b|\bres_/i.test(part.source))) return;
  if (!part && (/\x60{3}|~{3}|<\w|^data\b/im.test(answer) ||
      (/交互|interactive/i.test(task.goal) && !(table && tableOnly(task.goal) && task.reused_results?.length)))) return;

  const [id, fields] = [...observed][0]!;
  if (!task.results.includes(id) || !fields.length || fields.length > (table ? 12 : chart === "heatmap" ? 3 : 2) ||
      new Set(fields).size !== fields.length || fields.some(f => !f || /[\x00-\x1f<>\x60]/.test(f))) return;
  const meta = results.find(r => r.id === id && r.sessionId === task.session_id);
  if (!meta || meta.error || meta.business || meta.synthetic || meta.upload || meta.truncated !== "none" ||
      meta.privacy?.masked_columns.length || meta.rowCount < 1 || meta.rowCount > 500) return;
  // A table follow-up can reuse a narrower, reordered projection of the published view.
  if (table && task.reused_results?.includes(id) && tableOnly(task.goal)) {
    if (!fields.every(f => meta.columns.filter(c => c.name === f).length === 1)) return;
  } else if (meta.columns.length !== fields.length || !meta.columns.every((c,i) => c.name === fields[i])) return;
  if ([...answer.matchAll(/\bres_\w+/gi)].some(m => m[0] !== id)) return;
  const source = "data " + id + " " + JSON.stringify(fields) + "\n" + (part?.source ?? "<DataTable/>");
  return [{ iui: true, source, at: part?.at ?? answer.length, closed: true }];
}

// A missing heatmap can be reconstructed only when time, category and
// measure are unambiguous. Empty dimensions and duplicate cells are checked on bind.
function temporal(column: ResultMeta["columns"][number]) {
  return /^(?:date|datetime|timestamp|timestamptz)$/i.test(column.type)
    || /(?:^|_)(?:day|date|month|year)$|日期|月份|年份/i.test(column.name);
}

// Only fill a missing chart for a simple, typed dimension/measure projection.
// A percentage, grouping, denominator or aggregation cannot be inferred here.
function simpleChart(request: Request, binding: LiveBinding, meta: ResultMeta | undefined): BoundFigure | undefined {
  if (!meta || binding.fields.length !== (request.chart === "heatmap" ? 3 : 2) || meta.truncated !== "none" || meta.synthetic) return;
  const columns = meta.columns.filter(c => binding.fields.includes(c.name));
  const measures = columns.filter(c => /^(?:u?int[248]?|numeric|decimal|newdecimal|float[48]?|double|tiny|short|long|longlong|int24)$/i.test(c.type));
  if (columns.length !== binding.fields.length || measures.length !== 1) return;
  const measure = measures[0]!, dimension = columns.find(c => c !== measure)!;
  if (/(?:^|_)id$|编号|编码|序号/i.test(measure.name)) return;
  if (request.chart === "heatmap") {
    const dims = columns.filter(c => c !== measure);
    const dates = dims.filter(temporal);
    if (dates.length !== 1 || temporal(measure)) return;
    const category = dims.find(c => c !== dates[0])!;
    return {kind:"heatmap",dataset:0,title:"",x:dates[0]!.name,y:[category.name,measure.name]};
  }
  const date = temporal(dimension);
  const kind = request.chart === "any" ? (date ? "line" : "bar") : request.chart;
  if (kind !== "bar" && !((kind === "line" || kind === "area") && date && meta.rowCount > 1)) return;
  return { kind, dataset: 0, title: "", x: dimension.name, y: [measure.name] };
}

export function completeIui(task: TaskRecord, live: LiveProgram, results: ResultMeta[], fromProse: boolean) {
  const blocks = live.web;
  if (!blocks?.length || blocks[0]?.iui === undefined || !live.binding) return;
  const request = requestedFigures(task);
  const figures = blocks.flatMap(b => b.figures);
  const plots = figures.filter(f => f.kind !== "table" && f.kind !== "metric");
  const bindings = liveBindings(live);
  if (task.deliveries?.failed || task.deliveries?.queryFailed) return;
  const append = (figure: BoundFigure) => {
    if (figures.length >= 8) return;
    const block = blocks.at(-1)!;
    block.iui += '\n<ResultView slot="' + block.figures.length + '"/>';
    block.figures.push(figure);
    figures.push(figure);
  };
  const plannedChart = !figures.length && !request.table && (task.context?.visualization || task.analysis_plan?.delivery === "chart");
  if ((request.chart || plannedChart) && !plots.length && !figures.some(f => f.fallback)) {
    const chart = bindings.length === 1 && simpleChart(request, live.binding, results.find(r => r.id === live.binding!.id));
    if (chart) {
      if (fromProse && !request.table) Object.assign(figures[0]!, chart);
      else append(chart);
    } else {
      const table = figures.find(f => f.kind === "table");
      if (table) table.fallback = "missing";
      else if (bindings.length === 1 && !request.noTable)
        append({ kind: "table", dataset: 0, title: "", x: live.binding.fields[0]!, y: [], fallback: "missing" });
    }
  }
  // Augment a valid chart in its surface; never replace it with a second answer.
  if (request.table && !figures.some(f => f.kind === "table")) {
    const datasets = new Set(figures.map(f => f.dataset));
    if (!datasets.size && bindings.length === 1) datasets.add(0);
    for (const dataset of datasets)
      append({ kind: "table", dataset, title: "", x: bindings[dataset]!.fields[0]!, y: [] });
  }
}

/** Remove unwanted tables only from the compiler's canonical slots, before a
 * second, fully authorized stage. A discarded candidate never reaches clients. */
export function pruneTables(live: LiveProgram, noTable: boolean) {
  let changed = false;
  const seen = new Set<number>();
  for (const block of live.web ?? []) {
    const indexes = new Map<number, number>();
    block.figures = block.figures.filter((figure, index) => {
      if (figure.kind === "table") {
        if (noTable || (seen.has(figure.dataset) && !figure.title)) {
          changed = true;
          return false;
        }
        seen.add(figure.dataset);
      }
      indexes.set(index, indexes.size);
      return true;
    });
    block.iui = block.iui?.replace(/<ResultView slot="(\d+)"\/>/g, (_, index) =>
      indexes.has(+index) ? '<ResultView slot="' + indexes.get(+index) + '"/>' : "");
  }
  return changed;
}
