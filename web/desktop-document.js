import { box, el, btn, menu, dialog, select, drag, clamp, field, copy, download, shortcut } from "./desktop-controls.js";
import { editFilters, showStructure, withoutFilter } from "./desktop-browser.js";
import { mountGrid, exportGrid } from "./desktop-grid.js";
import { compareCells } from "./result-order.js";

export function resultSort(rows, column, direction) {
  const sign = direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => sign * compareCells(a[column], b[column]));
}

// Database rules use real column names. SQL results may contain two identical aliases.
export function nextSort(tab, i, { multi, direction }) {
  const table = tab.kind === "table";
  const column = tab.data.columns[i].name;
  const previous = tab.sort.find((s) => (table ? s.column === column : s.index === i));
  const next = table && multi ? [...tab.sort] : [];
  const slot = next.indexOf(previous);
  if (slot >= 0) next.splice(slot, 1);
  const dir = direction ?? (!previous ? "asc" : previous.direction === "asc" ? "desc" : "clear");
  if (dir !== "clear") {
    const rule = { column, direction: dir };
    if (!table) rule.index = i;
    next.splice(slot < 0 ? next.length : slot, 0, rule);
  }
  return next;
}

// A page sort lives with the grid, never the query. Changing pages or successfully
// reloading the data replaces that grid state. A failed request keeps the old page intact.
export function sourceRows(tab, exporting = false) {
  const table = tab.kind === "table";
  const rows = tab.sorted || tab.data.rows;
  const size = tab.pageSize || 100;
  const start = table ? 0 : tab.resultPage * size;
  const local = tab.grid.pageSort;
  if (exporting && !local) return rows;
  const page = table ? rows : rows.slice(start, start + size);
  if (!local) return page;
  const sorted = resultSort(page, local.index, local.direction);
  if (table || !exporting) return sorted;
  return [...rows.slice(0, start), ...sorted, ...rows.slice(start + size)];
}

function mountSql(host, tab, actions) {
  let editor,
    disposed = false,
    worker,
    timeout;
  const run = () => {
    if (editor && !tab.controller) void actions.run({ sql: editor.read(true).text.trim() });
  };
  const save = () => {
    if (!tab.sql.trim()) {
      actions.toast("还没有可保存的 SQL。");
      return;
    }
    const value = tab.sql;
    const done = (event) => {
      if (event.detail !== id) return;
      tab.original = value;
      tab.dirty = tab.sql !== value;
      actions.dirty();
      cleanup();
    };
    const cleanup = () => {
      window.removeEventListener("d4-export-saved", done);
      window.removeEventListener("d4-export-failed", cleanup);
      clearTimeout(timer);
    };
    const timer = setTimeout(cleanup, 30000);
    window.addEventListener("d4-export-saved", done);
    window.addEventListener("d4-export-failed", cleanup);
    const id = download(tab.title + ".sql", value, "text/plain;charset=utf-8");
  };
  function format() {
    if (!editor || worker) return;
    const target = editor.read(),
      original = tab.sql;
    if (!target.text.trim()) return;
    if (target.text.length > 100000) return actions.toast("请选中 10 万字符以内的 SQL。");
    const finish = () => {
      clearTimeout(timeout);
      worker?.terminate();
      worker = null;
      formatBtn.disabled = false;
    };
    worker = new Worker("/presentation/desktop-format.js", { type: "module" });
    formatBtn.disabled = true;
    worker.onmessage = ({ data }) => {
      finish();
      if (data.error) actions.toast(data.error);
      else if (original === tab.sql && !disposed) editor.replace(target, data.text);
    };
    worker.onerror = () => {
      finish();
      actions.toast("格式化失败，已保留原文。");
    };
    timeout = setTimeout(() => {
      finish();
      actions.toast("格式化超时，已保留原文。");
    }, 5000);
    worker.postMessage({ sql: target.text, postgres: tab.session.engine === "postgres" });
  }
  function loadFile() {
    const file = el("input");
    file.type = "file";
    file.accept = ".sql,.txt";
    file.onchange = async () => {
      const source = file.files[0];
      if (!source) return;
      if (source.size > 1024 * 1024) return actions.toast("请选择小于 1 MB 的 SQL 文件。");
      try {
        const text = (await source.text()).replace(/^\uFEFF/, "");
        if (!disposed) actions.sql(text);
      } catch {
        actions.toast("读取失败，请选择 UTF-8 文本文件。");
      }
    };
    file.click();
  }
  function showHistory(anchor) {
    if (!tab.history.length) {
      actions.toast("当前连接暂无执行成功的 SQL。");
      return;
    }
    const search = field("搜索本次连接执行过的 SQL", "", "search"),
      list = box("db-history");
    const modal = dialog(
      "查询历史 · 当前连接",
      box(
        "db-history-body",
        search,
        list,
        el("small", "db-note", "仅在本次工作区保留最近 40 条。选择一条在新标签中打开。"),
      ),
    );
    const show = () => {
      list.replaceChildren();
      for (const item of tab.history.filter((h) => h.sql.toLowerCase().includes(search.value.toLowerCase()))) {
        const row = btn(
          "query",
          item.sql,
          () => {
            modal.close();
            actions.sql(item.sql);
          },
          "打开历史 SQL",
        );
        row.append(
          el("small", null, item.time.toLocaleTimeString() + " · " + item.count + " 行 · " + item.duration + " ms"),
        );
        list.append(row);
      }
      if (!list.children.length) list.append(el("span", "db-note", "没有匹配的语句"));
    };
    search.oninput = show;
    show();
    search.focus();
  }
  const runBtn = btn("run", "执行", run, "执行选中内容或光标所在语句  Ctrl+Enter", "db-primary");
  const stop = btn("stop", "停止", actions.stop, "停止查询  Esc", "db-stop");
  const formatBtn = btn("format", "格式化", format, "格式化 SQL  Alt+Shift+F", "db-compact");
  const history = btn("history", "历史", (e) => showHistory(e.currentTarget), "查询历史", "db-compact");
  const position = el("small", "db-position");
  const limit = select(
    [100, 500, 1000, 2000].map((n) => [n, "最多 " + n + " 行"]),
    tab.limit,
    "查询返回上限",
    (value) => {
      tab.limit = Number(value);
    },
  );
  const editorRoot = box("db-editor");
  const tools = box(
    "db-line db-tools",
    btn("tree", "", actions.tree, "显示或隐藏对象目录"),
    runBtn,
    stop,
    limit,
    el("i", "db-divider"),
    formatBtn,
    history,
    el("span", "db-grow"),
    position,
    btn("upload", "", loadFile, "打开 SQL 文件"),
    btn("download", "", save, "另存为 SQL 文件  Ctrl+S"),
  );
  const handle = box("db-row-split");
  host.append(tools, editorRoot, handle);
  if (tab.height) host.style.setProperty("--editor-height", tab.height + "px");
  const resize = (dy) => {
    const h = clamp(dy, 80, host.clientHeight - 180);
    tab.height = h;
    host.style.setProperty("--editor-height", h + "px");
  };
  drag(handle, false, () => {
    const h = editorRoot.offsetHeight;
    return (dy) => resize(h + dy);
  });
  handle.ondblclick = () => {
    tab.height = 0;
    host.style.removeProperty("--editor-height");
  };
  runBtn.disabled = true;
  void import("/presentation/desktop-editor.js")
    .then(({ mountEditor }) => {
      if (disposed) return;
      editor = mountEditor(editorRoot, tab, {
        run,
        save,
        format,
        schema: actions.schema,
        change: (value) => {
          const dirty = tab.dirty;
          tab.sql = value;
          tab.dirty = value !== tab.original;
          if (Boolean(dirty) !== tab.dirty) actions.dirty();
        },
        position: (state) => {
          const { head } = state.selection.main,
            line = state.doc.lineAt(head);
          position.textContent = "行 " + line.number + "，列 " + (head - line.from + 1);
        },
      });
      runBtn.disabled = !!tab.detached;
      editor.focus();
    })
    .catch((error) => {
      if (!disposed) editorRoot.replaceChildren(el("div", "db-error", "SQL 编辑器加载失败。" + error.message));
    });
  return {
    run,
    schema: () => editor?.schema(),
    insert: (text) => editor?.insert(text),
    busy: () => {
      runBtn.disabled = !editor || !!tab.detached;
      runBtn.hidden = !!tab.controller;
      stop.hidden = !tab.controller;
      limit.disabled = !!tab.controller;
    },
    destroy() {
      disposed = true;
      clearTimeout(timeout);
      worker?.terminate();
      editor?.destroy();
    },
  };
}

export function mountDocument(host, tab, actions) {
  const table = tab.kind === "table";
  let editor, grid, interval, focusColumn;
  const top = box("db-table-tools"),
    out = box("db-output"),
    area = box("db-results"),
    footer = box("db-footer");
  const marker = el("small", "db-position");
  const findInput = field("在本页查找值", "", "search"),
    found = el("small", "db-note");
  let findTimer;
  function search(previous = false, repeat = false) {
    clearTimeout(findTimer);
    const text = findInput.value;
    const match = grid?.find(text, previous, repeat);
    found.textContent = text && !match ? "本页无匹配" : "";
  }
  const hideFind = () => {
    findbar.hidden = true;
    clearTimeout(findTimer);
    grid?.focus();
  };
  const findbar = box(
    "db-line db-findbar",
    findInput,
    found,
    btn("up", "", () => search(true, true), "上一个匹配"),
    btn("down", "", () => search(false, true), "下一个匹配"),
    btn("close", "", hideFind, "关闭查找"),
  );
  findbar.hidden = true;
  function showFind() {
    findbar.hidden = false;
    findInput.focus();
    findInput.select();
  }
  findInput.oninput = () => {
    clearTimeout(findTimer);
    findTimer = setTimeout(() => search(), 130);
  };
  findInput.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.key === "Escape") {
      hideFind();
      e.preventDefault();
      e.stopPropagation();
    }
    if (e.key === "Enter") {
      search(e.shiftKey, true);
      e.preventDefault();
    }
  };
  function gridTools() {
    const buttons = [
      btn("search", "", showFind, "在本页查找值  Ctrl+F"),
      btn("inspect", "行详情", () => grid?.inspectRecord(), "查看整行  Shift+Enter", "db-compact"),
      btn("copy", "复制", (e) => grid?.copy(e.currentTarget), "复制选中数据", "db-compact"),
    ];
    for (const button of buttons) button.disabled = !!tab.controller || !tab.data?.rows.length;
    return buttons;
  }
  host.classList.toggle("db-sql-page", !table);
  host.style.removeProperty("--editor-height");
  if (table) host.append(top);
  else editor = mountSql(host, tab, actions);
  host.append(out);
  out.append(findbar, area, footer);
  const refresh = () => (table ? actions.run({ refresh: true }) : editor.run());
  function filters(i, value) {
    if (tab.controller || !tab.data) return;
    const initial =
      i == null
        ? null
        : {
            column: tab.data.columns[i].name,
            op: value === null ? "null" : "=",
            value: value == null ? "" : String(value),
          };
    editFilters(tab, initial, (items) => {
      tab.filters = items;
      void actions.run({ offset: 0, reset: true });
    });
  }
  function order(i, options = {}) {
    if (tab.controller || !tab.data?.columns[i] || tab.data.columns[i].masked) return;
    const { pageOnly, direction, keyboard } = options;
    const next = pageOnly ? tab.sort : nextSort(tab, i, options);
    if (next.length > 6) return actions.toast("最多同时按 6 个字段排序。");
    focusColumn = keyboard ? i : undefined;
    if (!pageOnly) {
      tab.sort = next;
      if (table) return void actions.run({ offset: 0 });
      tab.sorted = next.length ? resultSort(tab.data.rows, i, next[0].direction) : null;
      tab.resultPage = 0;
    }
    grid?.destroy();
    grid = null;
    const { widths, left } = tab.grid;
    tab.grid = { widths, left };
    if (pageOnly && direction !== "clear") tab.grid.pageSort = { column: tab.data.columns[i].name, index: i, direction };
    render();
  }
  function sortChips() {
    const chips = [];
    const local = tab.grid.pageSort;
    const label = (s) => s.column + (s.direction === "asc" ? " ↑" : " ↓");
    if (local) {
      const b = btn(
        "close",
        "当前页 · " + label(local),
        () => order(local.index, { pageOnly: true, direction: "clear" }),
        "清除当前页排序",
        "db-condition",
      );
      b.disabled = !!tab.controller;
      chips.push(b);
    }
    if (tab.sort.length) {
      const scope = table ? "数据库" : "查询结果";
      const b = btn(
        "close",
        scope + " · " + tab.sort.map(label).join("，"),
        () => {
          if (table) {
            tab.sort = [];
            void actions.run({ offset: 0 });
          } else order(tab.sort[0].index, { direction: "clear" });
        },
        "清除" + scope + "排序",
        "db-condition",
      );
      b.disabled = !!tab.controller;
      chips.push(b);
    }
    return chips;
  }
  function exportMenu(anchor) {
    menu(
      anchor,
      ["csv", "tsv", "json"].map((type) => [
        "download",
        "导出" + (table ? "本页" : "查询结果") + "为 " + type.toUpperCase(),
        () => exportGrid(tab.title, { ...tab.data, rows: sourceRows(tab, true) }, type),
      ]),
    );
  }
  function toolbar() {
    if (!table) return;
    const busy = !!tab.controller,
      data = tab.data;
    const change = (mode) => {
      if (tab.mode !== mode && data && !busy) {
        tab.mode = mode;
        render();
      }
    };
    const switcher = box(
      "db-switch",
      ...["data", "structure"].map((mode, i) => {
        const b = btn(null, i ? "结构" : "数据", () => change(mode));
        b.setAttribute("aria-pressed", String(tab.mode === mode));
        b.disabled = busy || !data;
        return b;
      }),
    );
    const title = el("strong", "db-ellipsis", tab.schema + "." + tab.name);
    title.title = title.textContent;
    const reload = busy
      ? btn("stop", "停止", actions.stop, "停止查询  Esc", "db-stop")
      : btn("refresh", "", refresh, "刷新数据和表结构  F5");
    const first = box(
      "db-line db-tools",
      btn("tree", "", actions.tree, "显示或隐藏对象目录"),
      title,
      el("span", "db-readonly", "只读"),
      el("span", "db-grow"),
      btn("analysis", "分析此表", actions.analysis, "将表名带入分析输入框", "db-compact"),
      switcher,
      reload,
    );
    top.replaceChildren(first);
    if (!data || tab.mode === "structure") return;
    const filterBtn = btn(
      "filter",
      tab.filters.length ? "筛选 " + tab.filters.length : "筛选",
      () => filters(),
      "筛选数据",
    );
    filterBtn.disabled = busy || data.columns.every((c) => c.masked);
    const summary = box("db-conditions");
    for (const [i, f] of tab.filters.entries()) {
      if (i > 0) summary.append(el("small", null, f.join ?? "AND"));
      const op = { null: "为 NULL", notNull: "非 NULL", starts: "开头是", contains: "包含" }[f.op] || f.op;
      const text = [f.column, op, ["null", "notNull"].includes(f.op) ? "" : f.value].join(" ");
      const b = btn(
        "close",
        text,
        () => {
          tab.filters = withoutFilter(tab.filters, i);
          void actions.run({ offset: 0 });
        },
        "移除条件 " + text,
        "db-condition",
      );
      b.disabled = busy;
      summary.append(b);
    }
    summary.append(...sortChips());
    const toSql = btn("query", "SQL", () => actions.sql(data.editorSql + ";"), "在编辑器打开本页 SQL");
    toSql.disabled = busy || !!tab.error;
    const exp = btn("download", "导出", (e) => exportMenu(e.currentTarget), "导出本页", "db-compact");
    exp.disabled = busy || !!tab.error || !data.rows.length;
    top.append(box("db-line db-tools db-subtools", filterBtn, summary, ...gridTools(), toSql, exp));
  }
  function status(data, offset, count) {
    const total = data.rows.length,
      size = table ? tab.limit : tab.pageSize || 100;
    // The byte limit can cut a page short. Go back to a previously visited
    // boundary instead of losing or repeating rows by subtracting the limit.
    const trail = tab.previousOffsets || [];
    const variable = table && (data.truncated === "bytes" || offset % size !== 0);
    const jump = (start, move) => {
      if (table) {
        const previousOffsets = move === "next" ? [...trail, offset].slice(-256)
          : move === "prev" ? trail.slice(0, -1) : [];
        void actions.run({ offset: start, previousOffsets, after: move === "next" ? data.cursor : undefined });
      }
      else {
        tab.resultPage = Math.floor(start / size);
        tab.grid = { widths: tab.grid.widths };
        render();
      }
    };
    const first = btn("first", "", () => jump(0), "第一页");
    const prev = btn("prev", "", () => jump(trail.at(-1) ?? Math.max(0, offset - size), "prev"), "上一页");
    const next = btn("next", "", () => jump(offset + count, "next"), "下一页");
    first.disabled = prev.disabled = !offset;
    next.disabled = table ? !data.hasMore || !count : offset + count >= total;
    const range = count ? (offset + 1).toLocaleString() + " – " + (offset + count).toLocaleString() : "0";
    const page = btn(
      null,
      range + (table ? " 行" : " / " + total.toLocaleString() + " 行"),
      () => {
        const step = variable ? 1 : size;
        const f = field(variable ? "起始行号" : "页码", String(Math.floor(offset / step) + 1), "number");
        f.min = "1";
        f.step = "1";
        const max = table ? Math.floor(100000000 / step) + 1 : Math.max(1, Math.ceil(total / size));
        f.max = String(max);
        const go = btn(
          null,
          "跳转",
          () => {
            if (!f.value || !f.reportValidity()) return;
            modal.close();
            jump((f.valueAsNumber - 1) * step);
          },
          "跳转",
          "db-primary",
        );
        const modal = dialog(variable ? "跳转到指定行" : "跳转到指定页", box("db-line db-jump", f, go));
        f.onkeydown = (e) => {
          if (e.key === "Enter") go.click();
        };
        f.select();
      },
      variable ? "点击跳转到指定行" : "点击跳转到指定页",
      "db-range",
    );
    const sizes = select(
      [50, 100, 200, 500].map((n) => [n, n + " 行/页"]),
      size,
      "每页行数",
      (v) => {
        if (table) {
          tab.limit = Number(v);
          void actions.run({ offset: 0, reset: true });
        } else {
          tab.pageSize = Number(v);
          tab.resultPage = 0;
          tab.grid = { widths: tab.grid.widths };
          render();
        }
      },
    );
    const info = el("small", "db-time", data.durationMs + " ms");
    const notes = [...data.warnings];
    if (table && !data.stable) notes.push("该表没有可用主键，翻页时行序可能变化。");
    if (data.truncated === "bytes") notes.push("本次返回达到字节上限。");
    if (!table && data.hasMore) notes.push("只显示部分结果，调整返回上限或在 SQL 中分页。");
    notes.push("单元格最多保留 8,000 字符。");
    if (data.queries)
      notes.push("手动查询 " + data.queries.used + " 次，包含执行计划检查，独立于 AI 分析。");
    const detail = btn(
      "info",
      "",
      () => {
        const sql = el("pre", "db-query-text", data.sql);
        const details = box(
          "db-details",
          ...notes.map((s) => el("p", null, s)),
          el("strong", null, "实际执行的 SQL"),
          sql,
          btn("copy", "复制 SQL", () => copy(data.sql)),
        );
        dialog("查询详情 · " + data.durationMs + " ms", details);
      },
      "查看执行语句、耗时和限制",
    );
    const warning =
      !table && data.hasMore
        ? "结果已截断"
        : data.truncated === "bytes"
          ? "字节上限"
          : table && !data.stable
            ? "无主键"
            : "";
    if (warning) {
      detail.classList.add("db-warning");
      detail.append(el("span", null, warning));
    }
    info.title = "数据库执行时间 · " + (data.bytes / 1024).toFixed(1) + " KB · " + data.columns.length + " 个字段";
    footer.replaceChildren(first, prev, page, next, sizes, el("div", "db-grow"), marker, info, detail);
  }
  function busy() {
    clearInterval(interval);
    findbar.hidden = true;
    out.querySelector(".db-result-heading")?.remove();
    grid?.destroy();
    grid = null;
    toolbar();
    editor?.busy();
    footer.replaceChildren();
    footer.hidden = true;
    const label = el("small", "db-note");
    const update = () => {
      label.textContent = "已等待 " + ((performance.now() - tab.started) / 1000).toFixed(1) + " 秒";
    };
    update();
    interval = setInterval(update, 250);
    area.replaceChildren(box("db-empty", el("strong", "", "正在查询…"), label, btn("stop", "停止查询", actions.stop)));
  }
  function render() {
    if (tab.controller) {
      busy();
      return;
    }
    clearInterval(interval);
    grid?.destroy();
    grid = null;
    toolbar();
    editor?.busy();
    findbar.hidden = true;
    out.querySelector(".db-result-heading")?.remove();
    footer.hidden = true;
    if (tab.error) {
      const err = box(
        "db-empty db-failure",
        el("strong", "", tab.detached ? "已保留 SQL 草稿" : tab.error === "已停止查询。" ? "查询已停止" : "查询未完成"),
        el("div", "db-error", tab.error),
      );
      const retry = btn("refresh", "重试", actions.retry);
      if (tab.exhausted) err.append(btn("add", "在新会话中继续", actions.renew, "在新会话中继续", "db-primary"));
      else if (tab.session.status === "ready") err.append(retry);
      if (tab.data)
        err.append(
          btn("table", "显示上次结果", () => {
            tab.error = null;
            render();
          }),
        );
      area.replaceChildren(err);
      return;
    }
    if (!tab.data) {
      const title = tab.evicted ? "为节省内存，已释放后台结果" : table ? "正在打开表…" : "执行 SQL 后，结果将显示在这里";
      const text = table ? "" : shortcut("Ctrl + Enter 执行选区或当前语句，Ctrl + Space 补全表名和字段。");
      area.replaceChildren(box("db-empty", el("strong", "", title), el("span", "", text)));
      return;
    }
    if (table && tab.mode === "structure") {
      showStructure(tab, area, actions);
      return;
    }
    const data = tab.data,
      size = tab.pageSize || 100;
    const start = table ? tab.offset : tab.resultPage * size;
    const pageRows = sourceRows(tab);
    if (!table) {
      const summary = el("span", "db-ellipsis", data.sql.replace(/\s+/g, " ").slice(0, 160));
      summary.title = data.sql.slice(0, 2000);
      const save = btn("download", "导出", (e) => exportMenu(e.currentTarget), "导出查询结果");
      save.disabled = !data.rows.length;
      out.prepend(
        box(
          "db-line db-result-heading",
          el("strong", "", "结果"),
          summary,
          ...sortChips(),
          el("span", "db-grow"),
          ...gridTools(),
          save,
        ),
      );
    }
    footer.hidden = false;
    status(data, start, pageRows.length);
    grid = mountGrid(area, { ...data, rows: pageRows }, tab.grid, {
      title: tab.title,
      offset: start,
      filtered: tab.filters.length > 0,
      sort: tab.grid.pageSort ? [tab.grid.pageSort] : tab.sort,
      pageOnly: !!tab.grid.pageSort,
      order,
      filter: table ? filters : null,
      search: showFind,
      selection: (r, c, n) => {
        marker.textContent = n > 1 ? "已选 " + n + " 格" : "行 " + (start + r + 1) + "，列 " + (c + 1);
      },
    });
    if (focusColumn != null && document.activeElement === document.body && actions.current()) grid.focusColumn(focusColumn);
    focusColumn = undefined;
  }
  render();
  return {
    insert: editor?.insert,
    schema: editor?.schema,
    render,
    refresh,
    busy,
    find: showFind,
    destroy: () => {
      clearInterval(interval);
      clearTimeout(findTimer);
      grid?.destroy();
      editor?.destroy();
    },
  };
}
