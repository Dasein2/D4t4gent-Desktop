import { createHash } from "node:crypto";
import type { CreateSurfaceMessage, UpdateDataModelMessage } from "@a2ui/web_core/v1_0";
import type { TaskRecord } from "../agent/runtime.js";
import { checkAnalysisAnswer, type AnalysisReview } from "../agent/analysis-workflow.js";
import { AppError } from "../errors.js";
import { A2UIAdapter } from "./adapter.js";
import type { Binding, DataBindingResolver } from "./bindings.js";
import type { InteractionRequest, PresentationView } from "./interaction.js";
import { dataManifest, requireUI, type PresentationSpec } from "./spec.js";
import { LEGACY_RESULT_LIMIT, liveBindings, liveState, type LiveProgram } from "./live/protocol.js";
import { validateFigures } from "./live/web.js";

export interface SavedPresentation {
  /** Compiled code is inert here. Only the isolated browser VM can interpret this envelope. */
  live?: LiveProgram;
  surface_id: string;
  /** Immutable spec version; 1 for every Phase 4 record. */
  revision: number;
  spec: PresentationSpec;
  digest: string;
  /** Historical snapshots were compiled without column annotations. */
  hasColumnLabels?: true;
  limitations?: string[];
  view?: PresentationView;
}
/** Whether a revision reuses the saved data (visual), binds new source rows (data) or computed results (analysis). */
export type PresentationChange = "visual" | "data" | "analysis";
export interface StagedPresentation {
  saved: SavedPresentation;

  message: CreateSurfaceMessage;
  change: PresentationChange;
  /** A2UI updates from the previous revision, when the component envelope is unchanged. */
  patch?: UpdateDataModelMessage[];
  base_revision: number;
}
export interface PresentationSnapshot {
  status: "preview" | "published";
  revision: number;
  base_revision: number;
  /** `state` only moves the saved view state: the client already holds the right revision's messages. */
  mode: "replace" | "patch" | "state";
  messages: (CreateSurfaceMessage | UpdateDataModelMessage)[];
  review: AnalysisReview;
  view: PresentationView;
  change: PresentationChange;
}

const EMPTY_VIEW: PresentationView = {};
export function canPublish(task: TaskRecord) {
  return task.status === "succeeded" || (task.status === "incomplete" && task.error?.code === "TABLE_PARTIAL");
}
export const ILLUSTRATION_SCOPE: AnalysisReview = { status: "limited", refs: [], limitations: ["交互演示，不代表实际观测结果"] };

export function presentationScope(task: TaskRecord, saved: SavedPresentation): AnalysisReview {
  if (task.analysis_review) return task.analysis_review;
  if (!saved.live?.binding) return ILLUSTRATION_SCOPE;
  const limitations = saved.limitations ?? [];
  return { status: limitations.length ? "limited" : "supported", limitations, refs: [] };
}

export class PresentationRuntime {
  private adapter = new A2UIAdapter();
  constructor(private resolver: DataBindingResolver) {}


  private async compile(owner: string, task: TaskRecord, live: LiveProgram, includeLabels = true) {
    const { analysis_review: review, analysis_plan: plan } = task;
    const bindings = liveBindings(live);
    requireUI(live.web || bindings.length <= LEGACY_RESULT_LIMIT, "Too many legacy bindings");
    const restricted = task.context?.restricted_result_id ?? (task.visual_plan?.allow_query === false
      ? task.context?.visualization?.result_id : undefined);
    if (restricted || task.visual_plan?.allow_query === false)
      requireUI(bindings.length === 1 && bindings[0]?.id === restricted, "Use only the authorized result");
    const spec = dataManifest(live);
    if (!live.binding) {
      requireUI(!review && !plan && !task.context?.recovery && !live.additional && !task.results?.length && !task.result_sources?.length,
        "This turn needs a data binding");
      requireUI(liveState(live.states, {}), "Invalid initial state");
      return { ...this.materialize(owner, task, spec, [], live), tables: [], sources: [], limitations: [] };
    }
    if (task.result_sources) {
      requireUI(plan?.scope_status !== "needs_clarification" && bindings.every(b => task.result_sources!.includes(b.id)),
        "Use only the results available to this task");
    } else if (!review || plan?.scope_status !== "ready") {
      throw new AppError("RESULT_FAILED", "Missing saved source information");
    }
    const data = await this.resolver.resolve(owner, task.session_id, review, bindings, includeLabels);
    validateFigures(live, data.tables);
    requireUI(liveState(live.states, {}, data.tables[0]!.rows.length), "Invalid initial state");
    return { ...this.materialize(owner, task, spec, data.tables, live), ...data };
  }

  private materialize(owner: string, task: TaskRecord, spec: PresentationSpec, tables: Binding[], live: LiveProgram) {
    const surface_id = "ui_" + task.id;
    const message = this.adapter.compile(surface_id, spec, tables, live);
    const encoded = JSON.stringify(message);
    if (Buffer.byteLength(encoded) > (live.web ? 768 : 600) * 1024) {
      throw new AppError("INVALID_INPUT", "Presentation response exceeds " + (live.web ? 768 : 600) + " KiB");
    }
    // Preserve the stored digest of [owner, session, plan, review, message] without serializing rows twice.
    const prefix = JSON.stringify([owner, task.session_id, task.analysis_plan, task.analysis_review]).slice(0, -1);
    const digest = createHash("sha256").update(prefix).update(",").update(encoded).update("]").digest("hex");
    return { surface_id, spec, digest, message };
  }

  private snapshot(status: "preview" | "published", saved: SavedPresentation, base: number,
    messages: (CreateSurfaceMessage | UpdateDataModelMessage)[], change: PresentationChange, task: TaskRecord): PresentationSnapshot {
    const review = presentationScope(task, saved);
    return {
      status, revision: saved.revision, base_revision: base,
      mode: !messages.length ? "state" : "updateDataModel" in messages[0]! ? "patch" : "replace",
      messages, review, view: saved.view ?? EMPTY_VIEW, change,
    };
  }


  async stageLive(owner: string, task: TaskRecord, live: LiveProgram, previous?: SavedPresentation): Promise<StagedPresentation> {
    requireUI(task.context?.recovery !== "verify", "A citation check cannot publish a view");
    if (task.status !== "running") throw new AppError("NO_ACTIVE_TASK", "A running task is required");
    const compiled = await this.compile(owner, task, live);
    const before = new Set(previous?.live ? liveBindings(previous.live).map(b => b.id) : []);
    const added = compiled.sources.filter(source => !before.has(source.id));
    const change: PresentationChange = added.some(source => source.computed) ? "analysis" : added.length ? "data" : "visual";
    let patch: UpdateDataModelMessage[] | undefined;
    // A program patch is safe only while every reauthorized projection still reproduces the base digest.
    if (previous?.live && previous.surface_id === compiled.surface_id
      && JSON.stringify(liveBindings(previous.live)) === JSON.stringify(liveBindings(live))
      && this.materialize(owner, task, previous.spec, compiled.tables, previous.live).digest === previous.digest) {
      patch = this.adapter.programPatch(compiled.surface_id, live);
    }
    const saved = { surface_id: compiled.surface_id, revision: (previous?.revision ?? 0) + 1, spec: compiled.spec,
      ...(compiled.tables.some(table => table.captions) && { hasColumnLabels: true as const }),
      digest: compiled.digest, live, ...(compiled.limitations?.length && { limitations: compiled.limitations }) };
    return { saved, message: compiled.message, change, patch, base_revision: previous?.revision ?? 0 };
  }

  private async restore(owner: string, task: TaskRecord, saved: SavedPresentation) {
    if (!saved.live) throw new AppError("FEATURE_UNSUPPORTED", "此历史视图已停用，正文和原始结果仍可查看。");
    const current = await this.compile(owner, task, saved.live, saved.hasColumnLabels === true);
    if (current.digest !== saved.digest || current.surface_id !== saved.surface_id ||
        JSON.stringify(current.spec) !== JSON.stringify(saved.spec) ||
        !liveState(saved.live.states, saved.view?.inputs ?? {}, current.tables[0]?.rows.length)) {
      throw new AppError("RESULT_FAILED", "Presentation evidence changed");
    }
    return current;
  }

  /** Recheck authorization and the original evidence before either reading or changing a published view. */
  private async published(owner: string, task: TaskRecord, saved?: SavedPresentation) {
    if (!saved || !Number.isInteger(saved.revision) || saved.revision < 1 || task.surface_id !== saved.surface_id
      || !canPublish(task) || !task.answer
      || (!task.result_sources && !checkAnalysisAnswer(task.analysis_plan, task.analysis_review, task.answer).ok)) {
      throw new AppError("TASK_NOT_FOUND", "No published presentation for this task");
    }
    const current = await this.restore(owner, task, saved);
    return { saved, current };
  }

  async read(owner: string, task: TaskRecord, saved?: SavedPresentation): Promise<PresentationSnapshot> {
    const published = await this.published(owner, task, saved);
    return this.snapshot("published", published.saved, 0, [published.current.message], "visual", task);
  }

  /** A running task's proposed view includes authorized result data. */
  async preview(owner: string, task: TaskRecord, saved: SavedPresentation): Promise<PresentationSnapshot> {
    if (task.status !== "running" || !Number.isInteger(saved.revision) || saved.revision < 1) {
      throw new AppError("TASK_NOT_FOUND", "No staged presentation for this task");
    }
    const current = await this.restore(owner, task, saved);
    return this.snapshot("preview", saved, 0, [current.message], "visual", task);
  }

  async interact(owner: string, task: TaskRecord, saved: SavedPresentation, request: InteractionRequest) {
    const { current } = await this.published(owner, task, saved);
    requireUI(saved.live && request.action === "state", "Only program inputs can change in this view");
    const inputs = liveState(saved.live.states, request.values, current.tables[0]?.rows.length);
    requireUI(inputs, "Unexpected input name, type or selection");
    const next = { ...saved, revision: saved.revision + 1, view: { inputs } };
    return { saved: next, snapshot: this.snapshot("published", next, saved.revision, [], "visual", task) };
  }
}
