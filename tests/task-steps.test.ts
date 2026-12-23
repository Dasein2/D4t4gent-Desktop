import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { parseHTML } from "linkedom";
import { createTaskSteps } from "../web/task-steps.js";
import { formatActivityDuration } from "../web/task-activity.js";

function harness(restored = false) {
  const { document } = parseHTML("<html><body><main></main></body></html>");
  const host = document.querySelector("main")!;
  const source = readFileSync(new URL("../web/task-progress.js", import.meta.url), "utf8");
  const visits: string[] = [];
  let clock = 21_000, serial = 0;
  const card = runInNewContext(source.replace(/^import .*;\r?\n/m, "").replaceAll("export function", "function") +
    "\ncreateTaskProgress(host, options)", { document, formatActivityDuration, host,
    options: { task: { status: "running", id: restored ? "restored" : undefined },
      mountSteps: createTaskSteps, now: () => clock, inspect: (id: string) => visits.push(id) } });
  const get = (selector: string) => host.querySelector(selector)!;
  function send(type: string, data = {}, seq = ++serial) {
    card.observe({ type, data, seq, at: new Date(clock - (restored ? 10_000 : 0)).toISOString() });
    clock += 125;
  }
  return { card, send, get, visits, host };
}

test("only genuine overlapping calls count as parallel and replay never restarts a call", () => {
  const { card, send, get, visits, host } = harness();
  send("message_delta", { text: "do not render this" });
  send("tool_started", { tool: "query_execute" });
  assert.equal(get(".step-toggle").hidden, true);
  const first = { call_id: "sql-internal-id", tool: "query_execute", args: { sql: "SELECT secret" } };
  send("tool_started", first, 10);
  send("tool_started", { ...first, call_id: "different" }, 10);
  assert.equal(get(".step-toggle").textContent, "1 次调用");
  send("tool_started", { tool: "query_explain", call_id: "check" }, 11);
  assert.equal(get(".step-toggle").textContent, "2 项并行");
  assert.equal(host.querySelectorAll(".step-group").length, 1);
  assert.doesNotMatch(host.innerHTML, /sql-internal-id|SELECT secret|query_execute|do not render/);
  card.connection("reconnecting");
  assert.equal(card.runningLabel, "");
  assert.doesNotMatch(get(".step-panel").textContent!, /进行中|并行/);
  assert.match(get(".step-panel").textContent!, /待同步/);
  card.connection("connected");
  send("tool_finished", { call_id: "check", duration_ms: 108 }, 12);
  assert.equal(card.runningLabel, "正在查询数据");
  send("tool_finished", { call_id: first.call_id, duration_ms: 1510 }, 13);
  send("tool_started", first, 14);
  assert.equal(card.runningLabel, "正在核对本轮结果");
  assert.equal(get(".step-branch").getAttribute("aria-expanded"), "false");
  send("task_finished", { status: "succeeded" }, 15);
  assert.equal(get(".step-panel").getAttribute("aria-hidden"), "true");
  get(".step-toggle").click();
  get(".step-branch").click();
  assert.equal(get(".step-children").getAttribute("aria-hidden"), "false");
  assert.match(get(".step-call").textContent!, /完成 · 1.5 s/);
  get(".step-call").click();
  assert.deepEqual(visits, [first.call_id]);
});

test("recovered history, interrupted work, retry and an explicit error retain distinct states", () => {
  const { card, send, get, host } = harness(true);
  send("tool_started", { tool: "unknown_secret_tool", call_id: "x" });
  assert.ok(!host.querySelector("[data-fresh]"));
  send("tool_finished", { call_id: "x", is_error: true, summary: "secret result" });
  send("retry", { attempt: 2 });
  assert.match(card.runningLabel, /重试/);
  assert.equal(get(".step-group").dataset.status, "error");
  send("tool_started", { tool: "query_execute", call_id: "y" });
  send("task_finished", { status: "cancelled" });
  send("tool_finished", { call_id: "y" });
  assert.equal(get(".step-group:last-child").dataset.status, "unknown");
  assert.match(get(".step-panel").textContent!, /未收到结果/);
  assert.doesNotMatch(get(".step-panel").textContent!, /secret|完成|进行中/);
  assert.equal(get(".step-toggle").textContent, "2 次调用");
});

test("the short index retains live work, limits completed groups and bounds repeated calls", () => {
  const { host, send, get } = harness();
  send("tool_started", { call_id: "live", tool: "data_discover" });
  for (let i = 0; i < 10; i++) {
    send("tool_started", { call_id: String(i), tool: i % 2 ? "analysis_review" : "query_execute" });
    send("tool_finished", { call_id: String(i) });
  }
  assert.equal(host.querySelectorAll(".step-group").length, 4);
  assert.match(get(".step-group").textContent!, /了解数据/);
  for (let i = 0; i < 10; i++) {
    send("tool_started", { call_id: "review" + i, tool: "analysis_review" });
    send("tool_finished", { call_id: "review" + i });
  }
  assert.equal(get(".step-group:last-child").querySelectorAll(".step-call").length, 5);
  assert.match(get(".step-group:last-child").textContent!, /更早的调用见执行过程/);
  send("question_asked");
  assert.ok(!host.querySelector('[data-status="active"]'));
  assert.equal(get(".task-progress").dataset.state, "waiting");
  send("question_answered");
  send("task_started", { resumed: true });
  send("tool_started", { call_id: "new", tool: "result_compute" });
  assert.match(get(".step-group:last-child").textContent!, /计算指标/);
});

test("replaying earlier answered questions keeps the latest restored prompt usable", () => {
  const html = readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
  const { document } = parseHTML("<html><body><main></main></body></html>");
  const state = { taskId: "t", assistantEl: document.querySelector("main"), pendingQuestion: null,
    taskMeta: { clarifications: [{ id: "old", answer: { text: "yes" } }, { id: "current" }] }, clarificationCards: new Map() };
  const nodes: Record<string, any> = {};
  runInNewContext(html.slice(html.indexOf("function showClarification("), html.indexOf("function calculationDownload(")) +
    `showClarification({id:"current"}, "t");
    $("taskPill").textContent = "正在分析…";
    showClarification({id:"old"}, "t");
    handleClarificationAnswer({question_id:"old"}, "t");
    showClarification({id:"current"}, "t");`, { state, $: (id: string) => nodes[id] ??= { dataset: {} },
      composer: { update() {} }, ensureAssistant() {}, closeSegment() {}, isNearBottom: () => false,
      clarificationCard: () => ({ finish() {} }) });
  assert.equal(state.pendingQuestion, "current");
  assert.equal(state.clarificationCards.size, 1);
  assert.equal(nodes.taskPill.textContent, "等待回答");
});
