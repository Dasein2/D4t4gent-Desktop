import { initBusinessContext } from "/business-context.js";
import { initCatalog } from "/catalog.js";
import { initGlossary } from "/glossary.js";
import { initSqlLibrary } from "/sql-library.js";
import { diagramTitle } from "/diagrams.js";
import { sessionTitle } from "/assets.js";
import { resultCatalog, organizeResults, labelEvidence, resultColumnLabel } from "/answer-evidence.js";

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

export function initWorkbench({ api, state, downloadFile, openResult, openSession, renderBusinessReport, openSource, diagrams, onCompose, onCatalogReveal }) {
  let results = [];
  const context = el("aside", "context-panel");
  context.id = "analysisContext";
  context.setAttribute("aria-label", "分析上下文");
  const tabs = el("div", "context-tabs");
  const sections = {};
  const tabButtons = {};
  let activeTab = "catalog";
  const evidencePanes = {};
  const evidenceButtons = {};
  let activeEvidence = "results";
  function activateEvidence(key) {
    activeEvidence = key;
    for (const [name, pane] of Object.entries(evidencePanes)) pane.hidden = name !== key;
    for (const [name, button] of Object.entries(evidenceButtons)) button.setAttribute("aria-pressed", String(name === key));
    if (key === "session") void refreshDiagrams();
    if (key === "session") void loadDatasets();
  }
  function activateTab(key) {
    activeTab = key;
    for (const [name, section] of Object.entries(sections)) section.hidden = name !== key;
    for (const [name, button] of Object.entries(tabButtons)) button.setAttribute("aria-pressed", String(name === key));
    if (key !== "catalog") catalog.close();
    else catalog.activate();
    if (key === "evidence" && activeEvidence === "session") void refreshDiagrams();
  }
  for (const [key, title] of [
    ["catalog", "目录"],
    ["evidence", "证据"],
    ["business", "知识"],
  ]) {
    const button = el("button", "ghost", title);
    button.setAttribute("aria-controls", "context-" + key);
    button.setAttribute("aria-pressed", String(key === "catalog"));
    const section = el("section", "context-content");
    section.id = "context-" + key;
    section.hidden = key !== "catalog";
    sections[key] = section;
    button.onclick = () => activateTab(key);
    tabButtons[key] = button;
    tabs.append(button);
  }
  context.append(tabs, ...Object.values(sections));
  document.querySelector("main").append(context);
  // The context rail can be folded away so the conversation and charts get the full width.
  const layout = document.querySelector("main");
  const contextCollapseKey = "data-agent-context-collapsed";
  const collapseButton = el("button", "ghost context-collapse");
  collapseButton.type = "button";
  // Narrow desktops (1002–1279px) start folded so the report keeps its reading width; the
  // stored preference wins once someone has chosen, and 1280px+ starts open as before.
  const narrowDesktop = matchMedia("(width < 1280px)");
  function setContextCollapsed(collapsed) {
    layout.classList.toggle("context-collapsed", collapsed);
    const label = collapsed ? "展开分析上下文" : "收起分析上下文";
    collapseButton.setAttribute("aria-expanded", String(!collapsed));
    collapseButton.setAttribute("aria-label", label);
    collapseButton.title = label;
    collapseButton.innerHTML =
      '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="' +
      (collapsed ? "m14 6-6 6 6 6" : "m10 6 6 6-6 6") +
      '" /></svg>';
  }
  const storedCollapsed = localStorage.getItem(contextCollapseKey);
  setContextCollapsed(storedCollapsed === null ? narrowDesktop.matches : storedCollapsed === "true");
  narrowDesktop.addEventListener("change", (event) => {
    if (localStorage.getItem(contextCollapseKey) === null) setContextCollapsed(event.matches);
  });
  collapseButton.onclick = () => {
    const collapsed = !layout.classList.contains("context-collapsed");
    setContextCollapsed(collapsed);
    localStorage.setItem(contextCollapseKey, String(collapsed));
  };
  tabs.append(collapseButton);
  /** Opening evidence from a citation or a figure control must never land on a folded rail. */
  function revealTab(key, evidence) {
    if (evidence) activateEvidence(evidence);
    setContextCollapsed(false);
    activateTab(key);
    onCatalogReveal?.();
  }
  /** Below 1280px the rail starts folded; a citation opens it in place instead of hiding the value.
      The phone shell is excluded: there the citation's dialog is the whole evidence view. */
  function revealEvidence(evidence = "results") {
    if (window.innerWidth >= 1002 && window.innerWidth < 1280) revealTab("evidence", evidence);
  }
  const knowledgeTabs = el("div", "knowledge-tabs"), knowledge = [];
  sections.business.append(knowledgeTabs);
  for (const [key, title] of [["documents", "业务资料"], ["glossary", "术语库"], ["sql-library", "SQL 库"]]) {
    const panel = el("div"), button = el("button", "ghost", title);
    panel.id = "knowledge-" + key;
    panel.hidden = knowledge.length > 0;
    button.type = "button";
    button.setAttribute("aria-controls", panel.id);
    button.setAttribute("aria-pressed", String(!panel.hidden));
    button.onclick = () => {
      for (const entry of knowledge) {
        entry.panel.hidden = entry.panel !== panel;
        entry.button.setAttribute("aria-pressed", String(entry.panel === panel));
      }
    };
    knowledge.push({ button, panel });
    knowledgeTabs.append(button);
    sections.business.append(panel);
  }
  const businessContext = initBusinessContext({ api, state, panel: knowledge[0].panel, trigger: document.querySelector("#btnBusinessContext") });
  const glossary = initGlossary({ api, state, panel: knowledge[1].panel });
  const sqlLibrary = initSqlLibrary({ api, state, panel: knowledge[2].panel, openResult, openSource,
    onRun: result => {
      if (state.session?.queries && result.queries_used != null) {
        state.session.queries.used = result.queries_used;
        queryCount.textContent = String(result.queries_used);
      }
      void refreshContext();
    } });
  document.querySelector("#taskbar").after(el("div", "budget-strip", "源数据只读"));
  const revealCatalog = () => { activateTab("catalog"); onCatalogReveal?.(); };
  const catalog = initCatalog({ api, state, panel: sections.catalog, reveal: revealCatalog, onDraft: onCompose,
    openErd: diagrams && ((objects, neighbors) => diagrams.generate({ kind: "erd", objects, neighbors })) });
  catalog.sessionChanged();
  const evidenceTabs = el("div", "evidence-tabs");
  evidenceTabs.setAttribute("role", "group");
  evidenceTabs.setAttribute("aria-label", "证据类型");
  sections.evidence.append(evidenceTabs);
  for (const [key, title] of [["results", "结果"], ["session", "执行"]]) {
    const pane = el("div", "evidence-pane");
    pane.id = "evidence-" + key;
    pane.hidden = key !== "results";
    const button = el("button", "ghost");
    button.type = "button";
    button.textContent = title;
    button.setAttribute("aria-controls", pane.id);
    button.setAttribute("aria-pressed", String(key === "results"));
    button.onclick = () => activateEvidence(key);
    evidencePanes[key] = pane;
    evidenceButtons[key] = button;
    evidenceTabs.append(button);
    sections.evidence.append(pane);
  }
  const sessionDetails = el("div", "session-context"),
    datasets = el("div", "result-list"),
    snapshots = el("div", "result-list"),
    timeline = el("div", "evidence-timeline");
  const usageNote = el("p", "muted", "Token / 上下文使用量将在模型响应后更新。");
  const taskDetails = el("div", "execution-details");
  const taskId = el("span"), turn = el("span"), queryCount = el("span");
  taskId.id = "taskId";
  turn.id = "turnInfo";
  taskDetails.append(taskId, turn);
  evidencePanes.session.append(
    sessionDetails,
    taskDetails,
    usageNote,
    el("h3", "", "工作区数据集"),
    datasets,
    el("h3", "", "本地快照"),
    snapshots,
    el("h3", "", "本次执行记录"),
    timeline,
  );
  const resultList = el("div", "result-list");
  const resultSearch = el("input", "result-search");
  resultSearch.type = "search";
  resultSearch.placeholder = "搜索名称、字段、行数或结果 ID";
  resultSearch.setAttribute("aria-label", "搜索会话结果");
  evidencePanes.results.append(resultSearch, resultList);
  const diagramList = el("div", "result-list");
  if (diagrams) evidencePanes.session.append(el("h3", "", "分析记录"), diagramList);
  let diagramLookup;
  async function refreshDiagrams(requested = state.sessionId) {
    if (!diagrams || activeTab !== "evidence" || activeEvidence !== "session" || requested !== state.sessionId) return;
    diagramLookup?.abort();
    if (!requested) { diagramList.replaceChildren(); return; }
    if (diagramList.dataset.session !== requested) {
      diagramList.dataset.session = requested;
      diagramList.replaceChildren(el("p", "muted", "加载分析图…"));
    }
    const controller = new AbortController();
    diagramLookup = controller;
    try {
      const payload = await api(`/v1/sessions/${encodeURIComponent(requested)}/diagrams`, { signal: controller.signal });
      if (controller.signal.aborted || requested !== state.sessionId) return;
      const rows = payload.diagrams.map(artifact => {
        const item = el("button", "result-item");
        item.type = "button";
        item.append(el("strong", "", artifact.title), el("small", "muted", diagramTitle(artifact.kind) + " · " +
          new Date(artifact.created_at).toLocaleString([], { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })));
        item.onclick = () => diagrams.open(artifact.id, requested, artifact.kind);
        return item;
      });
      diagramList.replaceChildren(...(rows.length ? rows : [el("p", "muted", "本会话尚未生成分析图。")]));
    } catch (error) {
      if (!controller.signal.aborted && requested === state.sessionId) diagramList.textContent = error.message;
    }
  }
  let names = new Map(), contextRequest = 0;
  const viewLabels = new Map(), viewFields = new Map();
  function setViewLabels(taskId, labels, fields) {
    viewFields.set(taskId, fields);
    viewLabels.set(taskId, labels);
    if (results.length) renderResults();
  }
  let pins = [], contextAbort;
  const expanded = new Set();
  function renderResults() {
    const catalog = resultCatalog(results, state.turns, viewLabels, viewFields);
    names = catalog.names;
    const { final, intermediate, uploads, mentions, ranked, pinned } = organizeResults(results, state.turns, pins, viewLabels);
    for (const [id, aliases] of pinned) {
      const entry = names.get(id);
      if (entry) entry.name = aliases[0];
    }
    const messages = document.querySelector("#messages");
    labelEvidence(messages, names);
    // Turn exact IDs in the answer into links only when the current session owns the result.
    for (const node of messages.querySelectorAll(".answer-prose code")) {
      const id = node.textContent.trim();
      if (!names.has(id) || node.closest("pre")) continue;
      const link = el("button", "evidence-action result-link", id);
      link.type = "button";
      link.title = "打开结果 · " + names.get(id).name;
      link.onclick = () => openResult(id);
      node.replaceWith(link);
    }
    function row(m, featured) {
      const entry = names.get(m.id);
      const item = el("div", "result-row");
      const button = el("button", "result-item");
      button.title = [entry.group, entry.name, m.id, m.label].filter(Boolean).join("\n");
      const incomplete = m.truncated && m.truncated !== "none";
      const lines = [m.rowCount.toLocaleString() + " 行", m.columns.length + " 列"];
      if (featured) {
        const turn = ranked.get(m.id);
        const reason = pinned.has(m.id) ? "已固定" : mentions.get(m.id);
        lines.push(turn ? "第 " + turn + " 问" : "", reason);
      } else lines.push(m.upload ? "上传表格" : m.lineage || m.lineage_v2 ? "本地派生" : m.durationMs + " ms");
      if (incomplete) lines.push("不完整");
      if (m.synthetic) lines.push("含模拟数据");
      if (m.error) lines.push("失败");
      const name = featured ? entry.name.replace(/^\d+ · /, "") : entry.name;
      button.append(el("strong", "", name),
        el("small", incomplete || m.synthetic || m.error ? "warning-text" : "muted", lines.filter(Boolean).join(" · ")));
      if (featured) {
        const fields = m.columns.slice(0, 4).map(c => resultColumnLabel(c, entry.fields)).join("、");
        if (fields && fields !== name) button.append(el("small", "result-fields muted", fields));
      }
      button.onclick = () => m.business && renderBusinessReport ? showReport(m.id) : openResult(m.id);
      item.append(button);
      const actions = el("div", "result-actions");
      if (featured && !incomplete && !m.error) {
        const csv = el("button", "evidence-action", "导出 CSV");
        csv.title = "下载完整结果 · " + name;
        csv.setAttribute("aria-label", csv.title);
        csv.onclick = async () => {
          csv.disabled = true;
          try {
            await downloadFile("/v1/results/" + encodeURIComponent(m.id) + "/data.csv", m.id + ".csv");
            csv.textContent = "导出 CSV";
          } catch (error) {
            csv.textContent = "重试导出";
            csv.title = error.message;
          } finally { csv.disabled = false; }
        };
        actions.append(csv);
      }
      if (actions.childElementCount) item.append(actions);
      return item;
    }
    function draw() {
      const query = resultSearch.value.trim().toLowerCase();
      const matches = m => {
        if (!query) return true;
        const entry = names.get(m.id);
        return [entry.name, entry.group, m.id, m.label, m.rowCount, m.rowCount.toLocaleString(), m.upload?.filename,
          ...(pinned.get(m.id) ?? []), ...m.columns.flatMap(c => [c.name, resultColumnLabel(c, entry.fields)])].join(" ").toLowerCase().includes(query);
      };
      resultList.replaceChildren();
      function group(key, title, items, featured = false) {
        const found = items.filter(matches);
        if (!found.length) return;
        const section = el("details", "result-group");
        section.dataset.multiple = String(found.length > 1);
        section.open = featured || Boolean(query) || expanded.has(key);
        section.append(el("summary", "", title + " · " + found.length));
        const rows = el("div");
        const fill = () => {
          if (rows.childElementCount || !section.open) return;
          let question;
          for (const m of found) {
            const group = names.get(m.id).group;
            if (!featured && group !== question) {
              question = group;
              rows.append(el("h3", "", group));
            }
            rows.append(row(m, featured));
          }
        };
        section.append(rows);
        section.addEventListener("toggle", () => {
          if (!section.isConnected) return;
          if (!query) section.open ? expanded.add(key) : expanded.delete(key);
          fill();
        });
        fill();
        resultList.append(section);
      }
      group("final", "最终结果", final, true);
      group("process", "过程结果", intermediate.slice().reverse());
      group("uploads", "上传文件", uploads.slice().reverse());
      if (!resultList.childElementCount)
        resultList.append(el("p", "muted", results.length ? "没有匹配的结果" : "查询结果将在这里出现"));
    }
    resultSearch.oninput = draw;
    draw();
  }
  let datasetRequest;
  async function loadDatasets() {
    datasetRequest?.abort();
    const id = state.sessionId;
    if (!id || !state.sessionReady || !state.session?.capabilities?.workspaceName) {
      datasets.replaceChildren(el("p", "muted", state.sessionReady ? "未配置工作区" : "恢复连接后查看工作区"));
      return;
    }
    const controller = datasetRequest = new AbortController();
    datasets.replaceChildren(el("p", "muted", "读取工作区…"));
    try {
      const reply = await api("/v1/sessions/" + id + "/datasets", { signal: controller.signal });
      if (controller.signal.aborted || id !== state.sessionId) return;
      datasets.replaceChildren();
      for (const item of reply.datasets)
        datasets.append(el("p", "mono", item.name + " · " + item.kind + " · " + item.status + (item.exists ? "" : " · 不存在")));
      if (!reply.datasets.length) datasets.append(el("p", "muted", "无工作区数据集"));
    } catch (error) {
      if (!controller.signal.aborted && id === state.sessionId) datasets.textContent = error.message;
    }
  }

  async function refreshContext() {
    contextAbort?.abort();
    datasetRequest?.abort();
    const { signal } = contextAbort = new AbortController();
    if (activeTab === "evidence" && activeEvidence === "session") void loadDatasets();
    const request = ++contextRequest;
    const id = state.sessionId;
    if (!id) {
      results = [];
      resultList.replaceChildren(el("p", "muted", "建立会话或读取历史后查看结果"));
      return;
    }
    try {
      const [r, snapshotResponse] = await Promise.all([
        api(`/v1/sessions/${id}/results?summary=true`, { signal }),
        api(`/v1/sessions/${id}/snapshots`, { signal }).catch(error => ({ snapshots: [], error })),
      ]);
      if (state.sessionId !== id || request !== contextRequest) return;
      results = r.results;
      pins = snapshotResponse.snapshots;
      renderResults();
      snapshots.replaceChildren();
      for (const s of snapshotResponse.snapshots) {
        const line = el("div", "snapshot-item");
        const b = el("button", "result-item", s.name);
        b.title = s.created_at;
        b.onclick = () => openResult(s.result_id);
        const unpin = el("button", "ghost", "取消固定");
        unpin.onclick = async () => {
          try {
            await api(`/v1/sessions/${id}/snapshots/${s.id}`, {
              method: "DELETE",
            });
            void refreshContext();
          } catch (e) {
            unpin.textContent = e.message;
          }
        };
        line.append(b, unpin);
        snapshots.append(line);
      }
      if (!snapshotResponse.snapshots.length) snapshots.append(el("p", "muted", "结果工作台中可固定完整本地结果"));
      if (snapshotResponse.error) snapshots.textContent = snapshotResponse.error.message;
    } catch (e) {
      if (state.sessionId !== id || request !== contextRequest) return;
      resultSearch.oninput = null;
      resultList.textContent = e.message;
    }
  }
  function showReport(id) {
    const dialog = el("dialog", "dashboard-dialog");
    const head = el("header"); const close = el("button", "ghost", "关闭 Esc"); close.onclick = () => dialog.close();
    head.append(el("h2", "", "分析结果"), close);
    const body = el("div", "business-report-body"); dialog.append(head, body); document.body.append(dialog);
    dialog.addEventListener("close", () => dialog.remove(), { once: true }); dialog.showModal();
    void renderBusinessReport(body, id);
  }
  function updateUsage(value = {}) {
    const tokens = ["input", "output", "cacheRead", "cacheWrite"].reduce((n, key) => n + (Number(value[key]) || 0), 0);
    usageNote.textContent = `累计 Tokens ${tokens.toLocaleString()}${value.cost != null ? " · 成本 " + value.cost : ""} · 上下文 ${value.context_usage == null ? "暂不可用" : JSON.stringify(value.context_usage).slice(0, 500)}`;
  }
  let displayedSession = null;
  function sessionChanged() {
    void refreshDiagrams();
    businessContext.sessionChanged();
    glossary.sessionChanged();
    sqlLibrary.sessionChanged();
    catalog.sessionChanged();
    if (displayedSession !== state.sessionId) {
      timeline.replaceChildren();
      displayedSession = state.sessionId;
      results = []; names.clear(); viewLabels.clear(); viewFields.clear();
      pins = []; expanded.clear(); resultSearch.value = ""; resultSearch.oninput = null;
      snapshots.replaceChildren(); datasets.replaceChildren();
      resultList.replaceChildren(); diagramList.replaceChildren();
      usageNote.textContent = "Token / 上下文使用量将在模型响应后更新。";
    }
    const s = state.session,
      c = s?.capabilities ?? {};
    sessionDetails.replaceChildren();
    if (s) {
      for (const [key, value] of [
        ["连接", `${s.engine} / ${s.database}`],
        ["状态", s.status],
        ["源数据权限", `${c.sourceAccess ?? "只读"} · ${c.readOnlyProof ?? "未知"}`],
        ["时区", c.timezone ?? "未指定；请在 SQL 中明确转换"],
        ["工作区", c.workspaceName ?? "未配置"],
      ]) {
        const row = el("div", "context-kv");
        row.append(el("span", "muted", key), el("span", "", String(value)));
        sessionDetails.append(row);
      }
      const row = el("div", "context-kv");
      queryCount.textContent = String(s.queries?.used ?? "—");
      row.append(el("span", "muted", "查询次数"), queryCount);
      sessionDetails.append(row);
      for (const note of [...(c.notes ?? []), ...(c.workspaceNote ? [c.workspaceNote] : [])])
        sessionDetails.append(el("p", "muted", note));
    }
    void refreshContext();
  }
  function toolEvent(type, data, taskId) {
    if (type === "task_finished") {
      for (const row of timeline.children) {
        if (row.dataset.taskId !== taskId || row.dataset.phase !== "running") continue;
        row.dataset.phase = "unknown";
        row.textContent = (row.dataset.name || "工具") + " · 未收到结果";
      }
      return;
    }
    if (!data.call_id || (type !== "tool_started" && type !== "tool_finished")) return;
    let row = [...timeline.children].find(n => n.dataset.taskId === taskId && n.dataset.call === data.call_id);
    if (row && (type === "tool_started" || row.dataset.phase !== "running")) return;
    if (!row) {
      row = el("button", "timeline-item");
      row.dataset.taskId = taskId;
      row.dataset.call = data.call_id;
      row.onclick = () => {
        const process = [...document.querySelectorAll(".task-process")].find(n => n.dataset.taskId === taskId);
        const card = [...(process?.querySelectorAll(".tool[data-call]") ?? [])].find(n => n.dataset.call === row.dataset.call);
        if (!card) return;
        const fold = card.closest(".task-process");
        if (fold) fold.open = true;
        const trigger = card.querySelector(".tool-head");
        if (trigger?.getAttribute("aria-expanded") === "false") trigger.click();
        trigger?.focus({ preventScroll: true });
        card.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "center" });
      };
      timeline.prepend(row);
    }
    row.dataset.phase = type === "tool_started" ? "running" : data.is_error ? "error" : "ok";
    row.textContent =
      (data.tool ?? row.dataset.name ?? "工具") +
      (type === "tool_started" ? " · 执行中" : ` · ${data.is_error ? "失败" : "完成"} · ${data.duration_ms ?? "—"} ms`);
    if (data.tool) row.dataset.name = data.tool;
    while (timeline.children.length > 60) timeline.lastChild.remove();
  }
  const command = el("dialog", "command-dialog");
  command.setAttribute("aria-label", "命令面板");
  const header = el("header");
  const title = el("h2", "", "命令面板");
  const closeBtn = el("button", "ghost", "关闭");
  closeBtn.type = "button";
  closeBtn.onclick = () => command.close();
  header.append(title, closeBtn);
  const input = el("input");
  input.placeholder = "搜索会话、结果，或输入命令 (ESC 关闭)";
  input.setAttribute("aria-label", "搜索命令");
  const choices = el("div", "command-list");
  command.append(header, input, choices);
  document.body.append(command);
  let commands = [];
  function showChoices() {
    choices.replaceChildren();
    for (const c of commands.filter(c => [c.name, c.search].some(s => s?.toLowerCase().includes(input.value.toLowerCase()))).slice(0, 20)) {
      const b = el("button", "command-item", c.name);
      if (c.needsSession && !state.sessionReady) {
        b.disabled = true;
        b.title = "请先连接数据库";
      }
      b.onclick = () => {
        command.close();
        c.run();
      };
      choices.append(b);
    }
    if (!choices.children.length) {
      const clear = el("button", "command-item", "没有匹配的命令、会话或结果，清除搜索");
      clear.onclick = () => { input.value = ""; showChoices(); input.focus(); };
      choices.append(clear);
    } else if (!state.sessionReady && choices.querySelector?.("button:disabled")) {
      choices.append(el("p", "muted", "连接数据库后可刷新数据目录。"));
    }
  }
  function openCommands() {
    commands = [
      { name: "聚焦提问", run: () => { onCompose?.(); document.querySelector("#goal").focus(); } },
      { name: "刷新数据目录", needsSession: true, run: () => { revealCatalog(); catalog.refresh(); } },
      ...(!state.account || state.account.role === "admin" ? [{
        name: "模型配置",
        run: () => document.querySelector("#tabModel").click(),
      }] : []),
      ...state.sessions.map((s) => ({
        name: "会话 · " + sessionTitle(s),
        search: [s.database, s.tasks?.[0]?.goal].filter(Boolean).join(" "),
        run: () => void openSession(s.session_id),
      })),
      ...results.map((r) => ({
        name: "结果 · " + names.get(r.id).group + " · " + names.get(r.id).name,
        search: [r.id, r.label, ...r.columns.flatMap(c => [c.name, resultColumnLabel(c, names.get(r.id)?.fields)])].join(" "),
        run: () => openResult(r.id),
      })),
    ];
    input.value = "";
    showChoices();
    command.showModal();
    input.focus();
  }
  input.oninput = showChoices;
  input.onkeydown = (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      choices.querySelector("button:not(:disabled)")?.focus();
    }
    if (e.key === "Enter") {
      e.preventDefault();
      choices.querySelector("button:not(:disabled)")?.click();
    }
  };
  choices.onkeydown = (e) => {
    const items = [...choices.querySelectorAll("button:not(:disabled)")],
      i = items.indexOf(document.activeElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
    }
  };
  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k" && !document.querySelector("dialog:modal")) {
      e.preventDefault();
      if (!command.open) openCommands();
    }
  });
  document.querySelector("#btnCommands")?.addEventListener("click", openCommands);
  document.querySelector("#btnTheme")?.addEventListener("click", () => {
    document.documentElement.classList.toggle("dark");
    localStorage.setItem("data-agent-theme", document.documentElement.classList.contains("dark") ? "dark" : "light");
  });
  if (localStorage.getItem("data-agent-theme") === "dark") document.documentElement.classList.add("dark");
  return {
    sessionChanged,
    setViewLabels,
    resultInfo: id => names.get(id),
    refreshContext,
    refreshDiagrams,
    selectEvidence: () => activateTab("evidence"),
    restoreCollapsedContext: () => setContextCollapsed(true),
    revealEvidence,
    updateUsage,
    toolEvent,
    saveSqlEvidence: sqlLibrary.saveEvidence,
  };
}
