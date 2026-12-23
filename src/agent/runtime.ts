import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
  type AgentSession,
} from "@earendil-works/pi-coding-agent";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { AppConfig, ThinkingLevel } from "../config.js";
import type { ConnectionConfig } from "../db/types.js";
import { DbSession, type DbOperation } from "../db/session.js";
import type { SourceRequest } from "../db/source-operations.js";
import { AppError, isAppError } from "../errors.js";
import type { CalculationFile } from "../results/batches.js";
import type { ResultMeta, ResultStore } from "../results/store.js";
import type { AnalysisRuntime } from "../analysis/execution/runtime.js";
import { sha256 } from "../analysis/execution/protocol.js";
import { canPublish, presentationScope, type PresentationRuntime, type SavedPresentation, type StagedPresentation } from "../presentation/runtime.js";
import { compileLive, livePrefixLength, splitLiveAnswer, SOURCE_LIMIT } from "../presentation/live/compiler.js";
import { compileIui } from "../presentation/live/iui.js";
import { compileWeb, normalizeGeneratedWeb } from "../presentation/live/web.js";
import { liveBindings, type LiveProgram } from "../presentation/live/protocol.js";
import { tableProgram, tableSections } from "../presentation/live/table-recovery.js";
import { WEB_LIMIT, type WebSource } from "../presentation/live/answer-envelope.js";
import { liveGuidance, liveNextStep, allowsInteractiveAnswer } from "./interactive-answer.js";
import { prepareViewRepair } from "./view-repair.js";
import type { AnalysisWorkspace, WorkspaceQuery } from "../analysis/workspace.js";
import { TaskSkills, type SkillRegistry } from "../skills/registry.js";
import type { ArtifactService } from "../artifacts/service.js";
import type { DiagramArtifact, DiagramRequest } from "../artifacts/diagram-types.js";
import { buildSystemPrompt } from "./prompts.js";
import { authorizeRestrictedTool, restrictedToolAllowed } from "./task-context.js";
import { acceptsMarkdownTable, hasTable, needsTable, isVisualChange, localTools, missingDelivery, requestedFigures, requiresProgram, type Deliveries } from "./completion.js";
import { completeIui, missingSource, pruneTables } from "./iui-delivery.js";
import { tableOnly, tableRequest } from "./table-request.js";
import { modelTool } from "./model-schema.js";
import { leanGuidance, selectModelTools, projectTools, toolFootprint, ToolLeases, type ToolFootprint, type ToolGroup } from "./tool-profile.js";
import { createDatabaseTools, selectTools, toolCatalog, SOURCE_TOOLS, type ToolInfo, type ToolRuntime } from "./tools.js";
import { EventBroker, type TaskEvent } from "./events.js";
import { supportsImageInput, type ModelHandle } from "./model.js";
import {
  attachmentContext, attachmentMarker, importAttachments, safeAttachmentError, type PreparedAttachments, type TaskAttachment,
} from "./task-attachments.js";
import type { HistoryStore } from "./history.js";
import { taskActivity, type ActivitySummary } from "./task-activity.js";
import { generateSessionTitle, type GeneratedSessionTitle } from "./session-title.js";
import type { GlossaryStore } from "../glossary/store.js";
import type { GlossaryHit } from "../glossary/types.js";
import { withGlossaryPrompt } from "../glossary/match.js";
import { businessContextPrompt, contextSummary } from "../business-context/store.js";
import type { BusinessContextFile } from "../business-context/types.js";
import { promptWithContext, viewSelection, type TaskContext, type TaskContextInput } from "./task-context.js";
import { ASK_USER, CLARIFICATION_WAIT_MS, MAX_CLARIFICATIONS, clarificationPrompt, isFreeTextOption, type ClarificationAnswer, type TaskClarification } from "./clarification.js";
import type { AnalysisPlan, AnalysisPlanInput, AnalysisReview } from "./analysis-workflow.js";
import { classifyViewError, describeTaskError, type TaskErrorInfo, type ViewIssue } from "./task-errors.js";
import { recoveryEvidence, recoveryPlan, VERIFY_TOOLS } from "./review-recovery.js";

export type TaskStatus = "queued" | "running" | "waiting_for_user" | "succeeded" | "failed" | "cancelled" | "incomplete";

export interface TaskUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
}

export interface TaskRecord {
  attachments?: TaskAttachment[];
  context?: TaskContext;
  glossary_hits?: GlossaryHit[];
  id: string;
  session_id: string;
  goal: string;
  status: TaskStatus;
  created_at: string;
  started_at?: string;
  finished_at?: string;
  /** Classified when the task finishes: category, plain-language title and next step ride along with the raw code and message. */
  error?: TaskErrorInfo;
  usage?: TaskUsage;
  tool_footprint?: ToolFootprint[];
  turns: number;
  queries_used: number;
  execution_ms?: number;
  waiting_ms?: number;
  clarifications?: TaskClarification[];
  analysis_plan?: AnalysisPlan;
  /** Read-only scope on historical requests that prohibited additional queries. */
  visual_plan?: { allow_query: boolean; metric: string; charts: string[] };
  /** Historical evidence receipt, never required or generated for new answers. */
  analysis_review?: AnalysisReview;
  /** Server-observed result handles for direct visual binding. Absent on legacy tasks. */
  result_sources?: string[];
  deliveries?: Deliveries;
  original_goal?: string;
  recovery_results?: string[];
  evidence_status?: "sourced" | "bound" | "reviewed" | "limited" | "unverified";
  surface_id?: string;
  results: string[];
  reused_results?: string[];
  business_results?: string[];
  /** Chart artifacts produced by this task, in creation order. */
  artifacts?: string[];
  calculation_files?: CalculationFile[];
  diagrams?: string[];
  /** Last non-empty assistant message; the report a polling client can read without SSE. */
  answer?: string;
  /** UI execution-process summary; optional for older saved tasks. */
  activity?: ActivitySummary;
  operations?: Partial<Record<DbOperation["kind"], { count: number; duration_ms: number }>>;
  source_requests?: Partial<Record<SourceRequest["kind"], { count: number; duration_ms: number }>>;
  source_recovery?: { code: "SESSION_UNAVAILABLE"; in_flight: string[]; in_flight_requests?: number[] };
}

interface QueueItem {
  record: TaskRecord;
  resumed?: boolean;
}

type QuestionInput = Pick<TaskClarification, "question" | "impact" | "options">;
type StagedQuestion = QuestionInput & { id: string; kind: "follow_up" };

interface FinalAssistantMessage {
  web?: WebSource[];
  liveSource?: string;
  viewIssue?: ViewIssue;
  stopReason?: string;
  errorMessage?: string;
  text: string;
  hasTools: boolean;
}

const TASK_ID = () => `task_${randomUUID().replace(/-/g, "").slice(0, 20)}`;

/**
 * One analysis session = one pinned database connection + one pi agent session.
 * Database work is serialised by DbSession; tasks are serialised here.
 */
export class AnalysisSession {
  private constructor(
    readonly id: string,
    readonly ownerKey: string,
    readonly db: DbSession,
    private readonly agent: AgentSession,
    readonly tools: readonly ToolInfo[],
    private readonly broker: EventBroker,
    private readonly app: AppConfig,
    private readonly sessionRef: { current?: TaskRecord },
    private readonly artifacts: ArtifactService,
    readonly businessContextScope: string,
    private readonly contextRef: { files: BusinessContextFile[]; prompt: string },
    private readonly history?: HistoryStore,
    private readonly glossary?: GlossaryStore,
    readonly assetRef?: string,
    private readonly python?: AnalysisRuntime,
    private readonly skillsRevision?: string,
    private readonly resultStore?: ResultStore,
    private readonly presentation?: PresentationRuntime,
    private readonly workspace?: AnalysisWorkspace,
  ) {}

  readonly createdAt = new Date();
  private lastUsedAt = new Date();
  private closed = false;
  private draining = false;
  private changingModel = false;
  private runningSavedQuery = false;
  private modelReady = true;
  private modelSelection?: { provider: string; modelId: string; thinkingLevel?: ThinkingLevel };
  private current?: TaskRecord;
  /** Last valid staged view of the running task, bound to the evidence review that authorized it. */
  private staged?: { task: TaskRecord; review: AnalysisReview | undefined; staged: StagedPresentation };
  private liveBuffer = "";
  private liveOffset = 0;
  private liveEpoch = 0;
  private liveBusy = false;
  private liveCount = 0;
  private liveAt = 0;
  private liveLength = 0;
  private clarificationTimer?: ReturnType<typeof setTimeout>;
  private stagedQuestion?: StagedQuestion;
  private readonly queue: QueueItem[] = [];
  private readonly tasks = new Map<string, TaskRecord>();
  private readonly uploads = new WeakMap<TaskRecord, PreparedAttachments>();
  private settledResolve?: (aborted: boolean) => void;
  private abortRequested = false;
  private timedOut = false;
  private taskDeadline = 0;
  private turns = 0;
  private settledAborted = false;
  private finalMessage?: FinalAssistantMessage;
  private viewRepair?: { source?: string; web?: WebSource[]; rejected?: boolean };
  private continuation?: string;
  private readonly sourceColumns = new Map<string, readonly string[]>();
  private readonly requestedGroups = new ToolLeases();
  private savedAvailable = false;
  private readonly sourceInFlight = new Set<string>();
  private readonly sourceRequestsInFlight = new Set<number>();
  private sharedAssetFailure?: { code: string; message: string };
  /** Display name of the session, persisted with the snapshot; null until generated or renamed. */
  private title?: string;

  static async create(options: {
    config: ConnectionConfig;
    app: AppConfig;
    results: ResultStore;
    artifacts: ArtifactService;
    createDiagram?: (sessionId: string, request: DiagramRequest) => Promise<DiagramArtifact>;
    model: ModelHandle;
    broker: EventBroker;
    ownerKey: string;
    history?: HistoryStore;
    glossary?: GlossaryStore;
    sessionId?: string;
    shared?: import("../db/shared-assets.js").SharedConnectionAccess;
    assetRef?: string;
    title?: string;
    modelSelection?: { provider: string; modelId: string; thinkingLevel?: ThinkingLevel };
    businessContext: { scope: string; files: BusinessContextFile[] };
    presentation?: PresentationRuntime;
    workspace?: AnalysisWorkspace;
    python?: AnalysisRuntime;
    workspaceList?: (sessionId: string, input: WorkspaceQuery) => Promise<Record<string, unknown>>;
    skills?: SkillRegistry;
    skillsRevision?: string;
  }): Promise<AnalysisSession> {
    const { app, config, broker } = options;
    const db = await DbSession.open({ config, app, results: options.results, sessionId: options.sessionId, shared: options.shared });
    const cwd = join(app.dataDir, "workspaces", db.id);
    const files = options.businessContext.files;
    const contextRef = { files, prompt: businessContextPrompt(files) };
    const sessionRef: { current?: TaskRecord } = {};
    let session: AgentSession;
    let tools: ToolInfo[];
    let analysis: AnalysisSession;
    const python = options.python;
    const skills = options.skills;
    let taskSkills: TaskSkills | undefined;
    try {
      await mkdir(cwd, { recursive: true });
      const toolRuntime: ToolRuntime = {
        db,
        budgets: app.budgets,
        artifacts: options.artifacts,
        intelligentUI: Boolean(app.intelligentUI && options.presentation),
        canvasesEnabled: Boolean(app.intelligentUI && options.presentation && app.uiEvents && app.persistentCanvases),
        interactiveAnswer: () => Boolean(sessionRef.current && analysis.canCompose(sessionRef.current)),
        createDiagram: options.createDiagram ? request => options.createDiagram!(db.id, request) : undefined,
        currentTaskId: () => sessionRef.current?.id,
        targetScope: () => sessionRef.current?.context?.target_scope,
        taskStatus: () => sessionRef.current ? { ...sessionRef.current } : { status: "idle" },
        cancelActive: () => db.cancel(),
        askUser: (input) => analysis.stageClarification(input),
        analysisPlan: () => sessionRef.current?.analysis_plan,
        analysisWaiting: () => Boolean(analysis.stagedQuestion),
        setAnalysisPlan: input => analysis.setAnalysisPlan(input),
        recoveryMode: () => sessionRef.current?.context?.recovery,
        authorizeTaskTool: (name, input) => {
          if (analysis.viewRepair) throw new AppError("FORBIDDEN", "修复图表时禁止调用工具。");
          const task = sessionRef.current;
          if (task?.context?.restricted_result_id) {
            db.assertAssetAccess();
            authorizeRestrictedTool(task, name, input);
          }
          if (task?.context?.recovery === "continue") {
            db.assertAssetAccess?.();
            if (!CONTINUE_TOOLS.has(name)) throw new AppError("FORBIDDEN", "继续分析只允许使用已存结果。");
          }
          if (task?.context?.recovery !== "verify") return;
          db.assertAssetAccess?.();
          const parent = analysis.getTask(task.context.reply_to!);
          if (!VERIFY_TOOLS.has(name) || (name === "result_read" && !recoveryEvidence(parent).results.has((input as { result_id: string }).result_id)))
            throw new AppError("FORBIDDEN", "仅允许核对原回答的已保存依据。");
        },
        sourceBlocked: () => Boolean(sessionRef.current?.source_recovery) || db.snapshot().status === "unavailable",
        workspaceList: options.workspaceList ? input => options.workspaceList!(db.id, input) : undefined,
        loadSkill: skills ? (callId, input) => {
          const task = sessionRef.current;
          if (!task || task.status !== "running" || analysis.closed || analysis.abortRequested || analysis.timedOut) {
            throw new AppError("NO_ACTIVE_TASK", "Skills can only be loaded for a running task");
          }
          if (taskSkills?.task.taskId !== task.id) {
            taskSkills = new TaskSkills(skills, { ownerKey: options.ownerKey, sessionId: db.id, taskId: task.id }, join(app.dataDir, "audit"));
          }
          return taskSkills.load(callId, input);
        } : undefined,
        science: python?.science,
        coreTools: Boolean(app.coreTools && options.workspaceList),
        revealGroup: app.leanTools && options.workspaceList ? group => {
          if (sessionRef.current?.status !== "running") throw new AppError("NO_ACTIVE_TASK", "Missing active task");
          analysis.requestedGroups.grant(group, analysis.turns);
        } : undefined,
        executeCode: python ? (toolCallId, input, signal) => {
          const task = sessionRef.current;
          if (!task || task.status !== "running") throw new AppError("NO_ACTIVE_TASK", "Python requires a running task");
          const version = db.shared?.version;
          if (db.shared && version === undefined) throw new AppError("ASSET_CHANGED", "The shared asset version is unavailable");
          return python.execute({
            ownerKey: options.ownerKey, sessionId: db.id, taskId: task.id, toolCallId, deadline: analysis.taskDeadline,
            asset: db.shared && version !== undefined ? { ref: db.shared.ref, version } : undefined,
            assertActive: () => {
              if (analysis.closed || analysis.abortRequested || sessionRef.current !== task || task.status !== "running") {
                throw new AppError("TASK_CANCELLED", "The Python execution no longer has an active task");
              }
              if (analysis.timedOut) throw new AppError("TASK_TIMEOUT", "The task execution budget has expired");
              db.assertAssetAccess();
            },
          }, input, signal);
        } : undefined,
      };
      const caps = db.capabilitiesView;
      const customTools = selectTools(createDatabaseTools(toolRuntime), caps);
      const modelTools = selectModelTools(customTools, Boolean(toolRuntime.coreTools));
      const modelNames = new Set(modelTools.map(tool => tool.name));
      tools = toolCatalog(modelTools);
      const settingsManager = SettingsManager.inMemory({ compaction: { enabled: true } });
      const resourceLoader = new DefaultResourceLoader({
        cwd,
        agentDir: join(app.dataDir, "pi", "agent"),
        settingsManager,
        noExtensions: true,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        noContextFiles: true,
        systemPrompt: buildSystemPrompt(caps, app.budgets, modelNames, toolRuntime.canvasesEnabled, !!(app.intelligentUI && options.presentation))
          + (skills ? "\n\n" + skills.prompt : "")
          + (toolRuntime.revealGroup ? "\n" + leanGuidance(modelNames) : app.compactTools ? "\nOnly tools currently declared are callable. A ready analysis_plan reveals enabled Python tools. Do not plan a simple lookup just to unlock tools." : ""),
        extensionFactories: [(pi) => {
          pi.on("before_provider_request", event => {
            const task = sessionRef.current;
            if (task?.status !== "running") return;
            const footprint = toolFootprint(event.payload);
            if (footprint) {
              if (app.measureTools) (task.tool_footprint ??= []).push(footprint);
              else task.tool_footprint = [footprint];
            }
          });
          // Pi snapshots executable tools for a prompt. Also filter the provider's
          // declarations on every turn; the tool wrapper blocks stale/in-flight calls.
          pi.on("context_with_system", ({ messages }) => {
            const sourceBlocked = sessionRef.current?.source_recovery || db.snapshot().status === "unavailable";
            const pythonBlocked = python && !python.available;
            const task = sessionRef.current;
            const activeSkills = task?.status === "running" && taskSkills?.task.taskId === task.id ? taskSkills : undefined;
            const lean = Boolean(toolRuntime.revealGroup && task);
            const compose = Boolean(task && analysis.canCompose(task));
            const verify = task?.context?.recovery === "verify";
            // Pi persists prompt() inputs. Project images only into this task's provider request.
            const images = task?.status === "running" ? analysis.uploads.get(task)?.images : undefined;
            const imageMessage = task && images?.length ? messages.findLast(message => message.role === "user" &&
              (typeof message.content === "string" ? message.content.endsWith(attachmentMarker(task.id))
                : message.content.some(part => part.type === "text" && part.text.endsWith(attachmentMarker(task.id))))) : undefined;
            return { messages: messages.map(message => {
              if (images && message === imageMessage && message.role === "user") {
                const parts = typeof message.content === "string" ? [{ type: "text" as const, text: message.content }] : message.content;
                return { ...message, content: [...parts, ...images] };
              }
              if (message.role === "system" && message.toolsAdded) {
                const allowed = message.toolsAdded.filter(tool => !(sourceBlocked && SOURCE_TOOLS.has(tool.name))
                  && restrictedToolAllowed(task, tool.name)
                  && (task?.context?.recovery !== "continue" || CONTINUE_TOOLS.has(tool.name))
                  && !(pythonBlocked && tool.name === "execute_code") && (!verify || VERIFY_TOOLS.has(tool.name)));
                return { ...message, toolsAdded: projectTools(allowed, {
                  lean, compact: Boolean(app.compactTools), plan: task?.analysis_plan, reviewed: !!task?.analysis_review,
                  saved: lean && analysis.savedAvailable, groups: lean ? analysis.requestedGroups.active(analysis.turns) : new Set<ToolGroup>(),
                  workerUnavailable: !!task?.deliveries?.worker_reason,
                }).map(tool => modelTool(tool, session?.model?.api ?? options.model.model.api)) };
              }
              if (compose && task && message === messages.at(-1) && message.role === "toolResult" && !message.isError) {
                const next = liveNextStep(task, message.toolName, analysis.columnsFor(task), requiresProgram(task));
                if (next) return { ...message, content: [...message.content, { type:"text" as const, text: "\n" + next }] };
              }
              if (activeSkills && message.role === "toolResult" && message.toolName === "skill_load"
                  && (message.details as { task_id?: string } | undefined)?.task_id === task?.id) {
                const body = activeSkills.body(message.toolCallId);
                if (body) return { ...message, content: [...message.content, { type: "text" as const, text: body }] };
              }
              return message;
            }) };
          });
          pi.on("message_end", ({ message }) => {
            if (message.role !== "assistant" || !message.errorMessage) return;
            const errorMessage = safeAttachmentError(message.errorMessage, sessionRef.current?.attachments);
            if (errorMessage !== message.errorMessage) return { message: { ...message, errorMessage } };
          });
          pi.on("before_agent_start", (event) => {
            // Provider-only projection. Do not retain reference bodies in Pi’s transcript.
            const task = sessionRef.current;
            const hits = task?.glossary_hits;
            const route = task && analysis.canCompose(task) ? liveGuidance(task) : "";
            if (!contextRef.files.length && !hits?.length && !route) return;
            const base = contextRef.files.length ? event.systemPrompt + "\n\n## Business Context\n" + contextRef.prompt : event.systemPrompt;
            return { systemPrompt: withGlossaryPrompt(base, hits) + (route ? "\n\n" + route : "") };
          });
        }],
      });
      await resourceLoader.reload();
      const created = await createAgentSession({
        cwd,
        agentDir: join(app.dataDir, "pi", "agent"),
        model: options.model.model,
        modelRuntime: options.model.runtime,
        thinkingLevel: app.model.thinkingLevel,
        sessionManager: SessionManager.continueRecent(cwd, join(app.dataDir, "conversations", db.id)),
        settingsManager,
        resourceLoader,
        noTools: "builtin",
        tools: [...modelNames],
        excludeTools: ["mcp__*"],
        customTools: modelTools,
      });
      session = created.session;
    } catch (error) {
      await db.close().catch(() => undefined);
      throw error;
    }

    analysis = new AnalysisSession(
      db.id,
      options.ownerKey,
      db,
      session,
      tools,
      broker,
      app,
      sessionRef,
      options.artifacts,
      options.businessContext.scope,
      contextRef,
      options.history,
      options.glossary,
      options.assetRef,
      options.python,
      options.skillsRevision ?? skills?.revision,
      options.results,
      options.presentation,
      options.workspace,
    );
    if (options.sessionId) {
      for (const task of options.history?.listTasks(db.id, options.ownerKey) ?? []) analysis.tasks.set(task.id, task);
    }
    analysis.title = options.title;
    analysis.modelReady = options.model.hasAuth;
    analysis.modelSelection = options.modelSelection;
    // Preserve Pi's existing hooks. The assistant message exposes the full batch, so
    // no sibling tool can start even if it precedes ask_user in the model's output.
    const beforeToolCall = session.agent.beforeToolCall;
    session.agent.beforeToolCall = async (context, signal) => {
      if (analysis.viewRepair) return { block: true, terminate: true, reason: "View repair cannot use tools." };
      if (context.toolCall.name !== ASK_USER &&
          (analysis.stagedQuestion || context.assistantMessage.content.some(part => part.type === "toolCall" && part.name === ASK_USER))) {
        return { block: true, terminate: true, reason: "Other tools cannot run in the same turn as ask_user." };
      }
      return beforeToolCall?.(context, signal);
    };
    const finishTurn = session.agent.finishTurn;
    session.agent.finishTurn = async (turn, signal) => {
      const decision = await finishTurn?.(turn, signal);
      if (analysis.viewRepair) return { action: "end" };
      if (!analysis.stagedQuestion) return decision || undefined;
      // End this Pi run after the tool results have been recorded, without aborting it.
      // A stale queued steer is not an answer to the pending question.
      if (session.pendingMessageCount) {
        session.clearQueue();
        if (analysis.current) broker.publish(analysis.current.id, "notice", { code: "CLARIFICATION_PENDING", text: "未送达的插入指令未执行。请在追问卡片中重新补充。" });
      }
      return { action: "end" };
    };
    analysis.agent.subscribe((event) => {
      analysis.mapEvent(event);
    });
    return analysis;
  }

  // ---------------------------------------------------------------- lifecycle

  get effectiveTools() {
    const blocked = this.db.snapshot().status === "unavailable" || Boolean(this.current?.source_recovery);
    return this.tools.filter(t => (this.current?.context?.recovery !== "verify" || VERIFY_TOOLS.has(t.name))
      && restrictedToolAllowed(this.current, t.name)
      && (this.current?.context?.recovery !== "continue" || CONTINUE_TOOLS.has(t.name))
      && !(blocked && SOURCE_TOOLS.has(t.name)) && (t.name !== "execute_code" || this.python?.available));
  }

  get isClosed(): boolean {
    return this.closed;
  }

  get imageInput(): boolean {
    return supportsImageInput(this.agent.model);
  }

  /** Reject an in-flight upload if the destination was switched while parsing. */
  captureUploadTarget() {
    const model = this.agent.model;
    return () => {
      if (this.agent.model !== model || this.isBusy)
        throw new AppError("SESSION_BUSY", "会话或模型已变化，请确认后重新发送附件。");
    };
  }

  get isBusy(): boolean {
    return this.runningSavedQuery || this.changingModel || this.draining || this.current?.status === "waiting_for_user" || !this.agent.isIdle;
  }

  async runSavedQuery(sql: string, label: string) {
    if (this.closed) throw new AppError("SESSION_CLOSED", "Session is closed");
    if (this.isBusy) throw new AppError("SESSION_BUSY", "当前会话正在执行，请稍后再试。");
    this.runningSavedQuery = true;
    try {
      this.db.validateSavedQuery(sql);
      return await this.db.query(sql, { label });
    } finally { this.runningSavedQuery = false; }
  }

  /** Reserve the session before any asynchronous credential/catalogue work. */
  async changeModel(resolve: () => Promise<ModelHandle>, thinkingLevel?: ThinkingLevel): Promise<void> {    if (this.closed) throw new AppError("SESSION_CLOSED", "Session is closed");
    if (this.isBusy) throw new AppError("SESSION_BUSY", "请等待当前任务结束后再切换模型。");
    this.changingModel = true;
    try {
      const handle = await resolve();
      if (this.closed) throw new AppError("SESSION_CLOSED", "Session is closed");
      if (!handle.hasAuth) throw new AppError("MODEL_NOT_CONFIGURED", "目标渠道未配置凭证，请先在模型管理中配置。");
      const runtime = this.agent.modelRuntime;
      const model = handle.model;
      // Register only the destination on this session's isolated runtime. New channels work
      // immediately; no refresh of another session's pinned catalogue or credentials occurs.
      const source = handle.runtime.getProvider(model.provider);
      if (!source) throw new AppError("INVALID_INPUT", "目标渠道不存在。");
      const previousProvider = runtime.getProvider(model.provider);
      const previousAuth = await runtime.getAuth(model.provider);
      const previousModel = this.agent.model;
      const previousThinking = this.agent.thinkingLevel;
      const previousSelection = this.modelSelection;
      const previousReady = this.modelReady;
      const auth = await handle.runtime.getAuth(model);
      try {
        runtime.registerNativeProvider(source);
        if (auth?.auth.apiKey) await runtime.setRuntimeApiKey(model.provider, auth.auth.apiKey);
        await this.agent.setModel(model, { persist: false });
        if (thinkingLevel !== undefined) this.agent.setThinkingLevel(thinkingLevel, { persist: false });
        this.modelSelection = { provider: model.provider, modelId: model.id, thinkingLevel: this.agent.thinkingLevel as ThinkingLevel };
        this.modelReady = true;
        this.history?.saveSession(this.ownerKey, this.snapshot());
      } catch (error) {
        // A rejected credential/model/persistence update must leave a usable old selection.
        if (previousProvider) runtime.registerNativeProvider(previousProvider);
        else runtime.unregisterProvider(model.provider);
        if (previousAuth?.auth.apiKey) await runtime.setRuntimeApiKey(model.provider, previousAuth.auth.apiKey);
        else await runtime.removeRuntimeApiKey(model.provider);
        if (previousModel && this.agent.model !== previousModel) await this.agent.setModel(previousModel, { persist: false });
        this.agent.setThinkingLevel(previousThinking, { persist: false });
        this.modelSelection = previousSelection;
        this.modelReady = previousReady;
        throw error;
      }
    } finally { this.changingModel = false; }
  }

  /**
   * Changes how hard this session's model thinks. pi clamps the request to the levels the model
   * declares, and the effective level is recorded on the snapshot so a reconnect keeps it instead of
   * falling back to the console default. Nothing here touches other sessions or the global default.
   */
  setThinkingLevel(level: ThinkingLevel): void {
    if (this.closed) throw new AppError("SESSION_CLOSED", "Session is closed");
    if (this.isBusy) throw new AppError("SESSION_BUSY", "请等待当前任务结束后再调整思考强度。");
    this.agent.setThinkingLevel(level, { persist: false });
    const model = this.agent.model as { id?: string; provider?: string } | undefined;
    if (model?.provider && model.id) {
      this.modelSelection = { provider: model.provider, modelId: model.id, thinkingLevel: this.agent.thinkingLevel as ThinkingLevel };
    }
    this.history?.saveSession(this.ownerKey, this.snapshot());
  }

  businessContextSelection() {
    return this.contextRef.files.map(contextSummary);
  }

  setBusinessContext(files: BusinessContextFile[]): void {
    if (this.closed) throw new AppError("SESSION_CLOSED", "Session is closed");
    if (this.isBusy) throw new AppError("SESSION_BUSY", "请等待当前任务结束后再应用业务上下文。");
    const before = this.contextRef.files;
    if (before.length === files.length && before.every((f, i) => f.revision === files[i]?.revision)) return;
    const active = files.map(contextSummary);
    this.history?.saveSession(this.ownerKey, { ...this.snapshot(), business_context: active }, undefined,
      { scope: this.businessContextScope, files });
    this.contextRef.files = files;
    this.contextRef.prompt = businessContextPrompt(files);
  }

  get expiresAt(): Date {
    return this.db.expiresAt;
  }

  touch(): void {
    this.lastUsedAt = new Date();
    this.db.touch();
  }

  snapshot() {
    return {
      ...this.db.snapshot(),
      image_input: this.imageInput,
      ...(this.assetRef ? { assetRef: this.assetRef } : {}),
      ...(this.skillsRevision ? { skills_revision: this.skillsRevision } : {}),
      title: this.title ?? null,
      tasks: [...this.tasks.values()].slice(-20).map((task) => ({
        id: task.id,
        status: task.status,
        goal: task.goal.slice(0, 200),
        created_at: task.created_at,
        finished_at: task.finished_at,
      })),
      current_task_id: this.current && ["queued", "running", "waiting_for_user"].includes(this.current.status) ? this.current.id : null,
      ...(this.abortRequested && this.current?.status === "running" && { cancelling_task_id: this.current.id }),
      queued_tasks: this.queue.length,
      business_context: this.businessContextSelection(),
      agent: {
        model_ready: this.modelReady,
        model: String((this.agent.model as { id?: string } | undefined)?.id ?? "unknown"),
        provider: this.agent.model?.provider ?? null,
        thinking_level: this.agent.thinkingLevel,
        thinking_levels: this.agent.model ? getSupportedThinkingLevels(this.agent.model) : null,
        context_window: this.agent.model?.contextWindow ?? null,
        selection: this.modelSelection ?? null,
        turns: this.turns,
        context_usage: safeContextUsage(this.agent),
        context_compacting: this.agent.isCompacting,
      },
    };
  }

  /** Names the session from its live transcript with the session's own model and persists it. */
  async generateTitle(): Promise<GeneratedSessionTitle> {
    if (this.closed) throw new AppError("SESSION_CLOSED", "Session is closed");
    const result = await generateSessionTitle(this.agent.agent);
    this.setTitle(result.title);
    return result;
  }

  setTitle(title: string): void {
    this.title = title;
    this.history?.saveSession(this.ownerKey, this.snapshot());
  }

  getTask(taskId: string): TaskRecord {
    const task = this.tasks.get(taskId);
    if (!task) throw new AppError("NOT_FOUND", `Task ${taskId} not found`);
    return task;
  }

  listTasks(): TaskRecord[] {
    return [...this.tasks.values()];
  }

  // ------------------------------------------------------------------- tasks

  submit(goal: string, options: { context?: TaskContextInput; uploads?: PreparedAttachments; canvas?: SavedPresentation } = {}): TaskRecord {
    this.db.assertAssetAccess?.();
    if (this.closed) throw new AppError("SESSION_CLOSED", "Session is closed");
    if (this.changingModel) throw new AppError("SESSION_BUSY", "正在切换模型，请稍后发送。");
    if (options.uploads) {
      if (this.isBusy) throw new AppError("SESSION_BUSY", "请等当前任务结束后再发送附件。");
      if (options.context?.recovery) throw new AppError("INVALID_INPUT", "复核或重算时不能添加新附件。");
      if (options.uploads.images.length && !this.imageInput)
        throw new AppError("FEATURE_UNSUPPORTED", "请选择支持图片输入的模型。");
    }
    if (this.runningSavedQuery) throw new AppError("SESSION_BUSY", "正在运行已保存的 SQL，请稍后发送。");
    if (this.stagedQuestion || this.current?.status === "waiting_for_user")
      throw new AppError("SESSION_BUSY", "请先回答或取消当前分析的追问。");
    const snapshot = this.db.snapshot();
    if (snapshot.status === "unavailable") throw new AppError("SESSION_UNAVAILABLE", snapshot.unavailable_reason ?? "Open a new session");
    if (this.queue.length >= 8) throw new AppError("TASK_QUEUE_FULL", "Too many queued tasks for this session");
    let context: TaskContext | undefined = options.context;
    const visual = context?.visualization;
    if (visual) {
      if (!this.app.intelligentUI || !this.presentation)
        throw new AppError("FEATURE_UNSUPPORTED", "当前会话未启用 Intelligent UI。");
      if (context?.recovery || Object.keys(visual).length)
        throw new AppError("INVALID_INPUT", "可视化只支持聊天框的单次请求。");
    }
    if (context?.view_revision !== undefined) {
      if (!context.reply_to || context.recovery) throw new AppError("INVALID_INPUT", "请选择当前会话中已发布的视图。");
      const parent = this.getTask(context.reply_to);
      const saved = context.canvas_id ? options.canvas : this.history?.presentation(parent.id, this.ownerKey);
      if (parent.status !== "succeeded" || !saved || parent.surface_id !== saved.surface_id || !context.canvas_id && saved.revision !== context.view_revision)
        throw new AppError("INVALID_INPUT", "视图已变化，请重新选择「追问此视图」或取消引用。");
      const restricted = parent.context?.restricted_result_id ??
        (parent.visual_plan?.allow_query === false ? parent.context?.visualization?.result_id : undefined);
      if (restricted && (options.uploads || visual || context.target_scope || context.tables?.length))
        throw new AppError("INVALID_INPUT","此视图仅允许使用已选结果，请先移除视图引用再更换数据。");
      context = { ...context, selected_view: viewSelection(saved, parent.goal),
        ...(restricted && { restricted_result_id:restricted }) };
    }
    let inheritedPlan: AnalysisPlan | undefined;
    if (context?.recovery) {
      if (!context.reply_to || context.target_scope || context.tables?.length) throw new AppError("INVALID_INPUT", "请选择原会话中未通过核对的回答。");
      const parent = this.getTask(context.reply_to);
      if (context.recovery === "continue") {
        if (!["failed", "incomplete"].includes(parent.status) || !(parent.recovery_results ?? parent.results).length || parent.context?.recovery === "verify")
          throw new AppError("INVALID_INPUT", "仅可从未完成任务的已存结果继续。");
        if (parent.analysis_plan?.scope_status === "ready") inheritedPlan = { ...parent.analysis_plan, answered_at_lock: 0 };
      } else {
        inheritedPlan = recoveryPlan(parent);
        if (!inheritedPlan) throw new AppError("INVALID_INPUT", "只能对未通过数值核对的回答发起复核或重算。");
      }
      context = { ...context, target_scope: parent.context?.target_scope, tables: parent.context?.tables };
    }
    // Resolve an unquoted, explicit continuation only against the immediately preceding
    // answer. Never walk past a failed task, an intervening question or a changed scope.
    if (!context?.reply_to && !context?.recovery && !options.uploads && !context?.tables?.length &&
        this.app.intelligentUI && this.presentation && isVisualChange(goal) &&
        ((tableOnly(goal) && (tableRequest({goal}) === "plain" || /给我|我要|我想要/.test(goal))) ||
          /^(?:请|麻烦)?(?:继续|改用|改成|换成|换用|改为|换为|重新画图|重新绘图)/u.test(goal.trim()))) {
      const previous = this.listTasks().at(-1);
      if (previous?.status === "succeeded" && (previous.result_sources?.length || previous.analysis_review) && previous.answer &&
          previous.context?.target_scope === context?.target_scope && !previous.context?.restricted_result_id &&
          previous.visual_plan?.allow_query !== false) context = { ...context, reply_to: previous.id };
    }
    if (context?.reply_to) {
      const parent = this.getTask(context.reply_to);
      if ((!parent.answer?.trim() && context.recovery !== "continue") || ["queued", "running", "waiting_for_user"].includes(parent.status))
        throw new AppError("INVALID_INPUT", "请选择当前会话中已有最终回答的消息");
    }
    const hits = this.glossary?.match(this.businessContextScope, context?.recovery ? this.getTask(context.reply_to!).goal : goal);
    const record: TaskRecord = {
      ...(options.uploads && { attachments: options.uploads.metadata }),
      ...(hits?.length && { glossary_hits: hits }),
      ...(context && { context }),
      ...(context?.recovery === "continue" && { original_goal: this.getTask(context.reply_to!).original_goal ?? this.getTask(context.reply_to!).goal }),
      ...(inheritedPlan && { analysis_plan: inheritedPlan }),
      id: TASK_ID(),
      session_id: this.id,
      goal,
      status: "queued",
      created_at: new Date().toISOString(),
      turns: 0,
      queries_used: 0,
      result_sources: [],
      results: [],
      artifacts: [],
    };
    if (options.uploads) this.uploads.set(record, options.uploads);
    this.tasks.set(record.id, record);
    this.queue.push({ record });
    this.saveTask(record);
    this.broker.publish(record.id, "task_queued", { goal });
    void this.drain();
    this.touch();
    return record;
  }

  private setAnalysisPlan(input: AnalysisPlanInput): AnalysisPlan {
    const task = this.current;
    if (!task || task.status !== "running" || this.stagedQuestion || this.abortRequested || this.timedOut)
      throw new AppError("NO_ACTIVE_TASK", "No running analysis can set its scope");
    const answered = task.clarifications?.filter(question => question.answer).length ?? 0;
    const previous = task.analysis_plan;
    if (previous?.scope_status === "needs_clarification" && answered <= previous.answered_at_lock)
      throw new AppError("ANALYSIS_SCOPE_REQUIRED", "Call ask_user and wait for a scope decision before updating the locked plan.");
    const plan = { ...input, answered_at_lock: answered };
    task.analysis_plan = plan;
    this.continuation = undefined;
    this.withdrawPresentation("SCOPE_CHANGED");
    delete task.answer;
    this.saveTask(task);
    return task.analysis_plan;
  }

  private columnsFor(task: TaskRecord) {
    return this.current === task ? this.sourceColumns : undefined;
  }

  /** Tool output supplies names for generation only. The resolver reauthorizes the actual data. */
  private rememberResult(task: TaskRecord, id: string, columns: readonly string[] = []) {
    if (!/^res_[a-z0-9]{8,40}$/.test(id) || task.context?.restricted_result_id && task.context.restricted_result_id !== id) return;
    if (task.context?.recovery === "verify" && !recoveryEvidence(this.getTask(task.context.reply_to!)).results.has(id)) return;
    if (columns.length || !this.sourceColumns.has(id)) this.sourceColumns.set(id, columns);
    task.result_sources = [...this.sourceColumns.keys()];
  }

  private stageClarification(input: QuestionInput) {
    const task = this.current;
    if (!task || task.status !== "running" || this.abortRequested || this.timedOut)
      throw new AppError("NO_ACTIVE_TASK", "No running analysis can ask for clarification");
    if (this.stagedQuestion) throw new AppError("SESSION_BUSY", "Only one question can be asked at a time");
    if ((task.clarifications?.length ?? 0) >= MAX_CLARIFICATIONS)
      throw new AppError("CLARIFICATION_LIMIT_REACHED", "The clarification limit was reached. State the unresolved limitation without guessing.");
    const id = randomUUID();
    const options = input.options?.filter(option => !isFreeTextOption(option));
    if (task.analysis_plan?.scope_status === "ready") {
      const answered = task.clarifications?.filter(question => question.answer).length ?? 0;
      task.analysis_plan = { ...task.analysis_plan, scope_status: "needs_clarification", answered_at_lock: answered };
    }
    this.withdrawPresentation("SCOPE_CHANGED");
    this.continuation = undefined;
    this.stagedQuestion = { ...input, options: options?.length ? options : undefined, id, kind: "follow_up" };
    return { id };
  }

  private pendingQuestion(task: TaskRecord) {
    const question = task.clarifications?.at(-1);
    return question && !question.answer ? question : undefined;
  }

  answerClarification(taskId: string, input: ClarificationAnswer): TaskRecord {
    const previous = this.tasks.get(taskId);
    if (previous?.error?.code === "CLARIFICATION_EXPIRED" && this.pendingQuestion(previous)?.id === input.question_id)
      throw new AppError("CLARIFICATION_EXPIRED", "追问已过期，请重新发起分析。");
    const task = this.current;
    const question = task && this.pendingQuestion(task);
    if (this.closed || task?.id !== taskId || task.status !== "waiting_for_user" || question?.id !== input.question_id)
      throw new AppError("CLARIFICATION_NOT_PENDING", "这条追问已处理或不是当前待答问题。");
    if (Date.now() >= Date.parse(question.expires_at)) {
      this.endClarification(task, "CLARIFICATION_EXPIRED");
      throw new AppError("CLARIFICATION_EXPIRED", "追问已过期，请重新发起分析。");
    }
    const option = "option_id" in input ? question.options?.find(entry => entry.id === input.option_id) : undefined;
    if ("option_id" in input && (!option || isFreeTextOption(option)))
      throw new AppError("INVALID_INPUT", "请选择具体口径，或输入补充内容后发送。");
    this.stopClarificationClock(task);
    question.answer = {
      text: "text" in input ? input.text : option!.label,
      option_id: option?.id,
      field_ref: option?.field_ref,
      answered_at: new Date().toISOString(),
    };
    task.status = "queued";
    this.queue.unshift({ record: task, resumed: true });
    this.saveTask(task);
    this.broker.publish(task.id, "question_answered", { question_id: question.id, ...question.answer });
    this.touch();
    void this.drain();
    return task;
  }

  private stopClarificationClock(task: TaskRecord): void {
    clearTimeout(this.clarificationTimer);
    this.clarificationTimer = undefined;
    const question = this.pendingQuestion(task);
    if (question) task.waiting_ms = (task.waiting_ms ?? 0) + Math.max(0, Date.now() - Date.parse(question.asked_at));
  }

  private endClarification(task: TaskRecord, code: "TASK_CANCELLED" | "CLARIFICATION_EXPIRED"): void {
    if (task.status !== "waiting_for_user") return;
    this.stopClarificationClock(task);
    task.status = code === "TASK_CANCELLED" ? "cancelled" : "incomplete";
    task.error = { code, message: code === "TASK_CANCELLED" ? "已取消等待回答的分析。" : "追问等待超时，未执行后续分析。" };
    task.finished_at = new Date().toISOString();
    this.current = this.sessionRef.current = undefined;
    this.finishTask(task, task.execution_ms);
    void this.drain();
  }

  private async drain(): Promise<void> {
    if (this.draining || this.current?.status === "waiting_for_user") return;
    this.draining = true;
    try {
      while (this.queue.length > 0 && !this.closed) {
        const item = this.queue.shift();
        if (!item) break;
        if (item.record.status !== "queued") continue;
        try {
          await this.runTask(item.record, item.resumed ?? false);
        } catch (error) {
          this.stagedQuestion = undefined;
          item.record.status = "failed";
          item.record.error = isAppError(error)
            ? { code: error.code, message: error.message }
            : { code: "TASK_FAILED", message: (error as Error).message };
          item.record.finished_at = new Date().toISOString();
          this.finishTask(item.record);
        }
        if ((item.record.status as TaskStatus) === "waiting_for_user") return;
        this.current = this.sessionRef.current = undefined;
      }
    } finally {
      this.draining = false;
    }
  }

  private async runTask(task: TaskRecord, resumed: boolean): Promise<void> {
    this.db.assertAssetAccess?.();
    const snapshot = this.db.snapshot();
    if (!resumed && snapshot.status === "unavailable") throw new AppError("SESSION_UNAVAILABLE", snapshot.unavailable_reason ?? "Reconnect this session to continue");
    this.current = task;
    this.sessionRef.current = task;
    if (this.staged && this.staged.task !== task) this.staged = undefined;
    this.abortRequested = false;
    this.timedOut = false;
    this.turns = task.turns;
    this.stagedQuestion = undefined;
    this.settledAborted = false;
    this.finalMessage = undefined;
    this.liveCount = 0;
    this.sourceInFlight.clear();
    this.sourceRequestsInFlight.clear();
    this.sharedAssetFailure = undefined;
    if (!resumed) {
      this.continuation = undefined;
      this.sourceColumns.clear();
      this.requestedGroups.clear();
      this.savedAvailable = Boolean(task.context?.reply_to || task.attachments?.some(a => a.kind === "table"))
        || /已保存|已存结果|上一轮|本地计算|saved result/i.test(task.goal);
    }
    this.agent.setActiveToolsByName(this.effectiveTools.map(t => t.name));
    task.status = "running";
    task.started_at ??= new Date().toISOString();
    const queriesBefore = snapshot.queries.used;
    const startedAt = Date.now();
    const remainingMs = this.app.budgets.taskTimeoutMs - (task.execution_ms ?? 0);
    this.taskDeadline = startedAt + remainingMs;
    const usageBefore = this.agent.getSessionStats();
    this.saveTask(task);
    this.broker.publish(task.id, "task_started", { goal: task.goal, resumed, phase: "analysis", execution_ms: task.execution_ms ?? 0, waiting_ms: task.waiting_ms ?? 0 });

    let settledResolve: ((aborted: boolean) => void) | undefined;
    const settled = new Promise<boolean>((resolve) => {
      settledResolve = resolve;
    });
    this.settledResolve = (aborted) => settledResolve?.(aborted);

    const timer = setTimeout(() => {
      this.timedOut = true;
      this.agent.abort();
    }, Math.max(1, remainingMs));
    timer.unref?.();

    let failure: unknown;
    let promptStarted = false;
    let redrawn = false;
    try {
      if (remainingMs <= 0) {
        this.timedOut = true;
        throw new AppError("TASK_TIMEOUT", "No execution time remains");
      }
      const uploads = this.uploads.get(task);
      let attachmentPrompt = "";
      if (uploads && !resumed) {
        const assertActive = () => {
          this.db.assertAssetAccess?.();
          if (this.timedOut) throw new AppError("TASK_TIMEOUT", "附件导入超时。");
          if (this.closed || this.abortRequested || this.current !== task) throw new AppError("TASK_CANCELLED", "附件导入已取消。");
        };
        const asset = this.db.shared;
        const tables = await importAttachments(uploads, this.resultStore!, this.app, this.id, task.id,
          asset?.version === undefined ? undefined : { ref: asset.ref, version: asset.version }, assertActive);
        assertActive();
        for (const meta of tables) {
          task.results.push(meta.id);
          this.rememberResult(task, meta.id, meta.columns.map(c => c.name));
          if (this.app.uiEvents) this.broker.publish(task.id, "dataset_ready", {
            result_id: meta.id, tool: "attachment_import", rows: meta.rowCount, truncated: meta.truncated, cached: false,
          });
        }
        this.saveTask(task);
        attachmentPrompt = attachmentContext(task.id, uploads.metadata, tables);
      }
      const question = resumed ? clarificationPrompt(task.goal, task.clarifications ?? []) : task.goal;
      const parent = task.context?.reply_to ? this.getTask(task.context.reply_to) : undefined;
      if (!resumed && this.canCompose(task)) {
        if (task.context?.restricted_result_id) this.rememberResult(task, task.context.restricted_result_id);
        const reuseView = parent && isVisualChange(task.goal) && !uploads && !task.context?.tables?.length &&
          parent.context?.target_scope === task.context?.target_scope && !task.context?.restricted_result_id &&
          !task.context?.visualization?.result_id && !parent.context?.restricted_result_id && parent.visual_plan?.allow_query !== false;
        if (parent && task.context?.recovery !== "recalculate" && (reuseView || task.context?.view_revision || task.context?.recovery === "continue")) {
          const active = parent.surface_id && isVisualChange(task.goal) && parent.status === "succeeded";
          const prior = active ? this.history?.presentation(parent.id, this.ownerKey) : undefined;
          if (active) await this.presentation!.read(this.ownerKey, parent, prior);
          const projected = reuseView && tableOnly(task.goal) && prior?.live?.binding
            ? new Map(liveBindings(prior.live).map(b => [b.id, b.fields])) : undefined;
          const ids = projected ? [...projected.keys()]
            : parent.result_sources?.length ? parent.result_sources : parent.recovery_results ?? parent.results;
          if (ids.length && this.workspace) {
            const { lineages, recheck } = await this.workspace.authorizedLineages(task.session_id, this.ownerKey, ids);
            for (const [meta] of lineages) {
              if (meta && !meta.error) this.rememberResult(task, meta.id, projected?.get(meta.id) ?? meta.columns.map(c => c.name));
            }
            recheck();
          }
          if (reuseView && parent.status === "succeeded" && this.sourceColumns.size && !task.context?.recovery) {
            this.continuation = parent.answer;
            task.reused_results = [...this.sourceColumns.keys()];
            if (parent.analysis_plan?.scope_status === "ready") task.analysis_plan = { ...parent.analysis_plan,
              delivery: tableOnly(task.goal) ? "table" : "chart", answered_at_lock: 0 };
            this.broker.publish(task.id, "notice", { code: "VIEW_RESULTS_REUSED",
              text: tableOnly(task.goal) ? "使用上轮已保存的结果生成表格。" : "使用上轮已保存的结果制作图表。" });
            // A literal redraw changes neither the analysis nor the mapping.
            // read() above rechecks the original digest. stageLive below checks
            // the new task's scope and creates an independent surface and digest.
            if (prior?.live?.binding && prior.live.web?.every(b => b.iui && !b.pending && b.figures.every(f => !f.fallback))
                && prior.live.web.some(b => b.figures.some(f => f.kind !== "table" && f.kind !== "metric"))
                && !uploads && !task.context?.view_revision && !task.context?.tables?.length && !task.context?.restricted_result_id
                && !parent.analysis_review && parent.answer && parent.context?.target_scope === task.context?.target_scope
                && /^(?:请|麻烦)?重新(?:画图|绘图)[。！! ]*$/u.test(task.goal.trim())) {
              this.db.assertAssetAccess?.();
              const staged = await this.presentation!.stageLive(this.ownerKey, task, structuredClone(prior.live));
              this.db.assertAssetAccess?.();
              if (this.current !== task || this.closed || this.abortRequested || this.timedOut || this.sharedAssetFailure)
                throw new AppError("TASK_CANCELLED", "已取消重绘。");
              if (prior.view?.inputs) staged.saved.view = {inputs:structuredClone(prior.view.inputs)};
              this.stagePresentation(task, task.analysis_review, staged);
              this.finalMessage = {text:parent.answer,hasTools:false,stopReason:"stop"};
              this.broker.publish(task.id, "answer_ready", {answer:parent.answer,inline_ui:true});
              redrawn = true;
            }
          }
        }
      }
      const reuseHint = this.continuation
        ? "Reuse the saved data. Return the d4-iui block. The service retains the previous conclusion.\n"
          + (liveNextStep(task, "reuse", this.columnsFor(task), true) ?? "") + "\n"
        : "";
      const prompt = reuseHint + promptWithContext(question, task.context, parent) + attachmentPrompt;
      const runPrompt = (text: string) => this.db.observeOperations((op) => {
        const operations = task.operations ??= {};
        const totals = operations[op.kind] ??= { count: 0, duration_ms: 0 };
        totals.count++;
        totals.duration_ms += op.duration_ms;
        this.broker.publish(task.id, "db_operation", op);
      }, () => this.agent.prompt(text), (request) => {
        if (this.current?.id !== task.id || task.finished_at) return;
        const requests = task.source_requests ??= {};
        const totals = requests[request.kind] ??= { count: 0, duration_ms: 0 };
        if (request.phase === "started") {
          if (request.kind !== "control") this.sourceRequestsInFlight.add(request.id);
          totals.count++;
        } else {
          this.sourceRequestsInFlight.delete(request.id);
          totals.duration_ms += request.duration_ms;
        }
        this.broker.publish(task.id, "source_request", request);
      });
      if (!redrawn) {
        promptStarted = true;
        await runPrompt(prompt);
        // prompt() resolves when the run finishes; agent_settled covers queued continuations.
        await Promise.race([settled, delay(30_000)]);
      }
    } catch (error) {
      failure = error;
      if (promptStarted && (!this.timedOut || remainingMs > 0)) await Promise.race([settled, delay(5_000)]).catch(() => undefined);
    }

    // The hook stages the request before Pi settles; expose it only when the tools and
    // transcript have settled, and only if no cancellation/failure won the race.
    const staged = this.stagedQuestion as StagedQuestion | undefined;
    let results: ResultMeta[] = [];
    try {
      results = await this.db.listResults();
      task.results = [...new Set([...results.filter((result) => result.taskId === task.id).map((result) => result.id),
        ...(task.reused_results ?? [])])];
      const input = task.deliveries?.input;
      if (input && task.deliveries?.failed && results.some(m => m.id === input && !m.error) && !task.results.includes(input))
        task.results.unshift(input);
      if (task.deliveries) delete task.deliveries.input;
      if (task.context?.recovery === "continue" && !task.results.length) {
        const prior = new Set(this.getTask(task.context.reply_to!).results);
        task.results = results.filter(item => prior.has(item.id) && !item.error).map(item => item.id);
      }
      task.recovery_results = task.results.filter(id => results.some(m => m.id === id && !m.error));
      task.business_results = results.filter(result => result.taskId === task.id && result.business && !result.error).map(result => result.id);
    } catch {
      task.results = [];
    }

    // Event callbacks update this field while prompt() is awaited.
    const finalMessage = this.finalMessage as FinalAssistantMessage | undefined;
    const answer = finalMessage?.text ?? "";
    const needsScope = task.analysis_plan?.scope_status === "needs_clarification";
    let viewIssue: ViewIssue | undefined;
    this.liveEpoch++;
    try {
      if (!redrawn && !failure && !needsScope && finalMessage?.stopReason === "stop" && !finalMessage.hasTools
        && !this.abortRequested && !this.timedOut && !this.settledAborted && !this.stagedQuestion && !this.sharedAssetFailure) {
        viewIssue = await this.finishInteractive(task, finalMessage, results);
      }
    } finally {
      clearTimeout(timer);
      this.settledResolve = undefined;
    }
    const usage = diffUsage(usageBefore, this.agent.getSessionStats());
    for (const key of Object.keys(usage) as Array<keyof TaskUsage>) usage[key] += task.usage?.[key] ?? 0;
    task.usage = usage;
    task.turns = this.turns;
    task.queries_used += Math.max(0, this.db.snapshot().queries.used - queriesBefore);
    task.execution_ms = (task.execution_ms ?? 0) + Math.max(0, Date.now() - startedAt);
    const objective = task.original_goal ?? task.goal;
    const missing = missingDelivery(task, results, this.stagedPresentation(task.id)?.live, answer, objective);
    this.stagedQuestion = undefined;
    if (this.abortRequested) {
      task.status = "cancelled";
      task.error = { code: "TASK_CANCELLED", message: "Task was cancelled" };
    } else if (this.timedOut) {
      task.status = "failed";
      task.error = {
        code: "TASK_TIMEOUT",
        message: `Task exceeded the ${Math.round(this.app.budgets.taskTimeoutMs / 1000)}s execution limit`,
      };
    } else if (this.sharedAssetFailure) {
      task.status = "incomplete";
      task.error = this.sharedAssetFailure;
      if (finalMessage?.text && !task.answer) task.answer = finalMessage.text.trim();
    } else if (failure) {
      task.status = "failed";
      task.error = isAppError(failure)
        ? { code: failure.code, message: failure.message }
        : { code: "TASK_FAILED", message: safeAttachmentError((failure as Error).message ?? String(failure), task.attachments) };
    } else if (finalMessage?.stopReason === "error") {
      task.status = "failed";
      task.error = { code: "MODEL_ERROR", message: safeAttachmentError(finalMessage.errorMessage || "The model failed to complete the response", task.attachments) };
    } else if (finalMessage?.stopReason === "length") {
      task.status = "incomplete";
      task.error = { code: "MODEL_OUTPUT_TRUNCATED", message: "The model response reached its output token limit" };
    } else if (this.settledAborted || finalMessage?.stopReason === "aborted") {
      task.status = "incomplete";
      task.error = { code: "TASK_INTERRUPTED", message: "Agent execution was interrupted" };
    } else if (staged) {
      const now = Date.now();
      const waitMs = Math.min(CLARIFICATION_WAIT_MS, this.app.sessionTtlMs);
      const question: TaskClarification = { ...staged, asked_at: new Date(now).toISOString(), expires_at: new Date(now + waitMs).toISOString() };
      (task.clarifications ??= []).push(question);
      task.status = "waiting_for_user";
      // Interim narration is not an answer to the analysis.
      delete task.answer;
      this.touch();
      this.saveTask(task);
      this.clarificationTimer = setTimeout(() => this.endClarification(task, "CLARIFICATION_EXPIRED"), waitMs);
      this.clarificationTimer.unref?.();
      this.broker.publish(task.id, "question_asked", { ...question, execution_ms: task.execution_ms, waiting_ms: task.waiting_ms ?? 0 });
      return;
    } else if ((!redrawn && this.turns === 0) || !finalMessage || finalMessage.hasTools || finalMessage.stopReason !== "stop"
        || (!finalMessage.text && !(missing?.code === "VIEW_INCOMPLETE" && viewIssue))) {
      task.status = "incomplete";
      task.error = { code: "TASK_INCOMPLETE", message: "The agent did not produce a complete final answer" };
    } else if (needsScope) {
      task.status = "incomplete";
      task.error = { code: "ANALYSIS_SCOPE_REQUIRED", message: "The metric scope still needs a user decision." };
      delete task.answer;
    } else if (missing) {
      task.status = "incomplete";
      task.error = missing.code === "VIEW_INCOMPLETE" && viewIssue ? { ...missing, view_issue: viewIssue } : missing;
      if (answer && !(viewIssue && !this.continuation && (answer === "交互视图" || answer === "交互演示"))) task.answer = answer;
      else delete task.answer;
    } else {
      task.status = "succeeded";
      task.answer = answer;
    }

    // A saved source is not a claim that the prose or business metric was verified.
    if (task.answer && task.result_sources?.length && (canPublish(task) || task.error?.code === "VIEW_INCOMPLETE"))
      task.evidence_status = "sourced";

    // Stamped last: `finished_at` is what a polling client watches, so it must not be visible while
    // status is still "running".
    task.finished_at = new Date().toISOString();
    this.finishTask(task, task.execution_ms);
  }

  private canCompose(task: TaskRecord) {
    return Boolean(this.app.intelligentUI && this.presentation && !this.stagedQuestion && allowsInteractiveAnswer(task));
  }

  /** The provider can split the fence at any byte boundary. Keep source out of prose, logs and citations. */
  private streamInteractive(task: TaskRecord, delta: string) {
    if (this.viewRepair) return;
    const plain = !task.analysis_plan && !task.context?.visualization;
    if (this.liveBuffer.length > WEB_LIMIT + 64_000) return;
    this.liveBuffer += delta;
    const limit = livePrefixLength(this.liveBuffer);
    if (plain && limit > this.liveOffset) {
      this.broker.publish(task.id, "message_delta", { text: this.liveBuffer.slice(this.liveOffset, limit) });
      this.liveOffset = limit;
    }
    if (limit === this.liveBuffer.length || !this.app.uiEvents || this.liveCount >= 32 || this.liveBusy || !this.canCompose(task)) return;
    if (Date.now() - this.liveAt < 120 && this.liveBuffer.length - this.liveLength < 600) return;
    const { source, web, issue } = splitLiveAnswer(this.liveBuffer);
    if (issue || !source || source.length > (web ? WEB_LIMIT : SOURCE_LIMIT) || !source.includes("<")) return;
    this.liveLength = this.liveBuffer.length;
    this.liveAt = Date.now();
    this.liveBusy = true;
    this.liveCount++;
    void this.tryProgram(task, source, true, web).finally(() => { this.liveBusy = false; });
  }

  /** Rebind the complete program before commit. A late preview can never replace a final view. */
  private async tryProgram(task: TaskRecord, source: string, preview: boolean, web?: WebSource[],
      results: ResultMeta[] = [], fromProse = false, dataOnly = false): Promise<ViewIssue | undefined> {
    const review = task.analysis_review, requireTable = !preview && !!tableRequest(task) && !requestedFigures(task).noTable;
    if (!this.presentation || !this.canCompose(task)) return "binding";
    try {
      const live = web && dataOnly ? compileIui(web, review, false, this.columnsFor(task), true)
        : web ? compileWeb(web, review, preview, this.columnsFor(task))
        : compileLive(source, review, preview, this.columnsFor(task));
      if (!live.binding && (task.result_sources?.length || task.results.length || task.context?.selected_view?.interactive.source)) return "header";
      const request = web?.[0]?.iui ? requestedFigures(task) : undefined;
      if (!preview && !request && live.web && !live.web.some(b => b.figures.length)) {
        const wanted = requestedFigures(task);
        if (wanted.table || wanted.chart && (live.binding || !live.web.some(b => /<svg\b/i.test(b.html))))
          return "missing";
      }
      if (!preview && request) {
        completeIui(task, live, results, fromProse);
        if (!live.binding && (request.table || (request.chart && !live.web?.some(b => /<svg\b/i.test(b.iui ?? "")))))
          return "missing";
      }
      if (requireTable && !hasTable(live)) return "missing";
      return this.stageProgram(task, live, preview, undefined, request, dataOnly);
    } catch (error) { return classifyViewError(error); }
  }

  private async stageProgram(task: TaskRecord, live: LiveProgram, preview: boolean,
    sections?: NonNullable<ReturnType<typeof tableSections>>, request?: ReturnType<typeof requestedFigures>, dataOnly = false): Promise<ViewIssue | undefined> {
    const review = task.analysis_review, plan = task.analysis_plan, epoch = this.liveEpoch;
    if (!this.presentation || !this.canCompose(task)) return "binding";
    try {
      const previous = this.stagedPresentation(task.id);
      if (preview && previous?.live && JSON.stringify(previous.live) === JSON.stringify(live)) return;
      const active = () => this.current === task && task.status === "running" && epoch === this.liveEpoch
        && !this.abortRequested && !this.timedOut && !this.closed && !this.stagedQuestion && !this.sharedAssetFailure
        && review === task.analysis_review && plan === task.analysis_plan && previous === this.stagedPresentation(task.id);
      this.db.assertAssetAccess?.();
      let staged: StagedPresentation | undefined;
      try {
        staged = await this.presentation.stageLive(this.ownerKey, task, live, previous);
      } catch (error) {
        if (!sections || !live.additional?.length || !recoverableTableError(error)) throw error;
        // Only an already failed, bounded table recovery takes this path. No intermediate
        // candidate reaches clients. Each candidate checks the entire combined byte budget.
        const included = new Set<string>();
        for (const { id } of liveBindings(live)) {
          if (!active()) return "binding";
          this.db.assertAssetAccess?.();
          included.add(id);
          try {
            staged = await this.presentation.stageLive(this.ownerKey, task, tableProgram(sections, included)!, previous);
          } catch (failure) {
            if (!recoverableTableError(failure)) throw failure;
            included.delete(id);
            staged = undefined;
          }
        }
        if (!included.size || !active()) throw error;
        // If the final candidate failed, reauthorize the retained subset at commit time.
        staged ??= await this.presentation.stageLive(this.ownerKey, task, tableProgram(sections, included)!, previous);
      }
      if (!active()) return "binding";
      this.db.assertAssetAccess?.();
      if (request && live.binding) {
        const figures = live.web!.flatMap(b => b.figures);
        const fallback = figures.find(f => f.fallback)?.fallback;
        const omitted = request.noTable && figures.some(f => f.kind === "table");
        if ((omitted || fallback) && pruneTables(live, request.noTable)) {
          if (!live.web!.some(b => b.figures.some(f => f.kind !== "metric"))) return "missing";
          staged = await this.presentation.stageLive(this.ownerKey, task, live, previous);
          if (!active()) return "binding";
          this.db.assertAssetAccess?.();
        }
        if (!preview) {
          if (request.chart && !figures.some(f => f.kind !== "metric")) return "missing";
          if ((request.table || task.analysis_plan?.delivery === "chart" || task.context?.visualization) && !figures.length) return "missing";
          if (dataOnly && !fallback && !omitted)
            this.broker.publish(task.id, "notice", {code:"VIEW_LAYOUT_RECOVERED", text:"已保留数据图表，跳过无法加载的交互内容。"});
          if (fallback || omitted)
            this.broker.publish(task.id, "notice", { code: "VIEW_DATA_FALLBACK", reason: fallback ?? "missing",
              text: omitted ? "部分内容已跳过，保留了可用图表。" : "部分图形未能绘制，已保留对应查询结果的明细表。" });
        }
      }
      if (previous?.live && previous.digest === staged.saved.digest) return;
      this.stagePresentation(task, review, staged);
    } catch (error) {
      // Never return parser diagnostics, generated code or source identifiers to the client.
      if (!(isAppError(error) && error.details?.reason === "invalid_fields")) return "binding";
      return classifyViewError(error);
    }
  }

  private async finishInteractive(task: TaskRecord, message: FinalAssistantMessage, results: ResultMeta[]): Promise<ViewIssue | undefined> {
    if (!this.canCompose(task)) return;
    if (!message.liveSource && !message.viewIssue && acceptsMarkdownTable(task, message.text)) return;
    // Only a plain answer or a single new-format block without any declaration
    // may use the unique observed schema. Never replace a supplied invalid ID.
    const generated = normalizeGeneratedWeb(message.web);
    const recovered = !message.viewIssue && (!message.liveSource || generated?.[0]?.iui)
      ? missingSource(task, message.text, results, this.sourceColumns, generated) : undefined;
    const web = recovered ?? generated;
    const source = recovered?.[0]?.source ?? message.liveSource;
    const issue = message.viewIssue ?? (source ? await this.tryProgram(task, source, false, web, results, !message.liveSource) : "missing");
    if (!issue) {
      if (recovered && !message.liveSource && tableRequest(task) && !requestedFigures(task).chart)
        this.broker.publish(task.id, "notice", { code: "TABLE_FALLBACK", reason: "missing", text: "已用保存的查询结果生成明细表。" });
      return;
    }
    if (this.staged?.staged.saved.live) this.withdrawPresentation("INVALID_VIEW");
    // Try the original projections synchronously before spending another
    // model turn. This goes through the same authorization, limits and stage.
    let recoveryIssue: ViewIssue | undefined;
    if (source && web?.[0]?.iui && !message.viewIssue && !task.deliveries?.failed && !task.deliveries?.queryFailed &&
        ["unsupported","state","syntax","missing","program"].includes(issue) &&
        !this.abortRequested && !this.timedOut && !this.closed) {
      const recoveredIssue = await this.tryProgram(task,source,false,web,results,false,true);
      if (!recoveredIssue) return;
      if (["unreviewed","binding","result_id","header_conflict","fields"].includes(recoveredIssue)) recoveryIssue = recoveredIssue;
    }
    const requested = needsTable(task, message.text);
    const table = tableRequest(task);
    if (table && !requested) return;
    const figures = requestedFigures(task);
    if (message.web && !figures.noTable && !figures.chart && !message.viewIssue && (requested || !requiresProgram(task)) &&
        !task.deliveries?.failed && !task.deliveries?.queryFailed && !this.abortRequested && !this.timedOut && !this.closed) {
      // Only missingSource may infer a projection. Partial recovery needs original declarations.
      const sections = tableSections(message.web, this.sourceColumns, task.analysis_review, requested, message.text.length);
      const live = sections && tableProgram(sections);
      if (live && !await this.stageProgram(task, live, false, sections)) {
        const partial = this.stagedPresentation(task.id)?.live?.web?.some(block => block.missingTables);
        this.broker.publish(task.id, "notice", { code: "TABLE_FALLBACK", reason: issue,
          text: partial ? "已保留来源可用的表格，其他表格未生成。" : "已用保存的查询结果生成明细表。" });
        return;
      }
    }
    if (recoveryIssue) return recoveryIssue;
    if (table !== "plain" && requiresProgram(task) && message.text && !task.deliveries?.failed && !task.deliveries?.queryFailed &&
        !this.abortRequested && !this.timedOut && !this.closed && Date.now() < this.taskDeadline) {
      // IUI already recovers invalid figure fields independently. A remaining
      // fields error belongs to the projection. Never ask for additional columns.
      const iui = web?.[0]?.iui;
      const repair = (web?.length ?? 1) === 1 && !(iui && issue === "fields") &&
        prepareViewRepair(issue, source, task.analysis_review, this.columnsFor(task));
      if (repair) {
        const candidate = await this.repairView(task, issue, repair.prompt);
        if (candidate?.source && (!iui || candidate.web?.[0]?.iui) && repair.accepts(candidate.source) &&
            !this.abortRequested && !this.timedOut && !this.closed &&
            !await this.tryProgram(task, candidate.source, false, candidate.web?.map(b=>({...b, at: message.web?.[0]?.at ?? message.text.length})), results)) return;
        if (this.abortRequested || this.timedOut || this.closed) return issue;
        this.broker.publish(task.id, "notice", { code: "VIEW_REPAIR_REJECTED", reason: issue, text: "图表修复未通过检查，已保留原结论和依据。" });
        return issue;
      }
    }
    if ((source || message.viewIssue) && this.canCompose(task)) {
      this.broker.publish(task.id, "notice", { code: "INTERACTIVE_FALLBACK", reason: issue,
        text: issue === "unreviewed" ? "找不到图表指定的查询结果，已保留正文和依据。" : "图表未生成，已保留正文和依据。" });
    }
    return issue;
  }

  /** One tool-free Pi turn, inside the original timer. Events from this
   * turn can supply only a candidate program. The original answer remains authoritative. */
  private async repairView(task: TaskRecord, issue: ViewIssue, prompt: string) {
    this.db.assertAssetAccess();
    const activeTools = this.agent.getActiveToolNames();
    const candidate: NonNullable<AnalysisSession["viewRepair"]> = {};
    const settled = new Promise<boolean>(resolve => { this.settledResolve = resolve; });
    this.viewRepair = candidate;
    this.broker.publish(task.id, "notice", { code: "VIEW_REPAIR", reason: issue, text: "正在修复图表，保留原结论和已复核的数据。" });
    try {
      this.agent.setActiveToolsByName([]);
      await this.agent.prompt(prompt);
      const aborted = await Promise.race([settled, delay(5_000).then(() => true)]);
      if (!aborted && !candidate.rejected) return candidate;
    } catch {
      // A provider error during the optional repair cannot replace a complete first answer.
      await Promise.race([settled, delay(5_000)]);
    } finally {
      this.viewRepair = undefined;
      this.agent.setActiveToolsByName(activeTools);
    }
  }

  /** The staged view of a running task, while the evidence review that authorized it is still current. */
  stagedPresentation(taskId: string): SavedPresentation | undefined {
    const staged = this.staged;
    return staged && staged.task.id === taskId && staged.task.status === "running" && staged.task.analysis_review === staged.review
      ? staged.staged.saved : undefined;
  }

  /**
   * Keep the last valid staged view of the running task and tell live clients which A2UI messages to
   * apply. Only the live frame carries the bound rows; the durable event keeps their size and digest.
   */
  private stagePresentation(task: TaskRecord, review: AnalysisReview | undefined, staged: StagedPresentation): void {
    this.staged = { task, review, staged };
    // Preview readers resolve the task from history before the final task write.
    this.saveTask(task);
    if (!this.app.uiEvents) return;
    const messages = staged.patch ?? [staged.message];
    this.broker.publish(task.id, "ui_message", {
      surface_id: staged.saved.surface_id, revision: staged.saved.revision, base_revision: staged.base_revision,
      status: "preview", change: staged.change, mode: staged.patch ? "patch" : "replace",
      review: presentationScope(task, staged.saved), digest: staged.saved.digest, messages,
    }, { persist: ({ messages: _messages, ...rest }) => ({ ...rest, bytes: Buffer.byteLength(JSON.stringify(messages)) }) });
  }

  /** Drop a staged view whose evidence is no longer the current review, and clear any client preview of it. */
  private withdrawPresentation(code: string): void {
    const staged = this.staged;
    if (!staged) return;
    this.staged = undefined;
    if (!this.app.uiEvents) return;
    this.broker.publish(staged.task.id, "ui_error", {
      surface_id: staged.staged.saved.surface_id, revision: staged.staged.saved.revision, code,
      message: "The staged view was withdrawn because its evidence review changed",
    });
  }

  private saveTask(task: TaskRecord): void {
    const staged = this.staged;
    const saved = staged?.staged.saved.live && staged.task === task && canPublish(task) && staged.review === task.analysis_review
      ? staged.staged.saved : undefined;
    if (saved) task.surface_id = saved.surface_id;
    this.history?.saveTask(this.ownerKey, task, saved);
    this.history?.saveSession(this.ownerKey, this.snapshot());
  }

  private finishTask(task: TaskRecord, durationMs?: number): void {
    this.uploads.delete(task);
    if (task.error) {
      task.error = describeTaskError(task.error);
      const reason = task.deliveries?.worker_reason;
      if (reason && task.error.code === "COMPUTATION_INCOMPLETE") {
        const causes: Record<string, string> = { out_of_memory: "内存不足", initialization: "进程初始化失败",
          signal: "进程被外部信号终止", exit: "进程意外退出", timeout: "计算超时", resource_pressure: "计算资源暂时不足" };
        task.error.title = "本地计算未完成 · " + (causes[reason] ?? "进程中断");
      }
      if (task.error.code === "MODEL_ERROR" && task.recovery_results?.length && !/400/.test(task.error.message))
        task.error.hint = "可以切换模型后继续分析，或先查看结果表。";
    }
    task.activity = taskActivity(task, this.history?.listEvents(task.id) ?? this.broker.list(task.id)).summary;
    const staged = this.staged?.task === task ? this.staged.staged : undefined;
    this.saveTask(task);
    if (this.staged?.task === task) this.staged = undefined;
    if (staged && this.app.uiEvents) {
      const data = { surface_id: staged.saved.surface_id, revision: staged.saved.revision };
      if (task.surface_id === staged.saved.surface_id) {
        this.broker.publish(task.id, "ui_ready", { ...data, status: "published",
          ...(task.error?.code === "TABLE_PARTIAL" && { partial_tables: true }) });
      } else {
        this.broker.publish(task.id, "ui_error", {
          ...data, code: task.error?.code ?? task.status,
          message: task.error?.message ?? "The task ended before the view was confirmed",
        });
      }
    }
    this.broker.publish(task.id, "task_finished", {
      ...(task.attachments && { attachments: task.attachments }),
      status: task.status,
      started_at: task.started_at,
      finished_at: task.finished_at,
      // Carried on the terminal event so a client that attached late (or missed deltas) can still
      // render the report without a second request.
      answer: task.answer ?? "",
      error: task.error ?? null,
      duration_ms: durationMs,
      execution_ms: task.execution_ms,
      waiting_ms: task.waiting_ms,
      clarifications: task.clarifications,
      glossary_hits: task.glossary_hits,
      analysis_plan: task.analysis_plan,
      result_sources: task.result_sources,
      evidence_status: task.evidence_status,
      deliveries: task.deliveries,
      activity: task.activity,
      turns: task.turns,
      usage: task.usage,
      context_usage: safeContextUsage(this.agent),
      results: task.results,
      recovery_results: task.recovery_results,
      business_results: task.business_results,
      operations: task.operations,
      source_requests: task.source_requests,
      source_recovery: task.source_recovery,
      ...(task.surface_id && { surface_id: task.surface_id }),
      artifacts: task.artifacts ?? [],
      calculation_files: task.calculation_files,
      diagrams: task.diagrams ?? [],
    });
  }

  async cancelTask(taskId?: string): Promise<boolean> {
    if (taskId && (this.current?.id !== taskId || this.current.status === "queued")) {
      const queued = this.queue.find((item) => item.record.id === taskId);
      if (queued) {
        queued.record.status = "cancelled";
        queued.record.finished_at = new Date().toISOString();
        queued.record.error = { code: "TASK_CANCELLED", message: "Task was cancelled before execution" };
        this.queue.splice(this.queue.indexOf(queued), 1);
        this.finishTask(queued.record);
        return true;
      }
      return false;
    }

    if (this.current?.status === "waiting_for_user") {
      this.endClarification(this.current, "TASK_CANCELLED");
      return true;
    }
    const running = this.current;
    if (!running || running.status !== "running") return false;

    if (this.abortRequested) return true;
    this.abortRequested = true;
    // Interrupt the pinned statement and the model together. A slow control connection must
    // not let the model advance to another tool after the user has stopped this task.
    const stoppingQuery = this.db.cancel().catch(() => false);
    void this.agent.abort().catch(() => undefined);
    // HTTP acknowledges a stop request, not completion. The DB lane still drains
    // cancellation before releasing the connection. Shutdown also waits here.
    if (!taskId) await stoppingQuery;
    return true;
  }

  async steer(text: string, taskId?: string): Promise<void> {
    const task = this.current;
    if (this.viewRepair) throw new AppError("SESSION_BUSY", "正在修复图表，请在完成后继续提问。");
    if (task?.status === "waiting_for_user" || this.stagedQuestion)
      throw new AppError("SESSION_BUSY", "请在追问卡片中回答当前问题。");
    if (!task || task.status !== "running" || (taskId && task.id !== taskId))
      throw new AppError("NO_ACTIVE_TASK", "No matching task is running");
    await this.agent.steer(text);
    this.broker.publish(task.id, "notice", { code: "STEERED", text });
  }

  unsubscribeAll(taskId: string, afterSeq = 0): TaskEvent[] {
    return this.broker.list(taskId, afterSeq);
  }

  watch(taskId: string, fn: (event: TaskEvent) => void, afterSeq = 0): () => void {
    this.getTask(taskId);
    const backlog = this.broker.list(taskId, afterSeq);
    for (const event of backlog) fn(event);
    return this.broker.subscribe(taskId, fn);
  }

  async close(options: { persist?: boolean } = {}): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const item of this.queue.splice(0)) {
      item.record.status = "cancelled";
      item.record.finished_at = new Date().toISOString();
      item.record.error = { code: "SESSION_CLOSED", message: "Session was closed" };
      this.finishTask(item.record);
    }
    await this.cancelTask();
    while (this.draining || this.changingModel || this.runningSavedQuery) await new Promise((resolve) => setTimeout(resolve, 10));
    this.agent.dispose();
    await this.db.close().catch(() => undefined);
    if (options.persist !== false) this.history?.saveSession(this.ownerKey, this.snapshot());
  }

  // -------------------------------------------------------------- pi mapping

  private mapEvent(event: any): void {
    const task = this.current;
    if (!task) return;
    // Pi can announce an attempted call even when no tool was available. Never
    // process the rejected arguments as a real operation or change delivery flags.
    if (this.viewRepair && (event.type === "tool_execution_start" || event.type === "tool_execution_end")) {
      this.viewRepair.rejected = true;
      return;
    }
    switch (event.type) {
      case "turn_start": {
        this.liveBuffer = "";
        this.liveAt = this.liveLength = this.liveOffset = 0;
        this.liveEpoch++;
        if (this.staged?.staged.saved.live) this.withdrawPresentation("SUPERSEDED");
        this.turns += 1;
        this.broker.publish(task.id, "turn_started", {
          turn: this.turns, model: this.agent.model?.id, thinking_level: this.agent.thinkingLevel,
          context_usage: safeContextUsage(this.agent),
        });
        break;
      }
      case "turn_end": {
        // Pi publishes message_end before persisting the message. At turn_end the
        // assistant response and tool results are in the projection used for context usage.
        const stats = this.agent.getSessionStats();
        this.broker.publish(task.id, "usage", { ...stats.tokens, context_usage: stats.contextUsage ?? null });
        break;
      }
      case "message_update": {
        if (this.viewRepair) break;
        const update = event.assistantMessageEvent as { type?: string; delta?: string } | undefined;
        if (update?.type === "text_delta" && update.delta) {
          // Keep the interaction envelope out of the text stream.
          this.streamInteractive(task, update.delta);
        } else if (update?.type === "thinking_delta" && update.delta) {
          this.broker.publish(task.id, "reasoning_delta", { text: update.delta });
        }
        break;
      }
      case "tool_execution_start": {
        this.requestedGroups.touch(event.toolName, this.turns);
        if (event.toolName === "result_transform" || event.toolName === "result_compute") {
          const id = event.args?.result_id ?? event.args?.source?.id;
          if (typeof id === "string" && /^res_[a-z0-9]{8,40}$/.test(id))
            (task.deliveries ??= { local: [] }).input = id;
        }
        if (SOURCE_TOOLS.has(event.toolName)) this.sourceInFlight.add(event.toolCallId);
        this.broker.publish(task.id, "tool_started", {
          call_id: event.toolCallId,
          tool: event.toolName,
          args: event.toolName === "execute_code" ? pythonArgs(event.args) : sanitizeArgs(event.args),
        });
        break;
      }
      case "tool_execution_end": {
        const result = event.result as { content?: Array<{ type?: string; text?: string }>; details?: unknown } | undefined;
        const output = result?.content?.find((part) => part.type === "text")?.text;
        const details = result?.details as ToolDetails | undefined;
        if (!event.isError && !details?.code && (details?.result_id || event.toolName === "workspace_list" || event.toolName === "execute_code"))
          this.savedAvailable = true;
        if (this.app.analysisWorkspace && !event.isError && details?.cached && details.result_id
            && (event.toolName === "query_execute" || event.toolName === "result_compute" || event.toolName === "result_transform")) {
          task.reused_results = [...new Set([...(task.reused_results ?? []), details.result_id])];
          this.saveTask(task);
        }
        this.sourceInFlight.delete(event.toolCallId);
        if (!this.sharedAssetFailure && SOURCE_TOOLS.has(event.toolName) &&
            (details?.code === "ASSET_ACCESS_REVOKED" || details?.code === "ASSET_CHANGED")) {
          this.sharedAssetFailure = { code: details.code, message: details.code === "ASSET_CHANGED"
            ? "共享资产连接配置已更新，请重新连接" : "共享资产已停用或使用权限已撤销" };
          this.agent.setActiveToolsByName(this.agent.getActiveToolNames().filter(name => !SOURCE_TOOLS.has(name)));
          this.broker.publish(task.id, "notice", { code: details.code, text: this.sharedAssetFailure.message });
        }
        if (!task.source_recovery && SOURCE_TOOLS.has(event.toolName) &&
            (details?.code === "SESSION_UNAVAILABLE" || this.db.snapshot().status === "unavailable")) {
          task.source_recovery = { code: "SESSION_UNAVAILABLE", in_flight: [...this.sourceInFlight], in_flight_requests: [...this.sourceRequestsInFlight] };
          this.agent.setActiveToolsByName(this.agent.getActiveToolNames().filter(name => !SOURCE_TOOLS.has(name)));
          this.broker.publish(task.id, "notice", { ...task.source_recovery, text: "源连接已失效，已停止本任务的源工具。可继续查看已保存证据；如需查询，请重连。" });
        }
        if (["erd_create", "analysis_diagram"].includes(event.toolName) && !event.isError && typeof details?.diagram_id === "string") {
          task.diagrams = [...new Set([...(task.diagrams ?? []), details.diagram_id])];
          this.saveTask(task);
        }
        const python = event.toolName === "execute_code";
        const failed = Boolean(event.isError || details?.code);
        const pythonDetails = result?.details as { execution_id?: unknown; datasets?: unknown; artifacts?: CalculationFile[] } | undefined;
        const delivery = task.deliveries ??= { local: [] };
        if (localTools.has(event.toolName)) {
          const outputs = failed ? [] : datasetsOf(event.toolName, details, pythonDetails);
          if (!outputs.length) {
            delivery.failed = details?.code ?? "NO_SAVED_OUTPUT";
            if (details?.worker_reason) delivery.worker_reason = details.worker_reason;
          } else {
            delete delivery.worker_reason;
            delete delivery.failed;
            delivery.local.push(...outputs.map(item => item.result_id));
          }
        } else if (event.toolName === "query_execute") {
          if (failed && details?.code) delivery.queryFailed = details.code;
          else if (details?.result_id) delete delivery.queryFailed;
        }
        if (python && !event.isError && !details?.code && pythonDetails?.artifacts?.length) {
          const files = task.calculation_files ??= [];
          for (const file of pythonDetails.artifacts) {
            if (files.some(f => f.id === file.id)) continue;
            files.push(file);
            if (this.app.uiEvents) this.broker.publish(task.id, "artifact_ready", { artifact_id: file.id, kind: "calculation_file" });
          }
          this.saveTask(task);
        }
        this.broker.publish(task.id, "tool_finished", {
          call_id: event.toolCallId,
          tool: event.toolName,
          is_error: Boolean(event.isError || details?.code),
          error_code: details?.code,
          source_blocked: details?.source_blocked,
          duration_ms: event.durationMs ?? null,
          summary: !python && output ? output.slice(0, 400) : undefined,
          details: python ? { execution_id: pythonDetails?.execution_id, datasets: pythonDetails?.datasets, code: details?.code } : result?.details,
        });
        if (!event.isError && !details?.code) {
          const fields = Array.isArray(details?.columns) ? details.columns.map(c => c.name).filter(name => typeof name === "string") : [];
          if (event.toolName === "result_read" && details?.result_id) this.rememberResult(task, details.result_id, fields);
          // Identifiers and counts only: the rows stay behind the authorized result endpoints.
          for (const dataset of datasetsOf(event.toolName, details, pythonDetails)) {
            this.rememberResult(task, dataset.result_id, fields);
            if (this.app.uiEvents) this.broker.publish(task.id, "dataset_ready", dataset);
          }
          if (!this.app.uiEvents) break;
          if (typeof details?.diagram_id === "string") this.broker.publish(task.id, "artifact_ready", { artifact_id: details.diagram_id, kind: "diagram" });
        }
        break;
      }
      case "agent_settled": {
        if (!this.viewRepair) this.settledAborted = Boolean(event.aborted);
        this.settledResolve?.(Boolean(event.aborted));
        this.settledResolve = undefined;
        break;
      }
      case "auto_retry_start": {
        this.broker.publish(task.id, "retry", { attempt: event.attempt, max_attempts: event.maxAttempts, error: safeAttachmentError(event.errorMessage, task.attachments) });
        break;
      }
      case "compaction_start": {
        this.broker.publish(task.id, "context_compacting", { reason: event.reason, context_usage: safeContextUsage(this.agent) });
        break;
      }
      case "compaction_end": {
        this.broker.publish(task.id, "context_compacted", {
          reason: event.reason, aborted: event.aborted, completed: Boolean(event.result),
          context_usage: safeContextUsage(this.agent),
        });
        break;
      }
      case "message_end": {
        const message = event.message as
          | { role?: string; stopReason?: string; errorMessage?: string; content?: Array<{ type?: string; text?: string }>;
              usage?: { input?: number; output?: number } }
          | undefined;
        if (message?.role === "assistant") {
          const rawText = (message.content ?? [])
            .filter((part) => part.type === "text" && typeof part.text === "string")
            .map((part) => part.text)
            .join("")
            .trim();
          const hasTools = (message.content ?? []).some(part => part.type === "toolCall");
          // A response boundary is distinct from turn_end (which includes tool execution).
          // Only the envelope is needed to account for model response time.
          this.broker.publish(task.id, "model_response", {
            turn: this.turns, has_tools: hasTools,
            stop_reason: ["stop", "toolUse", "error", "length", "aborted"].includes(message.stopReason ?? "") ? message.stopReason : undefined,
            input_tokens: Number.isSafeInteger(message.usage?.input) ? message.usage?.input : undefined,
            output_tokens: Number.isSafeInteger(message.usage?.output) ? message.usage?.output : undefined,
          });
          const parsed = splitLiveAnswer(rawText);
          if (this.viewRepair) {
            if (!hasTools && message.stopReason === "stop" && parsed.closed && parsed.source && !parsed.issue && (parsed.web?.length ?? 1) === 1) {
              this.viewRepair.source = parsed.source;
              this.viewRepair.web = parsed.web;
            } else this.viewRepair.rejected = true;
            break;
          }
          const cleaned = parsed.prose.replaceAll("[[findings]]", "").trim();
          // Publication follows the model response. Strip only a standalone
          // delivery claim, preserving numbers, evidence and analytical text.
          const prose = parsed.web?.[0]?.iui ? cleaned.replace(
            /^(?:图表|热力图|柱状图|折线图|饼图|环形图|散点图|面积图|漏斗图)已(?:重新)?(?:绘制|画好|生成|重画|绘好)(?:完成|成功)?(?:[：:。！!，,\s]+|$)/u, ""
          ) : cleaned;
          const final = !hasTools && message.stopReason === "stop";
          const text = prose || (final && parsed.closed && parsed.source && this.canCompose(task)
            ? this.continuation || (this.sourceColumns.size ? "交互视图" : "交互演示") : "");
          if (hasTools || message.stopReason !== "stop") {
            this.liveEpoch++;
            if (this.staged?.staged.saved.live) this.withdrawPresentation(this.abortRequested ? "TASK_CANCELLED" : "SUPERSEDED");
          }
          const ready = text && final && !this.stagedQuestion && !this.abortRequested && !this.timedOut &&
            !this.sharedAssetFailure && task.analysis_plan?.scope_status !== "needs_clarification";
          if (ready || (!task.analysis_plan && text)) task.answer = text;
          if (ready && (task.context?.recovery !== "recalculate" || task.result_sources?.length) && !task.deliveries?.failed && !task.deliveries?.queryFailed) {
            // Completed model response, not an intermediate query preview. Final task status
            // still arrives after result/artifact bookkeeping and can supersede this view.
            this.broker.publish(task.id, "answer_ready", { answer: text, ...(parsed.web && {inline_ui:true}) });
          }
          this.finalMessage = {
            web: parsed.web?.map(b => ({...b, at: text === parsed.prose ? b.at : text.length})),
            liveSource: parsed.source,
            viewIssue: parsed.issue ?? (parsed.source && !parsed.closed ? "missing" : undefined),
            text, stopReason: message.stopReason, errorMessage: message.errorMessage,
            hasTools,
          };
          this.saveTask(task);
        }
        break;
      }
      default:
        break;
    }
  }
}

interface ToolDetails {
  worker_reason?: string;
  columns?: Array<{ name: string }>;
  code?: string;
  diagram_id?: unknown;
  source_blocked?: boolean;
  result_id?: string;
  cached?: boolean;
  row_count?: unknown;
  rows?: unknown;
  truncated?: unknown;
}

const CONTINUE_TOOLS = new Set(["session_info", "workspace_list", "analysis_plan", "result_read",
  ...localTools, "ask_user", "skill_load"]);
const DATASET_TOOLS = new Set(["query_execute", "query_explain", "result_compute", "result_transform"]);

function recoverableTableError(error: unknown) {
  return isAppError(error) && ["INVALID_INPUT", "RESULT_NOT_FOUND", "RESULT_FAILED"].includes(error.code);
}

/** Committed datasets a finished tool call produced, as identifiers and counts. */
function datasetsOf(tool: string, details: ToolDetails | undefined, python: { datasets?: unknown } | undefined) {
  const rows = (value: unknown) => (Number.isFinite(Number(value)) ? Number(value) : null);
  if (tool === "execute_code") {
    return (Array.isArray(python?.datasets) ? python.datasets : []).flatMap((item: { result_id?: unknown; row_count?: unknown; completeness?: unknown }) =>
      typeof item?.result_id === "string"
        ? [{ result_id: item.result_id, tool, rows: rows(item.row_count), completeness: item.completeness === "partial" ? "partial" : "complete" }]
        : []);
  }
  if (!DATASET_TOOLS.has(tool) || typeof details?.result_id !== "string") return [];
  return [{
    result_id: details.result_id, tool, rows: rows(details.row_count ?? details.rows),
    truncated: details.truncated === "rows" || details.truncated === "bytes" ? details.truncated : "none",
    cached: Boolean(details.cached),
  }];
}

function sanitizeArgs(args: unknown): Record<string, unknown> | undefined {
  if (!args || typeof args !== "object") return undefined;
  const output: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args as Record<string, unknown>)) {
    if (typeof value === "string") output[key] = value.length > 4_000 ? `${value.slice(0, 4_000)}…` : value;
    else output[key] = value;
  }
  return output;
}

function pythonArgs(args: unknown): Record<string, unknown> {
  const code = (args as { code?: unknown } | undefined)?.code;
  return { language: "python", code_sha256: typeof code === "string" && code.length <= 65_536 ? sha256(code) : undefined };
}

function diffUsage(a: ReturnType<AgentSession["getSessionStats"]>, b: ReturnType<AgentSession["getSessionStats"]>): TaskUsage {
  return {
    input: b.tokens.input - a.tokens.input,
    output: b.tokens.output - a.tokens.output,
    cacheRead: b.tokens.cacheRead - a.tokens.cacheRead,
    cacheWrite: b.tokens.cacheWrite - a.tokens.cacheWrite,
    cost: b.cost - a.cost,
  };
}

function safeContextUsage(agent: AgentSession) {
  try {
    return agent.getContextUsage() ?? null;
  } catch {
    return null;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}
