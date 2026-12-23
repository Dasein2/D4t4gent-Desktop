import { box, el, btn, icon, copy, menu, closePopup, dialog, download, clamp, field } from "./desktop-controls.js";

const rowH = 29,
  headH = 45;
const numberType =
  /^(?:u?int(?:eger|2|4|8)?|bigint|float\d*|double|numeric|decimal|smallint|tinyint|mediumint|real|money|largeint|serial|long|longlong|short|newdecimal)\b/i;
const plain = (value) => (value == null ? "NULL" : typeof value === "object" ? JSON.stringify(value) : String(value));
const display = (value) => (value == null ? "NULL" : value === "" ? "''" : plain(value));
const toCell = (value, delimiter) => {
  if (value == null) return "";
  let s = plain(value);
  if (typeof value === "string" && /^[\s\uFEFF]*[=+\-@＝＋－＠]/.test(s) && !/^-?\d+(?:\.\d+)?$/.test(s)) s = "'" + s;
  if (/["\r\n]/.test(s) || s.includes(delimiter)) s = '"' + s.replaceAll('"', '""') + '"';
  return s;
};
export function exportGrid(title, { columns, rows }, kind) {
  const header = columns.map((c) => c.name);
  const suffix =
    "-" +
    new Date()
      .toISOString()
      .replace(/[-:.TZ]/g, "")
      .slice(0, 14);
  const name = title.slice(0, 64) + suffix;
  if (kind === "json") {
    // Preserve duplicate result column names, BIGINT and decimal strings.
    download(name + ".json", JSON.stringify({ columns: header, rows }), "application/json");
  } else {
    const delimiter = kind === "csv" ? "," : "\t";
    const data = [header, ...rows].map((r) => r.map((v) => toCell(v, delimiter)).join(delimiter)).join("\r\n");
    download(name + "." + kind, "\uFEFF" + data, "text/" + kind + ";charset=utf-8");
  }
}

function inspect(title, value) {
  const text = el("textarea", "db-value");
  text.readOnly = true;
  text.spellcheck = false;
  text.value = plain(value);
  text.setAttribute("aria-label", "单元格内容");
  const actions = box(
    "db-line",
    el("small", "db-grow", value == null ? "NULL" : text.value.length.toLocaleString() + " 字符"),
  );
  if (/^\s*[{[]/.test(text.value)) {
    // Keep the exact original bytes available. Parsing JSON numbers can lose precision.
    const original = text.value;
    try {
      const pretty = JSON.stringify(
        JSON.parse(original, (k, v, context) => {
          if (typeof v === "number" && context?.source && String(v) !== context.source) return context.source;
          return v;
        }),
        null,
        2,
      );
      const format = btn("format", "格式化预览", () => {
        text.value = text.value === original ? pretty : original;
        format.querySelector("span").textContent = text.value === original ? "格式化预览" : "原文";
      });
      actions.append(format);
    } catch {
      /* Plain text, including truncated JSON. */
    }
  }
  actions.append(btn("copy", "复制原值", () => copy(plain(value))));
  dialog(title, box("db-inspect", text, actions));
  text.focus();
  text.setSelectionRange(0, 0);
}

function textWidth(value) {
  const text = display(value).slice(0, 70);
  return (text.length + (text.match(/[^\x00-\xff]/g)?.length || 0)) * 7.6;
}
function fit(column, index, rows) {
  return Math.round(
    clamp(
      Math.max(
        textWidth(column.name) + 66,
        textWidth(column.type) + 27,
        ...rows.slice(0, 30).map((row) => textWidth(row[index]) + 26),
      ),
      88,
      335,
    ),
  );
}
const numeric = (column) => numberType.test(column.type);
const inRange = (n, a, b) => n >= Math.min(a, b) && n <= Math.max(a, b);

// One scroll surface, a sticky header and a fixed row-number gutter. Only the visible
// rectangle (plus overscan) owns DOM nodes, including on very wide source tables.
export function mountGrid(host, result, state, actions) {
  const { columns, rows } = result;
  const offset = actions.offset || 0;
  const gutter = Math.max(49, String(rows.length + offset).length * 8 + 18);
  const widths = columns.map((c, i) => state.widths?.[i] || fit(c, i, rows));
  const primary = new Set(result.info?.primaryKey);
  let x = [],
    rowNodes = new Map(),
    range = "",
    frame = 0;
  const grid = el("div", "db-grid"),
    head = box("db-grid-row db-grid-head");
  const sheet = box("db-sheet", head);
  grid.append(sheet);
  host.replaceChildren(grid);
  grid.tabIndex = 0;
  grid.setAttribute("role", "grid");
  grid.setAttribute("aria-readonly", "true");
  grid.setAttribute("aria-label", actions.title + " 结果");
  grid.setAttribute("aria-rowcount", String(rows.length + 1));
  grid.setAttribute("aria-colcount", String(columns.length));
  head.setAttribute("role", "row");
  sheet.style.height = headH + rows.length * rowH + "px";
  if (!rows.length)
    grid.append(
      box(
        "db-empty",
        el("strong", "", "没有匹配的记录"),
        el("span", "", actions.filtered ? "调整或清除筛选条件后重试。" : "查询已完成，返回 0 行。"),
      ),
    );
  function measure() {
    x = [gutter];
    widths.forEach((w) => x.push(x.at(-1) + w));
    sheet.style.width = x.at(-1) + "px";
    sheet.style.setProperty("--db-gutter", gutter + "px");
    range = "";
  }
  measure();
  const selected = (state.selected ??= { row: 0, col: 0, anchorRow: 0, anchorCol: 0 });
  const { min, max } = Math;
  const bounds = () => [
    min(selected.row, selected.anchorRow),
    max(selected.row, selected.anchorRow),
    min(selected.col, selected.anchorCol),
    max(selected.col, selected.anchorCol),
  ];
  function selectedText(header = false, fullRow = false) {
    if (!rows.length) return "";
    const [r1, r2, c1, c2] = bounds();
    if (!header && !fullRow && r1 === r2 && c1 === c2) return plain(rows[r1][c1]);
    const values = rows.slice(r1, r2 + 1).map((r) => r.slice(fullRow ? 0 : c1, fullRow ? columns.length : c2 + 1));
    if (header) values.unshift(columns.slice(c1, c2 + 1).map((c) => c.name));
    return values.map((r) => r.map((v) => toCell(v, "\t")).join("\t")).join("\r\n");
  }
  function selectedJson() {
    const [r1, r2, c1, c2] = bounds();
    const names = columns.slice(c1, c2 + 1).map((c) => c.name);
    const data = rows.slice(r1, r2 + 1).map((r) => r.slice(c1, c2 + 1));
    // Preserve duplicate SELECT labels rather than silently discarding a value.
    return JSON.stringify(
      new Set(names).size === names.length
        ? data.map((row) => Object.fromEntries(names.map((name, i) => [name, row[i]])))
        : { columns: names, rows: data },
      null,
      2,
    );
  }
  function inspectRecord(row = selected.row) {
    if (!rows.length) return;
    const search = field("查找字段或值", "", "search");
    const records = box("db-records"),
      label = el("span", "db-note");
    const prev = btn("prev", "", () => show(row - 1), "上一条记录"),
      next = btn("next", "", () => show(row + 1), "下一条记录");
    const tools = box(
      "db-line",
      search,
      el("span", "db-grow"),
      prev,
      label,
      next,
      btn("copy", "复制整行", () => copy(rows[row].map((v) => toCell(v, "\t")).join("\t"))),
    );
    function show(index) {
      row = clamp(index, 0, rows.length - 1);
      prev.disabled = !row;
      next.disabled = row === rows.length - 1;
      label.textContent = "第 " + (offset + row + 1) + " 行";
      const needle = search.value.trim().toLowerCase();
      const entries = [];
      columns.forEach((col, i) => {
        const value = rows[row][i];
        if (needle && !col.name.toLowerCase().includes(needle) && !display(value).toLowerCase().includes(needle)) return;
        const name = el("strong", null, col.name);
        const text = el("pre", value == null ? "db-null" : "", display(value));
        entries.push(
          box(
            "db-pair",
            box("db-pair-name", name, el("small", null, col.type)),
            text,
            btn("copy", "", () => copy(plain(value)), "复制 " + col.name),
          ),
        );
      });
      records.replaceChildren(...entries);
      if (!entries.length) records.append(el("div", "db-nav-message", "没有匹配的字段或内容"));
      records.scrollTop = 0;
    }
    const modal = dialog(actions.title + " · 行详情", box("db-record", tools, records));
    modal.addEventListener("close", () => {
      if (grid.isConnected) select(row, selected.col, false, false, true, false);
    });
    search.oninput = () => show(row);
    show(row);
    search.focus();
  }
  function find(text, backwards = false, repeat = false) {
    if (!rows.length || !text) return false;
    const needle = text.toLowerCase(),
      n = columns.length * rows.length;
    const start = repeat ? selected.row * columns.length + selected.col + (backwards ? -1 : 1) : 0;
    for (let k = 0; k < n; k++) {
      const index = (n + start + (backwards ? -k : k)) % n;
      const r = Math.floor(index / columns.length),
        c = index % columns.length;
      if (!display(rows[r][c]).toLowerCase().includes(needle)) continue;
      select(r, c, false, false, true, false);
      return true;
    }
    return false;
  }
  function highlight() {
    const [r1, r2, c1, c2] = bounds();
    for (const [index, row] of rowNodes) {
      row.firstChild.classList.toggle("db-picked", index >= r1 && index <= r2);
      for (const cell of row.querySelectorAll(".db-cell")) {
        const col = Number(cell.dataset.col);
        const present = index >= r1 && index <= r2 && col >= c1 && col <= c2;
        cell.classList.toggle("db-picked", present);
        cell.classList.toggle("db-current", index === selected.row && col === selected.col);
        cell.setAttribute("aria-selected", String(present));
      }
    }
    if (rows.length) actions.selection?.(selected.row, selected.col, (r2 - r1 + 1) * (c2 - c1 + 1));
  }
  function select(r, c, extend = false, whole = false, reveal = false, focus = true) {
    if (!rows.length || !columns.length) return;
    selected.row = clamp(r, 0, rows.length - 1);
    selected.col = whole ? columns.length - 1 : clamp(c, 0, columns.length - 1);
    if (!extend) {
      selected.anchorRow = selected.row;
      selected.anchorCol = whole ? 0 : selected.col;
    }
    if (reveal) {
      const top = selected.row * rowH;
      if (top < grid.scrollTop) grid.scrollTop = top;
      if (top + rowH + headH > grid.scrollTop + grid.clientHeight) grid.scrollTop = top + rowH + headH - grid.clientHeight;
      if (x[selected.col] < grid.scrollLeft + gutter) grid.scrollLeft = x[selected.col] - gutter;
      if (x[selected.col + 1] > grid.scrollLeft + grid.clientWidth)
        grid.scrollLeft = x[selected.col + 1] - grid.clientWidth;
    }
    highlight();
    if (focus) grid.focus({ preventScroll: true });
  }
  const selectAll = () => {
    selected.anchorRow = selected.anchorCol = 0;
    select(rows.length - 1, columns.length - 1, true);
  };
  function resize(i, width) {
    widths[i] = clamp(width, 64, 800);
    state.widths = widths;
    measure();
    render();
  }
  let openSort;
  function header(i) {
    const column = columns[i],
      isKey = primary.has(column.name);
    const order = actions.sort?.findIndex((s) => (s.index == null ? s.column === column.name : s.index === i)) ?? -1;
    const label = el("span", "db-col-name", column.name);
    const chip = box("db-col-label", label);
    if (isKey || column.masked) chip.prepend(icon(column.masked ? "lock" : "key"));
    const current = actions.sort?.[order];
    const type = el("small", "db-type", column.type);
    const h = box("db-heading", chip, type);
    h.setAttribute("role", "columnheader");
    h.setAttribute("aria-colindex", String(i + 1));
    h.style.width = widths[i] + "px";
    h.title = [
      column.name,
      column.type,
      isKey ? "主键" : "",
      column.comment,
      column.masked ? "已脱敏" : actions.filter ? "单击按数据库排序，Shift + 单击按多列排序" : "单击排序本次查询结果",
    ]
      .filter(Boolean)
      .join(" · ");
    if (actions.order && !column.masked) {
      h.classList.add("db-sortable");
      h.tabIndex = 0;
      const scope = actions.filter ? "数据库" : "查询结果";
      const sortState = current ? (actions.pageOnly ? "当前页" : scope) + (current.direction === "asc" ? "升序" : "降序") : "";
      h.setAttribute("aria-sort", !current ? "none" : current.direction === "asc" ? "ascending" : "descending");
      const trigger = btn(
        !current ? "sortBoth" : current.direction === "asc" ? "sortAsc" : "sortDesc",
        "",
        (e) => {
          e.stopPropagation();
          if (openSort === trigger) return closePopup();
          const option = (pageOnly, direction) => {
            const asc = direction === "asc";
            const active = current?.direction === direction && actions.pageOnly === pageOnly;
            return [
              pageOnly ? (asc ? "sortAsc" : "sortDesc") : actions.filter ? "database" : "table",
              (pageOnly ? "当前页" : scope) + (asc ? "升序排序" : "降序排序"),
              () => actions.order(i, { direction, pageOnly, keyboard: true }),
              active ? "已选" : "",
            ];
          };
          const body = menu(trigger, [
            option(false, "asc"),
            option(false, "desc"),
            option(true, "asc"),
            option(true, "desc"),
            [
              "close",
              actions.pageOnly ? "清除当前页排序" : "清除排序",
              actions.sort.length
                ? () => actions.order(i, { direction: "clear", pageOnly: actions.pageOnly, keyboard: true })
                : null,
            ],
          ]);
          openSort = trigger;
          trigger.setAttribute("aria-expanded", "true");
          body.classList.add("db-sort-options");
          body.addEventListener("focusout", (event) => {
            const target = event.relatedTarget;
            if (target && target !== trigger && !body.contains(target)) closePopup();
          });
          body.addEventListener("dispose", () => {
            openSort = null;
            trigger.setAttribute("aria-expanded", "false");
          }, { once: true });
        },
        column.name + " 排序选项" + (sortState ? " · " + sortState : ""),
        "db-sort-menu",
      );
      trigger.setAttribute("aria-expanded", "false");
      if (current && actions.sort.length > 1) trigger.append(el("small", null, String(order + 1)));
      h.append(trigger);
      h.onclick = (e) => {
        if (!e.target.closest(".db-resize")) actions.order(i, { multi: e.shiftKey });
      };
      h.onkeydown = (e) => {
        if (e.target !== h) return;
        if (e.key === "ArrowDown" && e.altKey) {
          e.preventDefault();
          trigger.click();
        } else if (e.key === "Enter" || e.key === " ") {
          e.stopPropagation();
          e.preventDefault();
          actions.order(i, { multi: e.shiftKey, keyboard: true });
        }
      };
    }
    h.oncontextmenu = (e) => {
      e.preventDefault();
      menu(
        h,
        [
          ["copy", "复制字段名", () => copy(column.name)],
          actions.filter && !column.masked && ["filter", "筛选该字段", () => actions.filter(i)],
          [
            "fields",
            "选择整列",
            () => {
              selected.anchorRow = 0;
              selected.anchorCol = i;
              select(rows.length - 1, i, true);
            },
          ],
          ["tree", "适应列宽", () => resize(i, fit(column, i, rows))],
        ],
        e,
      );
    };
    const handle = el("div", "db-resize");
    handle.title = "拖动调整列宽，双击适应内容";
    handle.ondblclick = () => resize(i, fit(column, i, rows));
    // The header can be recycled during a drag. Track it on the window until release.
    handle.onpointerdown = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const start = widths[i],
        ac = new AbortController();
      window.addEventListener("pointermove", (ev) => resize(i, start + ev.clientX - e.clientX), { signal: ac.signal });
      const end = () => ac.abort();
      for (const event of ["pointerup", "pointercancel", "blur"])
        window.addEventListener(event, end, { signal: ac.signal });
    };
    h.append(handle);
    return h;
  }
  function rowNode(r, first, last) {
    const row = box("db-grid-row" + (r % 2 ? " db-alt" : ""), el("div", "db-index", String(offset + r + 1)));
    row.setAttribute("role", "row");
    row.setAttribute("aria-rowindex", String(r + 2));
    row.dataset.row = r;
    row.style.top = headH + r * rowH + "px";
    for (let i = first; i < last; i++) {
      const value = rows[r][i];
      const cell = el(
        "div",
        "db-cell" + (value == null || value === "" ? " db-null" : numeric(columns[i]) ? " db-num" : ""),
        display(value).slice(0, 420),
      );
      cell.setAttribute("role", "gridcell");
      cell.setAttribute("aria-colindex", String(i + 1));
      cell.dataset.col = i;
      cell.style.width = widths[i] + "px";
      if (i === first) cell.style.marginLeft = x[first] - gutter + "px";
      row.append(cell);
    }
    return row;
  }
  function render() {
    const top = max(0, Math.floor(grid.scrollTop / rowH) - 4);
    const bottom = min(rows.length, Math.ceil((grid.scrollTop + grid.clientHeight) / rowH) + 4);
    let first = 0;
    while (first < columns.length - 1 && x[first + 1] < grid.scrollLeft) first++;
    first = max(0, first - 1);
    let last = first;
    while (last < columns.length && x[last] < grid.scrollLeft + grid.clientWidth + 200) last++;
    const id = first + "-" + last;
    if (range !== id) {
      range = id;
      rowNodes.forEach((node) => node.remove());
      rowNodes.clear();
      const index = el("div", "db-index", "#");
      index.title = "选择全部";
      index.onclick = selectAll;
      head.replaceChildren(index);
      for (let i = first; i < last; i++) {
        const h = header(i);
        if (i === first) h.style.marginLeft = x[first] - gutter + "px";
        head.append(h);
      }
    }
    for (const [r, node] of rowNodes)
      if (r < top || r >= bottom) {
        node.remove();
        rowNodes.delete(r);
      }
    const batch = document.createDocumentFragment();
    for (let r = top; r < bottom; r++)
      if (!rowNodes.has(r)) {
        const node = rowNode(r, first, last);
        batch.append(node);
        rowNodes.set(r, node);
      }
    sheet.append(batch);
    highlight();
  }
  function schedule() {
    // A virtualized header may be recycled while its menu is still open.
    if (openSort) closePopup();
    if (!frame)
      frame = requestAnimationFrame(() => {
        frame = 0;
        render();
      });
  }
  grid.addEventListener("scroll", schedule, { passive: true });
  const observer = new ResizeObserver(schedule);
  observer.observe(grid);
  function hit(e) {
    const node = e.target.closest("[data-row]"),
      cell = e.target.closest(".db-cell");
    return node && { row: Number(node.dataset.row), col: Number(cell?.dataset.col || 0), whole: !cell };
  }
  function openCell(r, c) {
    inspect(columns[c].name + "  ·  第 " + (offset + r + 1) + " 行", rows[r][c]);
  }
  grid.onpointerdown = (e) => {
    const h = hit(e);
    if (!h || e.button !== 0) return;
    e.preventDefault();
    select(h.row, h.col, e.shiftKey, h.whole);
  };
  grid.onpointerover = (e) => {
    const h = hit(e);
    if (h && e.buttons === 1 && grid === document.activeElement) select(h.row, h.col, true, h.whole);
  };
  grid.ondblclick = (e) => {
    const h = hit(e);
    if (h && !h.whole) openCell(h.row, h.col);
  };
  grid.oncontextmenu = (e) => {
    const h = hit(e);
    if (!h) return;
    e.preventDefault();
    if (!inRange(h.row, selected.row, selected.anchorRow) || !inRange(h.col, selected.col, selected.anchorCol))
      select(h.row, h.col, false, h.whole);
    const value = rows[h.row][h.col];
    menu(
      grid,
      [
        ["copy", "复制选区", () => copy(selectedText()), "Ctrl C"],
        ["fields", "连同列名复制", () => copy(selectedText(true)), "Ctrl Shift C"],
        ["table", "复制整行", () => copy(selectedText(false, true))],
        ["query", "复制为 JSON", () => copy(selectedJson())],
        ["inspect", "查看整行", () => inspectRecord(h.row), "Shift Enter"],
        ["view", "查看单元格", () => openCell(h.row, h.col), "Enter"],
        actions.filter && !columns[h.col].masked && ["filter", "按此值筛选", () => actions.filter(h.col, value)],
      ],
      e,
    );
  };
  // The native macOS Edit menu can deliver a copy event without a keydown.
  grid.oncopy = (e) => {
    if (e.target !== grid || !e.clipboardData || !rows.length) return;
    e.clipboardData.setData("text/plain", selectedText());
    e.preventDefault();
  };
  grid.onkeydown = (e) => {
    if (e.target !== grid || !rows.length) return;
    const ctrl = e.ctrlKey || e.metaKey,
      { row, col } = selected;
    const page = max(1, Math.floor((grid.clientHeight - headH) / rowH));
    const moves = {
      ArrowLeft: [row, ctrl ? 0 : col - 1],
      ArrowRight: [row, ctrl ? columns.length - 1 : col + 1],
      ArrowUp: [ctrl ? 0 : row - 1, col],
      ArrowDown: [ctrl ? rows.length - 1 : row + 1, col],
      PageUp: [row - page, col],
      PageDown: [row + page, col],
      Home: [ctrl ? 0 : row, 0],
      End: [ctrl ? rows.length - 1 : row, columns.length - 1],
    };
    if (Object.hasOwn(moves, e.key)) select(...moves[e.key], e.shiftKey, false, true);
    else if (ctrl && e.key.toLowerCase() === "c") void copy(selectedText(e.shiftKey));
    else if (ctrl && e.key.toLowerCase() === "a") selectAll();
    else if (ctrl && e.key.toLowerCase() === "f") actions.search();
    else if (e.key === "Enter" && e.shiftKey) inspectRecord(row);
    else if (e.key === "Enter") openCell(row, col);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  grid.scrollTop = state.top || 0;
  grid.scrollLeft = state.left || 0;
  render();
  return {
    focus: () => grid.focus(),
    focusColumn: (i) => head.querySelector('[aria-colindex="' + (i + 1) + '"]')?.focus({ preventScroll: true }),
    inspectRecord,
    find,
    copy: (anchor) =>
      menu(anchor, [
        ["copy", "复制选区", () => copy(selectedText()), "Ctrl C"],
        ["fields", "连同列名复制", () => copy(selectedText(true)), "Ctrl Shift C"],
        ["table", "复制整行", () => copy(selectedText(false, true))],
        ["query", "复制为 JSON", () => copy(selectedJson())],
      ]),
    destroy() {
      if (openSort) closePopup();
      state.top = grid.scrollTop;
      state.left = grid.scrollLeft;
      observer.disconnect();
      cancelAnimationFrame(frame);
      grid.remove();
    },
  };
}
