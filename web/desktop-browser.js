import { el, box, btn, icon, field, select, copy, menu, dialog } from "./desktop-controls.js";
import { qualifiedTableName } from "./catalog.js";

export const qualified = (session, object) => qualifiedTableName(session.engine, object.schema, object.name);
export const queryFor = (session, object) => "SELECT * FROM " + qualified(session, object) + "\nLIMIT 100;";
const key = (obj) => JSON.stringify([obj.schema, obj.name]);
const shorten = (name) => (name.length > 150 ? name.slice(0, 150) + "…" : name);
const operators = [
  ["=", "等于"],
  ["<>", "不等于"],
  ["contains", "包含"],
  ["starts", "开头是"],
  [">", "大于"],
  [">=", "大于等于"],
  ["<", "小于"],
  ["<=", "小于等于"],
  ["null", "为 NULL"],
  ["notNull", "非 NULL"],
];

// Removing the first row also removes the connector that used to precede the new first row.
export function withoutFilter(filters, index) {
  const next = filters.filter((_, i) => i !== index);
  if (next[0]?.join) {
    next[0] = { ...next[0] };
    delete next[0].join;
  }
  return next;
}

function filterJoin(filter, index) {
  const button = btn(null, "", () => {
    filter.join = filter.join === "OR" ? "AND" : "OR";
    update();
  });
  button.classList.add("db-filter-join");
  function update() {
    const value = filter.join ?? "AND";
    button.textContent = value;
    button.dataset.join = value;
    button.title = value === "AND" ? "且，切换为 OR（或）" : "或，切换为 AND（且）";
    button.setAttribute("aria-label", `${value}，条件 ${index} 和 ${index + 1} 的关系，${button.title}`);
  }
  update();
  return button;
}

export function editFilters(tab, initial, apply) {
  const columns = tab.data.columns.filter((c) => !c.masked);
  const opts = columns.map((c) => c.name);
  if (!opts.length) return;
  let filters = tab.filters.map((f) => ({ ...f }));
  const fresh = () => ({ column: opts[0], op: "=", value: "" });
  if (initial && filters.length < 12) filters.push(initial);
  if (!filters.length) filters.push(fresh());
  const list = box("db-filters");
  const hint = el("small", "db-filter-hint", "点击 AND / OR 切换关系，AND 优先计算。");
  const add = btn("add", "添加条件", () => {
    filters.push(fresh());
    render();
    list.lastElementChild.querySelector("select").focus();
  });
  const reset = btn(null, "清除全部", () => {
    filters = [];
    render();
  });
  const submit = btn(
    "filter",
    "应用筛选",
    () => {
      modal.close();
      apply(filters);
    },
    "应用筛选",
    "db-primary",
  );
  function render() {
    list.replaceChildren();
    hint.hidden = filters.length < 2;
    add.disabled = filters.length >= 12;
    reset.disabled = !filters.length;
    if (!filters.length) list.append(el("p", "db-note", "应用后将清除全部筛选条件。"));
    filters.forEach((f, i) => {
      if (i > 0) list.append(filterJoin(f, i));
      const input = field("筛选值", f.value);
      input.maxLength = 4096;
      input.oninput = () => {
        f.value = input.value;
      };
      const col = select(opts, f.column, "筛选字段 " + (i + 1), (v) => {
        f.column = v;
      });
      function update() {
        input.disabled = ["null", "notNull"].includes(f.op);
      }
      const op = select(operators, f.op, "比较方式 " + (i + 1), (v) => {
        f.op = v;
        update();
      });
      update();
      list.append(
        box(
          "db-line",
          col,
          op,
          input,
          btn(
            "close",
            "",
            () => {
              filters = withoutFilter(filters, i);
              render();
              (list.querySelectorAll(".db-line button")[Math.min(i, filters.length - 1)] ?? add).focus();
            },
            "移除条件 " + (i + 1),
          ),
        ),
      );
    });
  }
  render();
  const modal = dialog(
    "筛选 · " + shorten(tab.name),
    box(
      "db-filter-body",
      list,
      hint,
      box(
        "db-line",
        add,
        reset,
        el("span", "db-grow"),
        btn(null, "取消", () => modal.close()),
        submit,
      ),
    ),
  );
  modal.onkeydown = (e) => {
    if (!e.isComposing && e.key === "Enter" && e.target.matches("input")) submit.click();
  };
  list.querySelector("input:last-of-type")?.focus();
}

export function showStructure(tab, host, actions) {
  const { columns, primaryKey, indexes, foreignKeys, object } = tab.data.info;
  const root = box("db-structure"),
    list = box("db-structure-list");
  const search = field("搜索字段、类型或注释", tab.columnSearch || "", "search");
  const meta = [
    object.comment,
    primaryKey.length && "主键  " + primaryKey.join(", "),
    object.rowEstimate != null && "估算 " + Number(object.rowEstimate).toLocaleString() + " 行",
  ].filter(Boolean);
  const buttons = box(
    "db-line",
    search,
    el("span", "db-note", columns.length + " 个字段"),
    el("span", "db-grow"),
    btn("copy", "复制字段名", () => copy(columns.map((c) => c.name).join(", "))),
  );
  root.append(buttons);
  if (meta.length) root.append(el("div", "db-schema-note", meta.join("  ·  ")));
  root.append(list);
  const labels = ["#", "字段", "类型", "允许空值", "默认值", "注释"];
  function render() {
    tab.columnSearch = search.value;
    const q = search.value.trim().toLowerCase();
    const data = columns.filter((c) => [c.name, c.type, c.comment].some((v) => v?.toLowerCase().includes(q)));
    const table = el("table", "db-schema"),
      head = table.createTHead().insertRow();
    labels.forEach((name) => head.append(el("th", null, name)));
    const body = table.createTBody();
    for (const c of data) {
      const tr = body.insertRow();
      const name = btn(null, c.name, () => copy(c.name), "复制字段名 " + c.name);
      if (primaryKey.includes(c.name)) name.prepend(icon("key"));
      tr.insertCell().textContent = c.ordinal;
      tr.insertCell().append(name);
      for (const value of [c.type, c.nullable ? "是" : "否", c.default, c.comment])
        tr.insertCell().textContent = value ?? "—";
    }
    list.replaceChildren(table);
    if (!data.length) list.append(el("div", "db-schema-note", "没有匹配的字段"));
    if (q) return;
    for (const [title, items] of [
      ["索引", indexes],
      ["外键", foreignKeys],
    ]) {
      if (!items?.length) continue;
      list.append(el("h4", null, title));
      for (const item of items)
        list.append(
          box(
            "db-key-row",
            el("strong", null, item.name),
            el("code", null, item.columns.join(", ")),
            el("span", null, item.references || (item.unique ? "唯一" : "普通")),
          ),
        );
    }
  }
  search.oninput = render;
  render();
  host.replaceChildren(root);
}

// One paged catalog per connection. Searching cancels the previous lookup, including under IME.
export function createNavigator(session, memory, actions) {
  const host = box("db-nav");
  const search = field("搜索表或视图", memory.search || "", "search");
  search.maxLength = 120;
  const scope = select([], "", "库或 Schema", (value) => {
    memory.scope = value;
    load(0);
  });
  const type = select(
    [
      ["", "全部对象"],
      ["table", "表"],
      ["view", "视图"],
    ],
    memory.type || "",
    "对象类型",
    (value) => {
      memory.type = value;
      load(0);
    },
  );
  const rows = box("db-objects"),
    footer = box("db-nav-count");
  const title = el("strong", "db-ellipsis", session.label || session.database);
  title.title = [session.label, session.database, session.engine, session.environment].filter(Boolean).join(" · ");
  const refresh = btn("refresh", "", () => void scopes(true), "刷新数据库对象");
  const titleRow = box("db-line db-nav-head", icon("database"), title, el("span", "db-grow"), refresh);
  const filter = box("db-line", scope, type);
  host.append(titleRow, box("db-nav-form", filter, box("db-search", icon("search"), search)), rows, footer);
  let timer,
    controller,
    openSingle = false,
    dead = false;
  const base = "/v1/sessions/" + encodeURIComponent(session.session_id) + "/";
  const request = (path, signal) => actions.api(base + path, { signal });
  const objects = () => memory.objects || [];
  const searchKey = () => JSON.stringify([memory.scope, memory.type || "", memory.search || ""]);
  function highlight() {
    const active = actions.current();
    for (const b of rows.querySelectorAll("[data-object]"))
      b.classList.toggle("db-active", active?.kind === "table" && b.dataset.object === key(active));
  }
  function render() {
    rows.replaceChildren();
    footer.replaceChildren();
    for (const obj of objects()) {
      const isView = /view/.test(obj.kind),
        fullName = qualified(session, obj);
      const item = box("db-object"),
        fields = box("db-nav-fields");
      const expand = btn(
        "next",
        "",
        async () => {
          if (!fields.hidden) {
            fields.hidden = true;
            expand.setAttribute("aria-expanded", "false");
            return;
          }
          expand.setAttribute("aria-expanded", "true");
          fields.hidden = false;
          fields.replaceChildren(el("small", "db-note", "正在读取字段…"));
          try {
            const data =
              memory.info.get(key(obj)) ||
              (await request("object?" + new URLSearchParams({ schema: obj.schema, name: obj.name }), controller.signal));
            if (dead || !item.isConnected) return;
            actions.remember(obj, data);
            fields.replaceChildren();
            const quote = session.engine === "postgres" ? '"' : String.fromCharCode(96);
            for (const c of data.columns.slice(0, 300)) {
              const value = quote + c.name.replaceAll(quote, quote + quote) + quote;
              const b = btn(
                data.primaryKey.includes(c.name) ? "key" : null,
                c.name,
                () => actions.insert(value),
                [c.name, c.type, c.comment, "插入 SQL 或复制字段名"].filter(Boolean).join(" · "),
              );
              b.append(el("small", null, c.type));
              fields.append(b);
            }
            if (data.columns.length > 300)
              fields.append(btn("fields", "查看全部字段", () => actions.open(obj, false, "structure")));
          } catch (e) {
            if (e.name !== "AbortError") fields.replaceChildren(el("small", "db-error", e.message));
          }
        },
        "展开字段 " + obj.name,
        "db-disclose",
      );
      fields.hidden = true;
      expand.setAttribute("aria-expanded", "false");
      const open = btn(
        isView ? "view" : "table",
        obj.name,
        (e) => actions.open(obj, e.shiftKey),
        [obj.schema + "." + obj.name, obj.comment, "单击打开数据，右键更多操作"].filter(Boolean).join(" · "),
        "db-object-open",
      );
      open.dataset.object = key(obj);
      const options = (anchor, event) =>
        menu(
          anchor,
          [
            ["table", "查看数据", () => actions.open(obj)],
            ["fields", "表结构", () => actions.open(obj, false, "structure")],
            ["query", "在新查询中打开", () => actions.sql(queryFor(session, obj))],
            actions.current()?.kind === "query" && ["add", "插入当前 SQL", () => actions.insert(fullName)],
            ["copy", "复制完整表名", () => copy(fullName)],
            ["window", "在独立窗口打开", () => actions.open(obj, true)],
          ],
          event,
        );
      const more = btn("more", "", (e) => options(e.currentTarget), "更多操作 " + obj.name, "db-object-more");
      item.oncontextmenu = (e) => {
        e.preventDefault();
        options(open, e);
      };
      item.append(expand, open, more);
      rows.append(item, fields);
    }
    highlight();
    if (!objects().length) rows.append(el("div", "db-nav-message", "没有匹配的表或视图"));
    const first = btn("prev", "", () => load(Math.max(0, memory.offset - 100)), "上一页对象");
    first.disabled = !memory.offset;
    const more = btn("next", "", () => load(memory.next), "下一页对象");
    more.disabled = memory.next == null;
    footer.append(
      first,
      el(
        "small",
        null,
        objects().length ? memory.offset + 1 + " – " + (memory.offset + objects().length) + " 个对象" : "0 个对象",
      ),
      more,
    );
    actions.complete();
  }
  function fail(error) {
    if (error.name !== "AbortError" && !dead) {
      rows.inert = false;
      rows.removeAttribute("aria-busy");
      openSingle = false;
      rows.replaceChildren(
        el("div", "db-nav-message", error.message),
        btn("refresh", "重试", () => scopes(true)),
      );
    }
  }
  async function load(offset, force = false) {
    if (dead) return;
    clearTimeout(timer);
    timer = null;
    controller?.abort();
    controller = new AbortController();
    const signal = controller.signal;
    const key = searchKey();
    const params = new URLSearchParams({ schema: memory.scope, match: "names", limit: "100", offset: String(offset) });
    if (memory.type) params.set("type", memory.type);
    if (memory.search) params.set("search", memory.search);
    if (force) params.set("refresh", "true");
    footer.replaceChildren(el("small", null, "正在读取…"));
    rows.setAttribute("aria-busy", "true");
    rows.inert = true;
    try {
      const page = await request("catalog/objects?" + params, signal);
      if (signal.aborted || key !== searchKey()) return;
      Object.assign(memory, {
        searchKey: key,
        objects: page.objects.filter((obj) => obj.kind !== "sequence"),
        next: page.nextOffset,
        offset,
        loaded: Date.now(),
      });
      render();
      rows.scrollTop = 0;
      if (openSingle && document.activeElement === search && objects().length === 1)
        rows.querySelector(".db-object-open")?.click();
    } catch (e) {
      fail(e);
    } finally {
      if (!signal.aborted) {
        openSingle = false;
        rows.inert = false;
        rows.removeAttribute("aria-busy");
        if (!footer.querySelector("button")) footer.replaceChildren();
      }
    }
  }
  async function scopes(force = false) {
    clearTimeout(timer);
    timer = null;
    controller?.abort();
    controller = new AbortController();
    const signal = controller.signal;
    if (force) memory.info.clear();
    try {
      const view = (!force && memory.view) || (await request("catalog/scopes?counts=false&refresh=" + force, signal));
      if (signal.aborted) return;
      memory.view = view;
      memory.scope = view.scopes.includes(memory.scope) ? memory.scope : view.default_scope || view.scopes[0];
      scope.replaceChildren(...view.scopes.map((s) => new Option(s, s)));
      scope.value = memory.scope;
      if (!memory.scope) {
        rows.removeAttribute("aria-busy");
        rows.inert = false;
        footer.replaceChildren();
        rows.replaceChildren(el("div", "db-nav-message", "当前连接没有可访问的对象。"));
        return;
      }
      if (!force && memory.searchKey === searchKey() && Date.now() - memory.loaded < 30000) {
        rows.removeAttribute("aria-busy");
        rows.inert = false;
        render();
        rows.scrollTop = memory.scroll || 0;
      } else await load(0, force);
    } catch (e) {
      fail(e);
    }
  }
  function searchNow(e) {
    if (e.isComposing) return;
    clearTimeout(timer);
    openSingle = false;
    memory.search = search.value.trim();
    // Invalidate the previous page right away. A fast Enter during the
    // debounce must not open a table matching the previous search.
    rows.inert = true;
    rows.setAttribute("aria-busy", "true");
    footer.replaceChildren();
    if (scope.options.length) {
      controller?.abort();
      timer = setTimeout(() => load(0), 200);
    }
  }
  search.oninput = searchNow;
  search.oncompositionend = searchNow;
  search.onkeydown = (e) => {
    if (e.isComposing) return;
    if (e.key === "Enter") {
      e.preventDefault();
      if (rows.hasAttribute("aria-busy") || memory.searchKey !== searchKey()) {
        openSingle = true;
        if (timer || (scope.options.length && !rows.hasAttribute("aria-busy"))) void load(0);
      } else if (rows.querySelectorAll(".db-object-open").length === 1) rows.querySelector(".db-object-open").click();
    }
    if (e.key === "ArrowDown" && !rows.inert) rows.querySelector(".db-object-open")?.focus();
  };
  host.addEventListener("dispose", () => {
    dead = true;
    memory.scroll = rows.scrollTop;
    controller?.abort();
    clearTimeout(timer);
  });
  void scopes();
  return {
    host,
    highlight,
    focus: () => {
      search.focus();
      search.select();
    },
    destroy: () => host.dispatchEvent(new Event("dispose")),
  };
}
