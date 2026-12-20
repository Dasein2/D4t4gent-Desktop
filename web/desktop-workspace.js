import { el, box, btn, menu, closePopup, copy, popup, drag, clamp, shortcut } from "./desktop-controls.js";
import { createNavigator, queryFor, qualified } from "./desktop-browser.js";
import { mountDocument } from "./desktop-document.js";

const sessionId = (tab) => tab?.session?.session_id;
const isAnalysis = (tab) => tab?.kind === "analysis";
const tableKey = (obj) => JSON.stringify([obj.schema, obj.name]);
const titleOf = (tab) => (isAnalysis(tab) ? tab.session?.title || "分析" : tab.title);
const bytesOf = (data) => (data ? data.bytes + data.rows.length * (64 + data.columns.length * 12) : 0);
const maxCache = 24 * 1024 * 1024;

export function createWorkspace(ctx, shell) {
  const { state, api } = ctx;
  const profileOf = (s) =>
    s && state.profiles?.find((p) => (p.ref && p.ref === s.assetRef) || (p.id && p.id === s.connection_profile_id));
  function sessionName(session) {
    const profile = profileOf(session);
    return profile?.name || session?.label || session?.database || "数据库";
  }
  const { toast, confirm } = shell;
  const memories = new Map(),
    tabs = [{ kind: "analysis" }];
  const dirty = () => tabs.some((tab) => tab.dirty);
  let reported = false,
    reporting = Promise.resolve();
  function reportDraftState() {
    const changed = dirty();
    if (reported === changed) return;
    reported = changed;
    // Only a boolean notification crosses the bridge. Never persist editor contents.
    const url = "/desktop/windows/" + (shell.child || "main") + "/" + (changed ? "dirty" : "clean");
    reporting = reporting
      .then(() => api(url, { method: "POST" }))
      .catch(() => {
        reported = null;
        toast("无法同步草稿状态，退出前请先保存 SQL。");
      });
  }
  const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel("d4-desktop-workspaces") : null;
  if (channel)
    channel.onmessage = ({ data }) => {
      if (!data?.id) return;
      if (data.kind === "removed") {
        ctx.forgetSession(data.id);
        removeSession(data.id, false);
        void ctx.loadHistory();
        return;
      }
      if (!tabs.some((t) => sessionId(t) === data.id)) return;
      if (data.kind === "disconnected") {
        disconnect(data.id, false);
        if (isAnalysis(active) && state.sessionId === data.id) void ctx.openSession(data.id);
      }
    };
  let active = tabs[0],
    mounted,
    tree,
    treeSession,
    queryCount = 0,
    navHidden = false;
  const list = box("db-tabs");
  list.setAttribute("role", "tablist");
  list.setAttribute("aria-label", "工作区标签");
  const main = document.querySelector("body > main");
  const open = btn("table", "打开表", (e) => withConnection(e.currentTarget, pickTable), "打开表  Ctrl+O");
  const sql = btn(
    "add",
    "SQL",
    (e) => withConnection(e.currentTarget, (session) => openQuery(session)),
    "新建 SQL 查询  Ctrl+N",
  );
  const pop = btn("window", "独立窗口", () => newWindow(active), "在独立窗口打开当前标签", "db-pop-window");
  const overview = btn("down", "", (e) => tabMenu(e.currentTarget), "所有标签和窗口");
  const bar = box("db-bar", list, box("db-tab-tools", open, sql, pop, overview));
  const sidebar = box("db-sidebar"),
    pane = box("db-page"),
    split = box("db-split");
  const host = box("db-work", sidebar, split, pane);
  const badge = btn(
    "database",
    "",
    (e) => connectionMenu(e.currentTarget, (session) => openQuery(session)),
    "选择连接并新建查询",
    "db-badge",
  );
  const badgeText = el("span", "db-ellipsis");
  badge.append(badgeText);
  document.getElementById("connBadge").after(badge);
  main.before(bar, host);
  drag(split, true, () => {
    const w = sidebar.offsetWidth;
    return (dx) => host.style.setProperty("--db-sidebar", clamp(w + dx, 180, Math.min(460, innerWidth * 0.43)) + "px");
  });
  split.ondblclick = () => host.style.removeProperty("--db-sidebar");
  list.onwheel = (e) => {
    if (e.deltaY && list.scrollWidth > list.clientWidth) {
      e.preventDefault();
      list.scrollLeft += e.deltaY;
    }
  };
  function memory(session) {
    const id = session.session_id;
    if (!memories.has(id)) memories.set(id, { info: new Map(), history: [], scope: session.default_scope });
    return memories.get(id);
  }
  function remember(session, obj, data) {
    const cache = memory(session).info;
    cache.set(tableKey(obj), data);
    if (cache.size > 24) cache.delete(cache.keys().next().value);
    if (sessionId(active) === session.session_id) mounted?.schema?.();
  }
  function completeSchema(tab) {
    if (tab.session.status !== "ready") return Object.create(null);
    const mem = memory(tab.session),
      result = Object.create(null);
    const add = (obj, columns) => {
      const scope = (result[obj.schema] ??= Object.create(null));
      scope[obj.name] = columns;
    };
    for (const obj of mem.objects || []) add(obj, []);
    for (const info of mem.info.values())
      add(
        info.object,
        info.columns.map((c) => c.name),
      );
    return result;
  }
  function navigatorFor(session, transient = false) {
    const mem = memory(session);
    return createNavigator({ ...session, label: sessionName(session) }, mem, {
      api,
      current: () => active,
      open: (obj, external, mode) => {
        if (transient) closePopup();
        openTable(session, obj, external, mode);
      },
      sql: (text) => {
        closePopup();
        openQuery(session, text);
      },
      insert: (value) => {
        closePopup();
        if (mounted?.insert && sessionId(active) === session.session_id) mounted.insert(value);
        else void copy(value);
      },
      complete: () => {
        if (sessionId(active) === session.session_id) mounted?.schema?.();
      },
      remember: (obj, info) => remember(session, obj, info),
    });
  }
  function pickTable(session) {
    if (!isAnalysis(active) && sessionId(active) === session.session_id) {
      navHidden = false;
      showTree();
      tree.focus();
      return;
    }
    const nav = navigatorFor(session, true);
    nav.host.classList.add("db-picker");
    popup(open, nav.host);
    nav.focus();
  }
  function showTree() {
    host.classList.toggle("db-no-tree", navHidden);
    if (treeSession !== sessionId(active)) {
      tree?.destroy();
      tree = null;
      treeSession = sessionId(active);
      sidebar.replaceChildren();
    }
    if (active.session?.status !== "ready") {
      tree?.destroy();
      tree = null;
      host.classList.add("db-no-tree");
      return;
    }
    if (navHidden) return;
    if (!tree) {
      tree = navigatorFor(active.session);
      sidebar.replaceChildren(tree.host);
    }
    tree.highlight();
  }
  function connectionMenu(anchor, fn) {
    const entries = [];
    const ids = new Set();
    for (const s of [...tabs.map((t) => t.session), ...state.sessions]) {
      if (!s || s.status !== "ready" || ids.has(s.session_id)) continue;
      ids.add(s.session_id);
      entries.push(["database", sessionName(s), () => fn(s), s.title || s.engine]);
    }
    for (const p of state.profiles || []) {
      entries.push([
        "add",
        p.name,
        async () => {
          if (!isAnalysis(active)) await activate(analysisTab());
          const created = await ctx.createSessionFromProfile(p);
          if (created && created.session_id === state.sessionId && state.sessionReady) fn(created);
        },
        "新建会话",
      ]);
    }
    entries.push([
      "add",
      "添加数据库连接",
      async () => {
        if (!isAnalysis(active)) await activate(analysisTab());
        ctx.openConnectionEditor();
      },
    ]);
    menu(anchor, entries);
  }
  function withConnection(anchor, fn) {
    if (active.session?.status === "ready") fn(active.session);
    else connectionMenu(anchor, fn);
  }
  function descriptor(tab) {
    const spec = { kind: tab.kind, sessionId: sessionId(tab) };
    if (tab.kind === "table")
      Object.assign(spec, {
        schema: tab.schema,
        name: tab.name,
        limit: tab.limit,
        offset: tab.offset,
        previousOffsets: tab.previousOffsets,
        sort: tab.sort,
        filters: tab.filters,
      });
    if (tab.kind === "query") Object.assign(spec, { sql: tab.sql, limit: tab.limit });
    return spec;
  }
  async function newWindow(tab) {
    if (tab.detached) return toast("原会话已删除，请先保存这份 SQL 草稿。");
    if (tab.kind === "query" && tab.sql.length > 100000) {
      toast("SQL 超过 10 万字符，请先保存到文件。");
      return;
    }
    pop.disabled = true;
    try {
      await api("/desktop/windows", { method: "POST", body: descriptor(tab) });
    } catch {
      toast("未能创建窗口。最多同时打开 8 个独立窗口，请关闭空闲窗口后重试。");
    } finally {
      pop.disabled = false;
    }
  }
  async function restore(id) {
    try {
      const spec = await api("/desktop/windows/" + id);
      if (spec.sessionId) {
        await ctx.openSession(spec.sessionId);
        if (state.sessionId !== spec.sessionId) throw new Error("原会话不可用，请重新打开连接。");
        if (spec.kind === "table") openTable(state.session, spec, false, "data", spec);
        if (spec.kind === "query") openQuery(state.session, spec.sql, spec.limit);
      }
    } catch (error) {
      toast("无法还原标签，请重新打开连接。");
    }
  }

  function analysisTab(id = state.sessionId) {
    return tabs.find((t) => isAnalysis(t) && sessionId(t) === id) || tabs.find(isAnalysis);
  }
  function update(session) {
    for (const tab of tabs) {
      if (sessionId(tab) !== session.session_id || tab.detached) continue;
      tab.session = session;
      if (tab.kind === "query" && session.status === "ready") tab.history = memory(session).history;
    }
    renderTabs();
  }
  function analysis(session) {
    let tab = tabs.find((t) => isAnalysis(t) && sessionId(t) === session.session_id);
    if (!tab) {
      tab = tabs.find((t) => isAnalysis(t) && !t.session) || { kind: "analysis" };
      if (!tabs.includes(tab)) tabs.push(tab);
    }
    tab.session = session;
    display(tab);
  }
  function disconnect(id, broadcast = true) {
    if (broadcast) channel?.postMessage({ kind: "disconnected", id });
    for (const tab of tabs)
      if (sessionId(tab) === id) {
        tab.controller?.abort();
        tab.session = { ...tab.session, status: "closed" };
        tab.data = null;
        tab.sorted = null;
        tab.error = "该连接已断开。请切回分析标签恢复连接，再重新加载。";
      }
    const mem = memories.get(id);
    if (mem) {
      mem.history.length = 0;
      mem.info.clear();
    }
    memories.delete(id);
    if (treeSession === id) {
      tree?.destroy();
      tree = null;
      treeSession = null;
      sidebar.replaceChildren();
    }
    if (sessionId(active) === id && !isAnalysis(active)) {
      closePopup();
      for (const dialog of document.querySelectorAll("dialog.db-dialog[open]")) dialog.close();
      showTree();
      mounted?.schema?.();
      mounted?.render();
    }
    renderTabs();
  }
  function removeSession(id, broadcast = true) {
    if (broadcast) channel?.postMessage({ kind: "removed", id });
    disconnect(id, false);
    for (const tab of [...tabs]) {
      if (sessionId(tab) !== id) continue;
      // A purge in another window must never silently discard local edits.
      if (tab.kind === "query" && tab.dirty) {
        tab.detached = true;
        tab.exhausted = false;
        tab.lastRequest = null;
        tab.error = shortcut("原会话已删除。草稿仅保留在此窗口，请按 Ctrl+S 保存或复制到新查询。");
        continue;
      }
      tabs.splice(tabs.indexOf(tab), 1);
    }
    if (!tabs.some(isAnalysis)) tabs.unshift({ kind: "analysis" });
    if (active.detached && sessionId(active) === id) display(active);
    if (!tabs.includes(active)) {
      const next = analysisTab();
      if (next.session) void activate(next);
      else display(next);
    }
    renderTabs();
  }
  const append = (tab) => {
    if (tabs.filter((t) => !isAnalysis(t)).length >= 32) {
      toast("已打开 32 个数据标签。请关闭一些标签，或新开窗口。");
      return false;
    }
    tabs.push(tab);
    display(tab);
    return true;
  };
  function openQuery(session, text = "", limit = 500) {
    const title = "查询 " + ++queryCount;
    append({
      kind: "query",
      session,
      title,
      sql: text,
      original: text,
      limit,
      grid: {},
      offset: 0,
      sort: [],
      filters: [],
      history: memory(session).history,
    });
  }
  function openTable(session, obj, external = false, mode = "data", spec = {}, duplicate = false) {
    const { schema, name } = obj;
    const tab = {
      kind: "table",
      session,
      title: name,
      schema,
      name,
      filters: spec.filters || [],
      sort: spec.sort || [],
      offset: spec.offset || 0,
      previousOffsets: spec.previousOffsets || [],
      limit: spec.limit || 100,
      grid: {},
      mode,
    };
    if (external) return void newWindow(tab);
    const existing = tabs.find(
      (t) => t.kind === "table" && sessionId(t) === session.session_id && t.name === name && t.schema === schema,
    );
    if (existing && !duplicate) {
      existing.mode = mode;
      if (active === existing) mounted?.render();
      else display(existing);
      return;
    }
    if (existing) {
      const used = new Set(tabs.filter((t) => t.kind === "table").map((t) => t.title));
      let n = 2;
      while (used.has(name + " (" + n + ")")) n++;
      tab.title = name + " (" + n + ")";
    }
    if (append(tab)) void execute(tab);
  }
  async function continueInNewSession(tab) {
    const profile = profileOf(tab.session);
    if (!profile) {
      await activate(analysisTab(sessionId(tab)));
      ctx.openConnectionEditor();
      return;
    }
    const created = await ctx.createSessionFromProfile(profile);
    if (!created || created.session_id !== state.sessionId || !state.sessionReady) {
      if (active === tab) await activate(analysisTab());
      return;
    }
    if (tab.kind === "table") openTable(state.session, tab, false, "data", descriptor(tab));
    else openQuery(state.session, tab.sql, tab.limit);
  }
  async function askTable(tab) {
    if (state.sessionId !== sessionId(tab)) await ctx.openSession(sessionId(tab));
    else analysis(state.session);
    if (state.sessionId !== sessionId(tab)) return;
    const goal = document.getElementById("goal");
    const prefix = "请分析 " + qualified(tab.session, tab) + "：";
    if (!goal.value.startsWith(prefix)) goal.value = prefix + (goal.value ? "\n" + goal.value : "");
    goal.dispatchEvent(new Event("input", { bubbles: true }));
    goal.focus();
  }
  function trimCache() {
    let bytes = 0;
    for (const tab of [active, ...tabs.filter((t) => t !== active).sort((a, b) => b.used - a.used)]) {
      if (!tab.data) continue;
      bytes += bytesOf(tab.data);
      if (bytes > maxCache && tab !== active) {
        tab.data = null;
        tab.sorted = null;
        tab.evicted = true;
      }
    }
  }
  async function execute(tab, { sql, offset, after, previousOffsets, refresh = false, reset = false } = {}) {
    if (tab.controller || !tabs.includes(tab)) return;
    if (tab.detached) return toast("原会话已删除，请将草稿复制到新查询。");
    const table = tab.kind === "table";
    if (tab.session.status !== "ready") {
      toast("请先在分析标签中恢复数据库连接。");
      return;
    }
    if (!table && !sql?.trim()) {
      toast("请先输入 SQL，或选中一条语句。");
      return;
    }
    if (sql?.length > 100000) {
      toast("单条查询最多 10 万字符，请选中要执行的语句。");
      return;
    }
    const controller = (tab.controller = new AbortController());
    tab.started = performance.now();
    tab.error = null;
    tab.evicted = false;
    tab.exhausted = false;
    const start = offset ?? tab.offset;
    const request = table
      ? {
          kind: "table",
          schema: tab.schema,
          name: tab.name,
          limit: tab.limit,
          offset: start,
          after,
          filters: tab.filters,
          sort: tab.sort,
          refresh,
        }
      : { kind: "query", sql, limit: tab.limit };
    const trail = previousOffsets ?? (offset === undefined ? tab.previousOffsets : []);
    tab.lastRequest = { sql, offset: start, after, previousOffsets: trail, refresh, reset };
    tab.lastSource = table ? { filters: tab.filters, sort: tab.sort, limit: tab.limit } : null;
    if (active === tab) mounted?.busy();
    renderTabs();
    try {
      const data = await api("/v1/sessions/" + encodeURIComponent(sessionId(tab)) + "/desktop/read", {
        method: "POST",
        body: request,
        signal: controller.signal,
      });
      if (!tabs.includes(tab)) return;
      controller.signal.throwIfAborted();
      if (table) {
        const defs = new Map(data.info.columns.map((c) => [c.name, c]));
        if (!data.columns.length) data.columns = data.info.columns;
        data.columns = data.columns.map((c) => ({ ...defs.get(c.name), ...c }));
        remember(tab.session, tab, data.info);
        tab.previousOffsets = trail;
      } else {
        const history = memory(tab.session).history;
        const i = history.findIndex((item) => item.sql === sql);
        if (i >= 0) history.splice(i, 1);
        history.unshift({ sql, time: new Date(), count: data.rows.length, duration: data.durationMs });
        history.splice(40);
        tab.sort = [];
        tab.resultPage = 0;
        tab.sorted = null;
      }
      tab.offset = start;
      tab.data = data;
      tab.used = Date.now();
      tab.grid = { widths: table ? tab.grid.widths : undefined, left: table && !reset ? tab.grid.left : 0 };
      tab.applied = { sort: tab.sort, filters: tab.filters, limit: tab.limit };
      trimCache();
    } catch (error) {
      if (!tabs.includes(tab) || tab.detached) return;
      if (controller.signal.aborted) {
        if (tab.session.status === "ready") tab.error = "已停止查询。";
      } else if (["SESSION_CLOSED", "NOT_FOUND", "SESSION_UNAVAILABLE"].includes(error.code)) {
        tab.error = "此连接不可用。请在分析页恢复连接，或新建会话继续。";
        tab.exhausted = true;
        tab.data = null;
        tab.sorted = null;
      } else if (error.code === "QUERY_BUDGET_EXCEEDED") {
        tab.exhausted = true;
        tab.error = "本会话的手动查询额度已用完。新建会话可继续查表，原标签仍会保留。";
      } else if (error.code === "QUERY_TIMEOUT") tab.error = "查询超时。请缩小查询范围，或在连接设置中检查超时限制。";
      else if (error.code === "SQL_FIELD_ERROR") tab.error = "请核对表名和字段名。\n" + error.message;
      else if (error.code === "INVALID_INPUT" && error.details?.code?.startsWith("SQL_")) {
        const messages = {
          SQL_FORBIDDEN_STATEMENT: "仅支持只读查询，请移除写入或管理语句。",
          SQL_FORBIDDEN_KEYWORD: "该语句包含只读连接不允许的关键字。",
          SQL_MULTIPLE_STATEMENTS: shortcut("请选中一条 SQL，或将光标移到要执行的语句后按 Ctrl + Enter。"),
          SQL_FORBIDDEN_FUNCTION: "该函数不允许在只读查询中调用。",
          SQL_SCOPE_VIOLATION: "该表不在当前连接允许的查询范围内。",
        };
        tab.error = messages[error.details.code] || error.message;
      } else tab.error = error.message;
      if (table && tab.applied) Object.assign(tab, tab.applied);
    } finally {
      tab.controller = null;
      if (active === tab) mounted?.render();
      renderTabs();
    }
  }
  function display(tab) {
    closePopup();
    mounted?.destroy();
    mounted = null;
    active = tab;
    tab.used = Date.now();
    const data = !isAnalysis(tab);
    document.body.classList.toggle("db-mode", data);
    pane.replaceChildren();
    if (data) {
      const engine = tab.session.capabilities?.engineLabel || tab.session.engine;
      badgeText.textContent = sessionName(tab.session) + " · " + (tab.detached ? "已删除" : engine);
      badge.title = [sessionName(tab.session), tab.session.database, engine, tab.session.environment, "选择连接并新建查询"]
        .filter(Boolean)
        .join(" / ");
      showTree();
      mounted = mountDocument(pane, tab, {
        toast,
        confirm,
        run: (args) => execute(tab, args),
        retry: () => {
          if (tab.lastSource) Object.assign(tab, tab.lastSource);
          return execute(tab, tab.lastRequest);
        },
        stop: () => tab.controller?.abort(),
        sql: (text, limit) => openQuery(tab.session, text, limit),
        analysis: () => askTable(tab),
        renew: () => continueInNewSession(tab),
        dirty: () => renderTabs(),
        schema: () => completeSchema(tab),
        tree: () => {
          navHidden = !navHidden;
          showTree();
        },
        current: () => active === tab,
        newWindow: () => newWindow(tab),
      });
      if (tab.kind === "table" && tab.evicted) void execute(tab);
    } else {
      tree?.destroy();
      tree = null;
      treeSession = null;
      sidebar.replaceChildren();
      ctx.setMobilePanel?.();
    }
    renderTabs(true);
  }
  async function activate(tab) {
    if (!tab) return;
    if (isAnalysis(tab) && sessionId(tab) && sessionId(tab) !== state.sessionId) {
      if (!isAnalysis(active)) display(analysisTab());
      await ctx.openSession(sessionId(tab));
      return;
    }
    display(tab);
  }
  function closeActive() {
    if (tabs.length === 1 && (shell.child || shell.mac)) return void shell.requestClose();
    void close(active);
  }
  async function close(tab) {
    if (isAnalysis(tab) && tabs.filter(isAnalysis).length === 1) return;
    if (tab.dirty && !(await confirm("放弃「" + tab.title + "」尚未保存的 SQL 草稿？"))) return;
    if (!tabs.includes(tab)) return;
    const i = tabs.indexOf(tab);
    tab.controller?.abort();
    tabs.splice(i, 1);
    if (tab === active) await activate(tabs[Math.max(0, i - 1)]);
    if (!tabs.some((t) => sessionId(t) === sessionId(tab))) memories.delete(sessionId(tab));
    renderTabs();
  }
  function tabMenu(anchor) {
    menu(anchor, [
      ["window", "新建分析窗口", () => newWindow({ kind: "analysis" }), "Ctrl Shift N"],
      ["analysis", "打开分析会话", () => connectionMenu(overview, (s) => ctx.openSession(s.session_id))],
      ...tabs.map((t) => [t.kind, titleOf(t), () => activate(t), sessionName(t.session)]),
    ]);
  }
  function revealActive() {
    const item = list.querySelector(".db-active");
    if (!item) return;
    const bounds = list.getBoundingClientRect(),
      rect = item.getBoundingClientRect();
    if (rect.right > bounds.right) list.scrollLeft += Math.ceil(rect.right - bounds.right);
    else if (rect.left < bounds.left) list.scrollLeft -= Math.ceil(bounds.left - rect.left);
  }
  new ResizeObserver(revealActive).observe(list);
  function renderTabs(reveal = false) {
    reportDraftState();
    const left = list.scrollLeft;
    const hadFocus = list.contains(document.activeElement);
    const many = tabs.filter(isAnalysis).length > 1;
    const fragment = document.createDocumentFragment();
    for (const tab of tabs) {
      let label = titleOf(tab);
      if (isAnalysis(tab) && many && !tab.session?.title) label = "分析 · " + sessionName(tab.session);
      if (tab.dirty) label += " *";
      const full = [tab.session && sessionName(tab.session), tab.schema, label].filter(Boolean).join(" / ");
      const b = btn(tab.kind, label, () => activate(tab), full, "db-tab-name");
      b.setAttribute("role", "tab");
      b.setAttribute("aria-selected", String(tab === active));
      b.tabIndex = tab === active ? 0 : -1;
      const item = box("db-tab", b);
      if (tab === active) item.classList.add("db-active");
      if (tab.controller) item.classList.add("db-running");
      if (tab.error) item.classList.add("db-failed");
      if (many || !isAnalysis(tab)) item.append(btn("close", "", () => close(tab), "关闭 " + label, "db-close"));
      item.onauxclick = (e) => {
        if (e.button === 1) void close(tab);
      };
      item.oncontextmenu = (e) => {
        e.preventDefault();
        menu(
          b,
          [
            !tab.detached && ["window", "在独立窗口打开", () => newWindow(tab)],
            tab.kind === "table" && [
              "query",
              "在 SQL 中打开",
              () => openQuery(tab.session, tab.data?.editorSql || queryFor(tab.session, tab)),
            ],
            tab.kind === "table" && [
              "copy",
              "复制表标签",
              () => openTable(tab.session, tab, false, "data", descriptor(tab), true),
            ],
            tab.kind === "query" && !tab.detached && ["copy", "复制查询标签", () => openQuery(tab.session, tab.sql, tab.limit)],
            (!isAnalysis(tab) || many) && ["close", "关闭标签", () => close(tab), "Ctrl W"],
            tabs.some((t) => !isAnalysis(t) && t !== tab) && [
              "close",
              "关闭其他数据标签",
              async () => {
                for (const other of [...tabs]) if (other !== tab && !isAnalysis(other)) await close(other);
              },
            ],
          ],
          e,
        );
      };
      fragment.append(item);
    }
    list.replaceChildren(fragment);
    list.scrollLeft = left;
    if (reveal || hadFocus) revealActive();
    if (hadFocus) list.querySelector('[aria-selected="true"]')?.focus({ preventScroll: true });
    document.title = active.session ? titleOf(active) + " · " + sessionName(active.session) + " — D4t4gent" : "D4t4gent";
  }
  list.onkeydown = (e) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const i =
      e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : tabs.indexOf(active) + (e.key === "ArrowLeft" ? -1 : 1);
    void activate(tabs[(i + tabs.length) % tabs.length]).then(() => list.querySelector('[aria-selected="true"]')?.focus());
  };
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.isComposing || e.defaultPrevented || document.querySelector("dialog[open]:modal,#dSetup,.db-popup")) return;
      const ctrl = e.ctrlKey || e.metaKey,
        key = e.key.toLowerCase();
      if (ctrl && key === "n" && e.shiftKey) void newWindow({ kind: "analysis" });
      else if (ctrl && key === "n") sql.click();
      else if (ctrl && key === "o" && !e.shiftKey) open.click();
      else if (ctrl && key === "f" && active.kind === "table" && active.mode === "data" && active.data) mounted?.find();
      else if (ctrl && key === "w") {
        if (shell.mac && e.shiftKey) void shell.requestClose();
        else closeActive();
      } else if ((e.ctrlKey && key === "tab") ||
        (shell.mac && e.metaKey && e.shiftKey && ["BracketLeft", "BracketRight"].includes(e.code))) {
        const back = key === "tab" ? e.shiftKey : e.code === "BracketLeft";
        const i = (tabs.indexOf(active) + (back ? -1 : 1) + tabs.length) % tabs.length;
        void activate(tabs[i]);
      } else if (ctrl && /^[1-9]$/.test(key) && tabs[Number(key) - 1]) void activate(tabs[Number(key) - 1]);
      else if ((e.key === "F5" || (shell.mac && e.metaKey && key === "r")) && mounted) mounted.refresh();
      else if (e.key === "Escape" && active.controller) active.controller.abort();
      else return;
      e.preventDefault();
      e.stopPropagation();
    },
    true,
  );
  renderTabs();
  return {
    analysis,
    update,
    removeSession,
    disconnect,
    restore,
    closeActive,
    dirty,
    flushDraftState: () => reporting,
    table: (object, external) => state.sessionReady && openTable(state.session, object, external),
    sql: (text) => state.sessionReady && openQuery(state.session, text),
  };
}
