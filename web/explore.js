import { resultColumnLabel, resultTitle } from "./answer-evidence.js";
import { compareCells } from "./result-order.js";

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};
const cell = (value) =>
  value === null || value === undefined
    ? "NULL"
    : value === ""
      ? '""'
      : typeof value === "object"
        ? JSON.stringify(value)
        : String(value);

/** Bounded server pages, never mistake page-local sorting/filtering for a full-result operation. */
// Keep the saved statement intact. Parse only when the reader opens the SQL.
export function sqlPreview(details, pre, sql, postgres, prefix = "") {
  const toggle = el("button", "ghost", "格式化 SQL");
  const note = el("span", "muted");
  note.setAttribute("role", "status");
  toggle.type = "button";
  details.append(toggle, note);
  let preview, formatted = false, started = false;
  const show = usePreview => {
    formatted = usePreview;
    pre.textContent = prefix + (formatted ? preview : sql);
    toggle.textContent = formatted ? "查看原文" : "格式化 SQL";
    toggle.setAttribute("aria-pressed", String(formatted));
  };
  function format() {
    started = true;
    toggle.disabled = true;
    note.textContent = "正在格式化…";
    let worker, timer;
    function finish(text) {
      clearTimeout(timer);
      worker?.terminate();
      toggle.disabled = false;
      note.textContent = text ? "" : "无法格式化，已保留原文";
      if (text) { preview = text; show(true); }
    }
    try {
      if (sql.length > 100000) return finish();
      worker = new Worker("/presentation/desktop-format.js", { type: "module" });
      worker.onmessage = event => finish(event.data.text);
      worker.onerror = () => finish();
      timer = setTimeout(finish, 3000);
      worker.postMessage({ sql, postgres });
    } catch { finish(); }
  }
  toggle.onclick = () => preview ? show(!formatted) : format();
  details.addEventListener("toggle", () => { if (details.open && !started) format(); });
  if (details.open) format();
}

export function createExplorer({ resultInfo, api, downloadFile, copyText, openRef, engine, refreshContext = () => {} }) {
  let dialog,
    sequence = 0;
  return async function openResult(id, { expiredMessage } = {}) {
    sequence++;
    dialog?.close();
    dialog?.remove();
    const previousFocus = document.activeElement;
    dialog = el("dialog", "explorer");
    dialog.setAttribute("aria-label", "查询结果工作台");
    const current = dialog;
    const header = el("header", "explore-head");
    const heading = el("div", "explore-title", "结果工作台");
    header.append(heading, el("code", "muted", id));
    const close = el("button", "ghost", "关闭 Esc");
    close.onclick = () => current.close();
    header.append(close);
    const meta = el("div", "explore-meta");
    const warning = el("div", "quality-banner");
    warning.hidden = true;
    const tools = el("div", "explore-tools");
    const prev = el("button", "ghost", "← 上一页"),
      next = el("button", "ghost", "下一页 →");
    const position = el("span", "mono");
    const limit = el("select");
    limit.setAttribute("aria-label", "每页行数");
    [50, 100, 200, 500].forEach((v) => {
      const o = el("option", "", String(v) + " 行 / 页");
      o.value = String(v);
      limit.append(o);
    });
    limit.value = "100";
    const jump = el("input");
    jump.type = "number";
    jump.min = "1";
    jump.placeholder = "跳至行";
    jump.setAttribute("aria-label", "跳至第几行");
    const go = el("button", "ghost", "跳转");
    const filter = el("input");
    filter.placeholder = "过滤当前页（不影响完整结果）";
    filter.setAttribute("aria-label", "过滤当前页");
    const csv = el("button", "ghost", "下载 CSV"),
      stats = el("button", "ghost", "列统计"),
      pin = el("button", "ghost", "固定本地快照");
    // Low-frequency tools fold behind one entry on a phone so the first data row stays visible.
    const extra = el("div", "explore-tools-extra");
    extra.dataset.open = "false";
    const csvError = el("span", "explore-error");
    csvError.setAttribute("role", "alert");
    csv.disabled = true;
    extra.append(jump, go, filter, stats, pin, csv, csvError);
    const more = el("button", "ghost explore-more-toggle", "更多");
    more.type = "button";
    more.setAttribute("aria-expanded", "false");
    more.onclick = () => {
      const open = extra.dataset.open !== "true";
      extra.dataset.open = String(open);
      more.setAttribute("aria-expanded", String(open));
    };
    tools.append(prev, next, position, limit, more, extra);
    const source = el("details", "source-sql");
    const origin = el("summary", "", "来源详情");
    source.append(origin);
    const pre = el("pre", "sql-code");
    source.append(pre);
    const copyLabel = "复制 SQL 原文";
    const copy = el("button", "ghost sql-copy", copyLabel);
    copy.hidden = true;
    copy.setAttribute("aria-live", "polite");
    const copyError = el("span", "explore-error");
    copyError.setAttribute("role", "alert");
    let copyTimer, copying = false;
    source.append(copy, copyError);
    const postgres = engine?.() === "postgres";
    let sourceReady = false;
    const summary = el("div", "result-statistics");
    summary.hidden = true;
    const columnControls = el("details", "column-controls");
    columnControls.append(el("summary", "", "显示字段（仅展示，不修改已保存结果）"));
    const columnChoices = el("div", "column-choices");
    columnControls.append(columnChoices);
    const viewport = el("div", "explore-viewport");
    viewport.tabIndex = 0;
    viewport.setAttribute("aria-label", "结果数据，可横向滚动");
    const local = el("details", "source-sql");
    local.append(el("summary", "", "本地 SQL 分析 · 不再查询源库"));
    local.append(
      el(
        "p",
        "muted",
        "使用 PostgreSQL SELECT 查询表 data。支持聚合、排序、TopN、窗口函数；产生带来源链的新结果。只接受完整且在本地行数/字节上限内的输入。",
      ),
    );
    const editor = el("textarea");
    editor.value = "SELECT * FROM data LIMIT 100";
    editor.rows = 3;
    editor.setAttribute("aria-label", "本地分析 SQL");
    const run = el("button", "primary", "执行本地分析");
    local.append(editor, run);
    const status = el("p", "muted");
    status.setAttribute("role", "status");
    const tableView = el("div");
    const sortBar = el("div", "result-sort-bar"), sortText = el("span");
    sortText.setAttribute("role", "status");
    const clearSort = el("button", "ghost", "清除排序");
    sortBar.hidden = true;
    sortBar.append(sortText, clearSort);
    const sortError = el("div", "explore-error");
    sortError.setAttribute("role", "alert");
    tableView.append(tools, columnControls, source, summary, sortBar, sortError, viewport, local, status);
    current.append(header, meta, warning, tableView);
    document.body.append(current);
    current.addEventListener(
      "close",
      () => {
        clearTimeout(copyTimer);
        current.remove();
        if (dialog === current) {
          sequence++;
          dialog = undefined;
          if (previousFocus?.isConnected) previousFocus.focus?.();
        }
      },
      { once: true },
    );
    current.showModal();
    close.focus();
    let page, offset = 0, pageSize = limit.value, loading = false;
    let savedOrder = null, pageOrder = null;
    const hiddenColumns = new Set();
    const fieldName = column => resultColumnLabel(column, resultInfo?.(id)?.fields);
    const fieldDescription = column => {
      const label = fieldName(column);
      return label === column.name ? label : label + "（" + column.name + "）";
    };
    const canSortAll = () => page.sortLimit && page.rowCount <= page.sortLimit.maxRows && page.bytes <= page.sortLimit.maxBytes;
    const orderText = order => fieldName(page.columns[order.index]) + (order.direction === "asc" ? " 升序" : " 降序");
    function changeOrder(scope, index, direction) {
      if (loading) return;
      sortError.textContent = "";
      const order = direction ? { index, direction } : null;
      if (scope === "page" || (!order && !savedOrder)) {
        pageOrder = order;
        render(index);
        viewport.scrollTop = 0;
      } else {
        offset = 0;
        void load(order, index);
      }
    }
    function columnHeader(column, index) {
      const th = el("th");
      th.scope = "col";
      const label = fieldName(column);
      const description = fieldDescription(column);
      const masked = page.privacy?.masked_columns?.includes(column.name);
      const active = pageOrder || savedOrder;
      const direction = active?.index === index ? active.direction : "";
      const line = el("div", "result-column-head");
      if (masked) {
        line.append(el("span", "", label));
        th.title = description + " · 已脱敏，无法排序";
      } else {
        const all = canSortAll();
        const scope = pageOrder || !all ? "page" : "saved";
        const next = direction === "asc" ? "desc" : direction === "desc" ? "" : "asc";
        const action = (scope === "page" ? "当前页" : "已保存结果") + (next === "asc" ? "升序" : next === "desc" ? "降序" : "清除排序");
        const button = el("button", "column-sort", label);
        button.type = "button";
        button.dataset.index = index;
        button.title = description + " · " + action;
        button.setAttribute("aria-label", button.title);
        button.onclick = () => changeOrder(scope, index, next);
        th.setAttribute("aria-sort", direction === "asc" ? "ascending" : direction === "desc" ? "descending" : "none");
        // The console's shared select menu is mounted outside the scrolling table.
        const picker = el("span", "result-sort-picker");
        picker.dataset.direction = direction === "asc" ? "↑" : direction === "desc" ? "↓" : "⇅";
        const menu = el("select");
        menu.setAttribute("aria-label", description + " · 排序方式");
        for (const [key, text, disabled] of [
          ["", "排序方式", false],
          ["saved-asc", "已保存结果升序", !all], ["saved-desc", "已保存结果降序", !all],
          ["page-asc", "当前页升序", false], ["page-desc", "当前页降序", false],
          ...(pageOrder && savedOrder ? [["page-clear", "清除当前页排序", false]] : []),
          ["clear", "清除排序", !active],
        ]) {
          const option = el("option", "", text);
          option.value = key;
          option.hidden = !key;
          option.disabled = disabled;
          if (disabled && key.startsWith("saved")) option.title = "超过整份结果排序上限，请使用当前页排序";
          menu.append(option);
        }
        menu.value = direction ? (pageOrder ? "page-" : "saved-") + direction : "";
        menu.onchange = () => {
          const [scope, target] = menu.value.split("-");
          menu.value = direction ? (pageOrder ? "page-" : "saved-") + direction : "";
          changeOrder(scope, index, target === "clear" ? null : target);
        };
        picker.append(menu);
        line.append(button, picker);
      }
      const detail = [label !== column.name && column.name, column.type, masked && "已脱敏"].filter(Boolean).join(" · ");
      const note = el("small", "muted", detail);
      note.title = detail;
      th.append(line, note);
      th.style.resize = "horizontal";
      th.style.overflow = "auto";
      return th;
    }
    const render = focusIndex => {
      if (!page) return;
      const query = filter.value.toLowerCase();
      const rows = page.rows.map((row, i) => ({ row, original: page.rowIndices?.[i] ?? page.offset + i }))
        .filter(({ row }) => !query || row.some(v => cell(v).toLowerCase().includes(query)));
      if (pageOrder) {
        const { index, direction } = pageOrder;
        const sign = direction === "asc" ? 1 : -1;
        rows.sort((a, b) => sign * compareCells(a.row[index], b.row[index]));
      }
      const table = el("table", "data-grid");
      const thead = el("thead"), tr = el("tr");
      const number = el("th", "row-number", "#");
      number.title = "原始结果行号";
      tr.append(number);
      page.columns.forEach((c, i) => {
        if (!hiddenColumns.has(i)) tr.append(columnHeader(c, i));
      });
      thead.append(tr);
      table.append(thead);
      const body = el("tbody");
      rows.forEach(({ row: r, original }) => {
        const tr = el("tr");
        tr.append(el("td", "row-number", String(original + 1)));
        r.forEach((v, i) => {
          if (hiddenColumns.has(i)) return;
          const td = el(
            "td",
            v == null
              ? "null-cell"
              : typeof v === "number" || (typeof v === "string" && /^[+-]?\d+(\.\d+)?$/.test(v))
                ? "numeric-cell"
                : "",
            cell(v),
          );
          td.title = cell(v);
          tr.append(td);
        });
        body.append(tr);
      });
      table.append(body);
      viewport.replaceChildren(table);
      const notes = [];
      if (savedOrder) notes.push("已保存结果按" + orderText(savedOrder));
      if (pageOrder) notes.push("当前页按" + orderText(pageOrder));
      if (!canSortAll()) notes.push("仅支持当前页排序" + (page.sortLimit ? "（超过整份结果排序上限）" : ""));
      sortBar.hidden = !notes.length;
      sortText.textContent = notes.join(" · ");
      clearSort.hidden = !(savedOrder || pageOrder);
      status.textContent = `当前页 ${rows.length} / ${page.rows.length} 行。过滤仅作用于当前页，行号和 CSV 保留原始顺序。`;
      if (Number.isInteger(focusIndex))
        viewport.querySelector('.column-sort[data-index="' + focusIndex + '"]')?.focus({ preventScroll: true });
    };
    clearSort.onclick = () => changeOrder("clear");
    const load = async (order = savedOrder, focusIndex) => {
      const token = ++sequence;
      loading = true;
      prev.disabled = next.disabled = go.disabled = limit.disabled = clearSort.disabled = true;
      viewport.setAttribute("aria-busy", "true");
      sortError.textContent = "";
      status.textContent = order ? "正在排序已保存结果…" : "读取已保存结果…";
      try {
        const sort = order ? `&sortIndex=${order.index}&direction=${order.direction}` : "";
        const p = await api(`/v1/results/${encodeURIComponent(id)}?offset=${offset}&limit=${limit.value}${sort}`);
        if (token !== sequence || !current.open) return;
        if (order && p.rowIndices?.length !== p.rows.length) throw Error("排序结果缺少原始行号，请刷新后重试。");
        page = p;
        pageSize = limit.value;
        savedOrder = order;
        pageOrder = null;
        const name = resultInfo?.(id)?.name?.replace(/^\d+ · /, "") || resultTitle(p);
        heading.textContent = name;
        heading.title = [name, p.label].filter(Boolean).join("\n");
        filter.value = "";
        if (!columnChoices.childElementCount)
          p.columns.forEach((c, i) => {
            const label = el("label", "checkbox-label"),
              check = el("input");
            check.type = "checkbox";
            check.checked = true;
            check.onchange = () => {
              check.checked ? hiddenColumns.delete(i) : hiddenColumns.add(i);
              render();
            };
            label.append(check, document.createTextNode(fieldDescription(c)));
            columnChoices.append(label);
          });
        position.textContent = `${p.offset + (p.rows.length ? 1 : 0)}–${p.offset + p.rows.length} / ${p.rowCount.toLocaleString()}`;
        const size = `${((p.bytes ?? 0) / 1024).toFixed(1)} KB`;
        meta.textContent = `${p.rowCount.toLocaleString()} 行 · ${p.columns.length} 列 · ` + (p.upload
          ? `${size} · 导入于 ${p.createdAt}`
          : `${p.durationMs ?? "—"} ms · ${size} · 执行于 ${p.createdAt} · 时区 ${p.timezone ?? "未指定"}`);
        origin.textContent = p.upload ? "上传文件 · " + p.upload.filename + " · " + p.upload.sheet : "完整 SQL · 查询时间 ≠ 数据更新时间";
        if (!sourceReady) {
          sourceReady = true;
          pre.textContent = p.upload ? `文件名 ${p.upload.filename}\n工作表 ${p.upload.sheet}\n导入时间 ${p.createdAt}` : p.sql ?? "";
          copy.hidden = Boolean(p.upload) || !p.sql;
          copy.onclick = async () => {
            if (copying) return;
            clearTimeout(copyTimer);
            copyError.textContent = "";
            copying = true;
            copy.setAttribute("aria-disabled", "true");
            copy.textContent = "复制中…";
            try {
              await copyText(p.sql, current);
              if (!current.open) return;
              copy.textContent = "✓ 已复制";
              copyTimer = setTimeout(() => { copy.textContent = copyLabel; }, 2000);
            } catch {
              copy.textContent = copyLabel;
              copyError.textContent = "复制失败，请手动选择 SQL 复制。";
            } finally {
              copying = false;
              copy.removeAttribute("aria-disabled");
            }
          };
          csv.disabled = false;
          csv.textContent = p.truncated === "none" ? "下载完整 CSV" : "下载 CSV（不完整）";
          if (!copy.hidden) sqlPreview(source, pre, p.sql, postgres || Boolean(p.lineage));
        }
        warning.hidden = p.truncated === "none";
        warning.textContent = `不完整结果：因 ${p.truncated} 上限被截断。分页、CSV、本地统计都无法恢复未保存的数据；请缩小范围或先聚合再查询。`;
        const parents = p.lineage_v2?.parents.map(parent => parent.result_id).join("、") ?? p.lineage?.parent_result_id;
        if (parents) meta.textContent += ` · 派生自 ${parents}`;
        if (p.synthetic) meta.textContent += " · 含模拟数据";
        pin.disabled = p.truncated !== "none";
        render(focusIndex);
        viewport.scrollTop = 0;
      } catch (error) {
        if (token !== sequence) return;
        offset = page?.offset ?? 0;
        limit.value = pageSize;
        sortError.textContent = error.code === "RESULT_NOT_FOUND" && expiredMessage ? expiredMessage : error.message;
        status.textContent = page ? "已保留上一次成功读取的数据。" : "";
      } finally {
        if (token === sequence) {
          loading = false;
          go.disabled = limit.disabled = clearSort.disabled = false;
          prev.disabled = !page?.offset;
          next.disabled = page?.nextOffset == null;
          viewport.removeAttribute("aria-busy");
        }
      }
    };
    prev.onclick = () => {
      offset = Math.max(0, offset - Number(limit.value));
      void load();
    };
    next.onclick = () => {
      if (page?.nextOffset != null) {
        offset = page.nextOffset;
        void load();
      }
    };
    limit.onchange = () => {
      offset = 0;
      void load();
    };
    go.onclick = () => {
      const row = Number(jump.value);
      if (page && Number.isInteger(row) && row >= 1 && row <= page.rowCount) {
        offset = row - 1;
        void load();
      } else status.textContent = "请输入结果范围内的行号";
    };
    jump.onkeydown = (e) => {
      if (e.key === "Enter") go.click();
    };
    filter.oninput = () => render();
    csv.onclick = async () => {
      if (csv.disabled) return;
      const label = csv.textContent;
      csvError.textContent = "";
      csv.disabled = true;
      csv.textContent = "准备 CSV…";
      try {
        await downloadFile(`/v1/results/${encodeURIComponent(id)}/data.csv`, id + ".csv");
      } catch (error) {
        csvError.textContent = "下载失败，请重试（" + error.message + "）";
      } finally {
        csv.disabled = false;
        csv.textContent = label;
      }
    };
    stats.onclick = async () => {
      if (!summary.hidden) {
        summary.hidden = true;
        return;
      }
      summary.hidden = false;
      summary.textContent = "计算已保存行的统计…";
      try {
        const s = await api(`/v1/results/${id}/summary`);
        if (!current.open) return;
        summary.replaceChildren(el("p", "muted", s.scope));
        const t = el("table", "data-grid");
        const h = el("tr");
        ["字段", "空值率", "去重数 / 下界", "数值范围（近似）"].forEach((v) => h.append(el("th", "", v)));
        t.append(h);
        for (const [index, c] of s.columns.entries()) {
          const r = el("tr");
          [
            fieldDescription(page.columns[index] ?? c),
            (100 * (c.null_rate ?? 0)).toFixed(1) + "%",
            String(c.distinct) + (c.distinct_is_lower_bound ? "+" : ""),
            c.min_approx == null ? "—" : `${c.min_approx} – ${c.max_approx}`,
          ].forEach((v) => r.append(el("td", "", v)));
          t.append(r);
        }
        summary.append(t);
      } catch (e) {
        summary.textContent = e.message;
      }
    };
    pin.onclick = async () => {
      const name = await (window.d4Desktop ?? window).prompt("本地快照名称", id);
      if (!name) return;
      try {
        await api(`/v1/sessions/${page.sessionId ?? ""}/snapshots`, {
          method: "POST",
          body: { result_id: id, name },
        });
        status.textContent = "快照已固定";
        void refreshContext();
      } catch (e) {
        status.textContent = e.message;
      }
    };
    run.onclick = async () => {
      run.disabled = true;
      status.textContent = "在隔离本地分析进程中执行…";
      try {
        const r = await api(`/v1/results/${id}/transform`, {
          method: "POST",
          body: { sql: editor.value },
        });
        void refreshContext();
        await openResult(r.result.id);
      } catch (e) {
        status.textContent = e.message;
      } finally {
        run.disabled = false;
      }
    };
    await load();
  };
}
