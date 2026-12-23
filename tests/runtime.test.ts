import assert from "node:assert/strict";
import { it } from "node:test";
import { AnalysisSession } from "../src/agent/runtime.js";
import { EventBroker } from "../src/agent/events.js";
import { cleanup, testConfig, until } from "./support.js";

async function fixture(run: (emit: (event: any) => void, goal: string, agent: any) => Promise<void> | void) {
  const app = await testConfig();
  const broker = new EventBroker();
  let session: AnalysisSession;
  const stats = { tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, cost: 0 };
  const agent = {
    prompt: async (goal: string) => run((event) => (session as any).mapEvent(event), goal, agent),
    abort: async () => {}, dispose: () => {}, getSessionStats: () => stats,
    getActiveToolNames: () => [], setActiveToolsByName: () => {},
  };
  const db = { observeOperations: (_: unknown, run: () => Promise<void>) => run(), snapshot: () => ({ queries: { used: 0 }, status: "ready" }), listResults: async () => [],
    touch: () => {}, close: async () => {}, cancel: async () => true };
  session = new (AnalysisSession as any)("sess_test", "owner", db, agent, [], broker, app, {}, {}, "fixture", { files: [], prompt: "" });
  return { session, broker, agent, app, close: async () => { await session.close(); await cleanup(app); } };
}

function message(emit: (event: any) => void, stopReason: string, text = "", errorMessage?: string) {
  emit({ type: "message_end", message: { role: "assistant", stopReason, errorMessage,
    content: text ? [{ type: "text", text }] : [] } });
}

for (const [reason, status, code] of [
  ["error", "failed", "MODEL_ERROR"], ["length", "incomplete", "MODEL_OUTPUT_TRUNCATED"],
  ["stop", "incomplete", "TASK_INCOMPLETE"], ["aborted", "incomplete", "TASK_INTERRUPTED"],
] as const) {
  it(`reports ${reason} with no complete answer as ${status}`, async () => {
    const f = await fixture((emit) => {
      emit({ type: "turn_start" }); message(emit, reason, reason === "length" ? "partial answer" : "", "provider unavailable");
      emit({ type: "agent_settled", aborted: reason === "aborted" });
    });
    try {
      const task = f.session.submit("analyse");
      await until(() => !!task.finished_at);
      assert.equal(task.status, status);
      assert.equal(task.error?.code, code);
      if (reason === "length") assert.equal(task.answer, "partial answer");
    } finally { await f.close(); }
  });
}

it("allows a recovered model/tool failure to finish successfully", async () => {
  const f = await fixture((emit) => {
    emit({ type: "turn_start" }); message(emit, "error", "", "temporary provider failure");
    emit({ type: "tool_execution_end", toolName: "query_execute", isError: true });
    emit({ type: "turn_start" }); message(emit, "stop", "Verified result: 12 rows");
    emit({ type: "agent_settled", aborted: false });
  });
  try {
    const task = f.session.submit("analyse");
    await until(() => !!task.finished_at);
    assert.equal(task.status, "succeeded");
    assert.equal(task.error, undefined);
  } finally { await f.close(); }
});

it("counts turns separately for each queued task", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const f = await fixture(async (emit, goal) => {
    if (goal === "first") await gate;
    emit({ type: "turn_start" }); message(emit, "stop", "done"); emit({ type: "agent_settled" });
  });
  try {
    const first = f.session.submit("first");
    const second = f.session.submit("second");
    release();
    await until(() => !!second.finished_at);
    assert.equal(first.turns, 1);
    assert.equal(second.turns, 1);
    for (const task of [first, second]) {
      const started = f.broker.list(task.id).find(e => e.type === "task_started");
      assert.ok(started && !("max_turns" in started.data));
    }
  } finally { release(); await f.close(); }
});

it("fails queued work before calling the model if cancellation invalidated the connection", async () => {
  let calls = 0; let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const f = await fixture(async (emit) => {
    calls++; emit({ type: "turn_start" }); await gate;
    message(emit, "stop", "partial result"); emit({ type: "agent_settled" });
  });
  try {
    f.session.submit("first"); const queued = f.session.submit("second");
    (f.session.db as any).snapshot = () => ({ status: "unavailable", unavailable_reason: "Doris connection killed", queries: { used: 0 } });
    release(); await until(() => !!queued.finished_at);
    assert.equal(calls, 1); assert.equal(queued.status, "failed"); assert.equal(queued.error?.code, "SESSION_UNAVAILABLE");
  } finally { release(); await f.close(); }
});

it("continues past 40 tool turns and accepts the final answer", async () => {
  const f = await fixture((emit) => {
    for (let i = 0; i < 41; i++) {
      emit({ type: "turn_start" });
      emit({ type: "message_end", message: { role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall" }] } });
      emit({ type: "turn_end" });
    }
    emit({ type: "turn_start" });
    message(emit, "stop", "Analysis complete");
    emit({ type: "turn_end" });
    emit({ type: "agent_settled" });
  });
  try {
    const task = f.session.submit("analyse");
    await until(() => !!task.finished_at);
    assert.equal(task.status, "succeeded");
    assert.equal(task.turns, 42);
    assert.equal(task.answer, "Analysis complete");
  } finally { await f.close(); }
});

it("does not use an earlier progress message as a final answer", async () => {
  const f = await fixture((emit) => {
    emit({ type: "turn_start" }); message(emit, "toolUse", "I will query the table");
    message(emit, "stop", ""); emit({ type: "agent_settled" });
  });
  try {
    const task = f.session.submit("analyse");
    await until(() => !!task.finished_at);
    assert.equal(task.status, "incomplete");
  } finally { await f.close(); }
});

it("counts retry continuations without tool calls", async () => {
  const f = await fixture((emit) => {
    emit({ type: "turn_start" }); message(emit, "error", "", "retryable"); emit({ type: "turn_end" });
    emit({ type: "auto_retry_start", attempt: 1 }); emit({ type: "turn_start" });
    message(emit, "stop", "late answer"); emit({ type: "agent_settled" });
  });
  try {
    const task = f.session.submit("analyse");
    await until(() => !!task.finished_at);
    assert.equal(task.status, "succeeded");
    assert.equal(task.turns, 2);
    assert.equal(task.answer, "late answer");
  } finally { await f.close(); }
});

for (const cancel of [false, true]) {
  it(cancel ? "marks explicit active cancellation cancelled" : "marks task timeout failed", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const f = await fixture(async (emit) => {
      emit({ type: "turn_start" }); await gate;
      message(emit, "aborted", "partial"); emit({ type: "agent_settled", aborted: true });
    });
    f.agent.abort = async () => release();
    try {
      if (!cancel) f.app.budgets.taskTimeoutMs = 10;
      const task = f.session.submit("analyse");
      if (cancel) assert.equal(await f.session.cancelTask(task.id), true);
      await until(() => !!task.finished_at);
      assert.equal(task.status, cancel ? "cancelled" : "failed");
      assert.equal(task.error?.code, cancel ? "TASK_CANCELLED" : "TASK_TIMEOUT");
      assert.equal(task.answer, "partial");
    } finally { release(); await f.close(); }
  });
}

it("acknowledges a stop without waiting for a slow control connection and keeps the lane reserved", async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const f = await fixture(async emit => {
    emit({ type: "turn_start" });
    await gate;
    message(emit, "aborted");
    emit({ type: "agent_settled", aborted: true });
  });
  try {
    f.session.db.cancel = async () => { await gate; return true; };
    const task = f.session.submit("slow stop");
    const accepted = await Promise.race([f.session.cancelTask(task.id),
      new Promise<boolean>(resolve => setTimeout(() => resolve(false), 1000).unref())]);
    assert.equal(accepted, true);
    assert.equal(f.session.snapshot().cancelling_task_id, task.id);
    assert.equal(f.session.snapshot().current_task_id, task.id);
    release();
    await until(() => !!task.finished_at);
    assert.equal(task.status, "cancelled");
    assert.equal(f.session.snapshot().current_task_id, null);
    assert.equal(f.session.snapshot().cancelling_task_id, undefined);
  } finally { release(); await f.close(); }
});

it("cancels only the requested queued task and preserves the active task", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const f = await fixture(async (emit) => { await gate; emit({ type: "turn_start" }); message(emit, "stop", "done"); emit({ type: "agent_settled" }); });
  try {
    const active = f.session.submit("active");
    const queued = f.session.submit("queued");
    assert.equal(await f.session.cancelTask(queued.id), true);
    assert.equal(queued.status, "cancelled");
    release(); await until(() => !!active.finished_at);
    assert.equal(active.status, "succeeded");
    assert.equal(await f.session.cancelTask(active.id), false);
  } finally { release(); await f.close(); }
});
