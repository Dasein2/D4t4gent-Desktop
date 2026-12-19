import { el, div, text, action, glyph, check, icon, clipped, popup, time } from "./desktop-mcp-components.js";

export const modes = {
  documents: ["仅文档", "仅读取下方勾选的业务文档，不开放数据库。"],
  structure: ["查看结构", "允许查找表、查看字段和注释，不能读取数据行。"],
  confirm: ["逐次确认", "允许查看结构。执行查询或估算前，在工作台逐条确认，超时自动拒绝。"],
  query: ["只读查询", "允许查看结构并直接执行只读 SQL，无需逐条确认。查询结果可能发送给外部模型。"],
};
const dbNames = { postgres: "PostgreSQL", doris: "Apache Doris", mysql: "MySQL", starrocks: "StarRocks" };
const key = t => JSON.stringify([t.schema, t.name]);
export const caption = a => [dbNames[a.engine] || a.engine, a.database].filter(Boolean).join(" · ");
const scoped = a => (a.engine === "postgres" ? "Schema" : "数据库");
export function newGrant(a) {
  return {
    profileId: a.id,
    fingerprint: a.fingerprint,
    mode: a.documents.length ? "documents" : "structure",
    scopes: [],
    tables: [],
    documents: [],
  };
}
export function invalidDocs(a, g) {
  return g.documents.filter(d => !a.documents.some(v => v.id === d.id && v.revision === d.revision));
}
export function grantIssue(g, assets) {
  const a = assets.find(v => v.id === g.profileId);
  if (!a || a.fingerprint !== g.fingerprint) return "连接已变更";
  if (a.masked && ["confirm", "query"].includes(g.mode)) return "查询已暂停";
  if (invalidDocs(a, g).length) return "文档待核对";
  return "";
}

function searchBox(placeholder) {
  const field = el("input");
  field.type = "search";
  field.placeholder = placeholder;
  field.setAttribute("aria-label", placeholder);
  return field;
}
export function chooseAsset(available, add) {
  const p = popup("添加资产", "mp-picker");
  const search = searchBox("搜索名称、分组或数据库");
  const list = div("mp-choose");
  function paint() {
    const query = search.value.trim().toLowerCase();
    list.replaceChildren();
    for (const a of available.filter(v =>
      [v.name, v.database, v.group, v.engine].join(" ").toLowerCase().includes(query)
    )) {
      const b = action(
        "",
        () => {
          p.close();
          add(a);
        },
        "ghost mp-pick"
      );
      b.append(
        icon("db"),
        div("mp-stack", clipped(a.name), clipped([caption(a), a.group].filter(Boolean).join(" · "), "mp-small")),
        text(a.production ? "生产" : "", "mp-production"),
        icon("plus")
      );
      list.append(b);
    }
    if (!list.childElementCount)
      list.append(
        div("mp-hint", available.length ? "没有符合条件的资产。" : "没有可添加的资产，请先在工作台保存数据库连接。")
      );
  }
  search.oninput = paint;
  p.body.append(search, list);
  p.footer.append(action("取消", p.close));
  paint();
  p.show();
  search.focus();
}

function selectTables(api, a, g, update) {
  const p = popup("选择可访问的表", "mp-selector");
  const search = searchBox("搜索表或视图，按 Enter 查询");
  const matches = div("mp-choices");
  const selected = new Map((g.tables || []).map(v => [key(v), v]));
  const picked = div("mp-choices"),
    count = text(""),
    pager = div("mp-pager");
  let epoch = 0;
  function sync() {
    save.disabled = !selected.size;
    count.textContent = "已选 " + selected.size + " / 256";
    picked.replaceChildren();
    for (const [k, t] of selected) {
      const b = glyph("close", "移除 " + t.schema + "." + t.name, () => {
        selected.delete(k);
        sync();
      });
      picked.append(div("mp-line", clipped(t.schema + "." + t.name), b));
    }
    for (const field of matches.querySelectorAll("input")) field.checked = selected.has(field.dataset.key);
    if (!selected.size) picked.append(el("p", "mp-small", "勾选后，客户端只能访问此处列出的表。"));
  }
  async function load(offset = 0) {
    const turn = ++epoch;
    p.message("");
    matches.replaceChildren(text("正在读取…", "mp-small"));
    pager.replaceChildren();
    try {
      const result = await api("/assets/" + a.id + "/tables", "POST", {
        fingerprint: a.fingerprint,
        scopes: g.scopes,
        search: search.value.trim(),
        offset,
      });
      if (turn !== epoch || !p.box.open) return;
      matches.replaceChildren();
      for (const { schema, name } of result.tables) {
        const item = { schema, name };
        const k = key(item);
        const row = check(schema + "." + name, selected.has(k), yes => {
          p.message("");
          if (yes && selected.size >= 256) p.message("最多可授权 256 张表。");
          else if (yes) selected.set(k, item);
          else selected.delete(k);
          sync();
        });
        row.querySelector("input").dataset.key = k;
        matches.append(row);
      }
      if (!result.tables.length) matches.append(text("没有符合条件的表。", "mp-small"));
      matches.scrollTop = 0;
      const prev = action("上一页", () => load(Math.max(0, offset - 60)), "ghost");
      const next = action("下一页", () => load(result.next), "ghost");
      prev.disabled = !offset;
      next.disabled = result.next == null;
      pager.append(prev, text("第 " + (offset / 60 + 1) + " 页", "mp-small"), next);
    } catch (e) {
      if (turn === epoch) {
        matches.replaceChildren();
        p.message(e.message);
      }
    }
  }
  const save = action(
    "确认选择",
    () => {
      delete g.allTables;
      g.tables = [...selected.values()];
      p.close();
      update();
    },
    "primary"
  );
  search.onkeydown = e => {
    if (e.key === "Enter") {
      e.preventDefault();
      void load();
    }
  };
  search.onsearch = () => {
    if (!search.value) void load();
  };
  p.body.append(
    div(
      "mp-line",
      search,
      action("搜索", () => load(), "", "search")
    ),
    div(
      "mp-columns",
      div("mp-col", el("strong", "", "表与视图"), matches, pager),
      div("mp-col", el("strong", "", count), picked)
    )
  );
  p.footer.append(action("取消", p.close), save);
  sync();
  p.show();
  search.focus();
  void load();
}

function preview(api, a, d) {
  const p = popup(d.name, "mp-preview");
  const content = el("pre", "mp-code", "正在读取…");
  content.tabIndex = 0;
  p.body.append(text("业务文档 · " + time(d.updatedAt) + " 更新", "mp-small"), content);
  p.footer.append(action("关闭", p.close));
  p.show();
  void api("/assets/" + a.id + "/preview", "POST", { fingerprint: a.fingerprint, id: d.id, revision: d.revision })
    .then(v => {
      content.textContent = v.content;
    })
    .catch(() => {
      content.textContent = "该版本已失效，请刷新后核对最新内容。";
    });
}

export function grantEditor({ api, a, g, cache, changed, confirm }) {
  const body = div("mp-grant-body");
  const options = div("mp-segments mp-modes");
  const detail = div("mp-hint"),
    database = div("mp-db"),
    docs = div("mp-docs");
  const title = el("strong", "", "业务文档");
  const count = text("", "mp-small");
  const invalid = invalidDocs(a, g);
  const list = div("mp-choice-list mp-doc-list");
  const stale = div("mp-note alert");
  const selected = d => g.documents.some(v => v.id === d.id && v.revision === d.revision);
  function updateCount() {
    count.textContent = "已选 " + a.documents.filter(selected).length + " / " + a.documents.length;
    const missing = invalidDocs(a, g);
    stale.hidden = !missing.length;
    if (!missing.length) return;
    const onlyInvalid = g.mode === "documents" && g.documents.length === missing.length;
    stale.replaceChildren(
      text(
        "有 " +
          missing.length +
          " 篇文档已失效。" +
          (onlyInvalid ? "请勾选有效文档，或移除此资产。" : "新版内容需重新勾选。")
      )
    );
    if (!onlyInvalid)
      stale.append(
        action("移除失效项", () => {
          g.documents = g.documents.filter(d => !missing.includes(d));
          updateCount();
          changed();
        })
      );
  }
  function documents(query = "") {
    list.replaceChildren();
    const shown = a.documents.filter(d => d.name.toLowerCase().includes(query.trim().toLowerCase()));
    for (const d of shown) {
      const outdated = invalid.some(v => v.id === d.id);
      const extra = text(
        outdated && !selected(d) ? "已更新，需重选" : time(d.updatedAt),
        "mp-small" + (outdated && !selected(d) ? " alert" : "")
      );
      const row = check(
        d.name,
        selected(d),
        on => {
          g.documents = g.documents.filter(v => v.id !== d.id);
          if (on) g.documents.push({ id: d.id, revision: d.revision });
          extra.textContent = !on && outdated ? "已更新，需重选" : time(d.updatedAt);
          extra.classList.toggle("alert", !on && outdated);
          updateCount();
          changed();
        },
        extra
      );
      list.append(
        div(
          "mp-line",
          row,
          action("预览", () => preview(api, a, d), "ghost mp-link")
        )
      );
    }
    if (!shown.length) list.append(div("mp-small", "没有匹配的业务文档。"));
    updateCount();
  }
  docs.append(div("mp-line", title, count));
  if (a.documents.length) {
    docs.append(div("mp-hint", "仅分享勾选的当前版本。文档更新后需要重新授权。"));
    if (a.documents.length > 6) {
      const filter = searchBox("搜索业务文档");
      filter.oninput = () => documents(filter.value);
      docs.append(filter);
    }
    documents();
    docs.append(list);
  } else docs.append(div("mp-hint", "此资产没有业务文档。可在工作台的「业务文档」中添加。"));
  if (invalid.length) docs.insertBefore(stale, docs.children[1]);
  function renderDatabase() {
    database.replaceChildren();
    if (g.mode === "documents") return;
    const block = div("mp-choice-list mp-scope-list");
    const access = div("mp-table-setting");
    const hint = text("", "mp-small");
    const label = el("strong", "", "允许访问的" + (a.engine === "postgres" ? " Schema" : "数据库"));
    const refresh = glyph("refresh", "重新读取" + scoped(a), () => load(true));
    database.append(div("mp-line", label, hint, refresh), block, access);
    const scopeCount = () => {
      hint.textContent = "已选 " + g.scopes.length;
    };
    function tables() {
      access.replaceChildren();
      if (!g.scopes.length) return;
      const select = action(
        g.tables?.length ? "修改选表" : "限定表",
        () =>
          selectTables(api, a, g, () => {
            changed();
            tables();
          }),
        "ghost mp-link"
      );
      const summary = !g.tables
        ? "包含范围内的全部表及新增表"
        : g.tables.length
          ? "仅 " + g.tables.length + " 张指定表"
          : "请选择允许访问的表";
      const row = div("mp-line", text(summary, "mp-small"), select);
      if (g.tables)
        row.append(
          action(
            "允许全部表",
            async () => {
              if (!(await confirm("将允许访问所选范围内的全部表和今后新增的表，确认扩大授权？"))) return;
              delete g.tables;
              g.allTables = true;
              changed();
              tables();
            },
            "ghost mp-link"
          )
        );
      access.append(row);
      if (g.tables?.length) access.append(div("mp-tags", ...g.tables.map(t => clipped(t.schema + "." + t.name))));
    }
    function draw(scopes, query = "") {
      block.replaceChildren();
      const all = [...new Set([...g.scopes, ...scopes])];
      for (const scope of all.filter(s => s.toLowerCase().includes(query.toLowerCase()))) {
        const missing = !scopes.includes(scope);
        const production = a.production || a.protectedScopes.includes(scope);
        const row = check(
          scope,
          g.scopes.includes(scope),
          yes => {
            if (yes) g.scopes.push(scope);
            else {
              g.scopes = g.scopes.filter(v => v !== scope);
              if (g.tables) g.tables = g.tables.filter(t => t.schema !== scope);
              if (!g.scopes.length) {
                delete g.allTables;
                g.tables = [];
              }
            }
            scopeCount();
            tables();
            changed();
            if (missing) row.remove();
          },
          missing ? text("已失效", "mp-small alert") : production ? text("生产", "mp-production") : null
        );
        block.append(row);
      }
      if (!block.childElementCount)
        block.append(div("mp-small", query ? "没有符合条件的范围。" : "当前账号没有可用范围。"));
      scopeCount();
      tables();
    }
    let filter, more;
    async function load(force) {
      const name = a.fingerprint;
      filter?.remove();
      more?.remove();
      refresh.hidden = false;
      refresh.disabled = true;
      scopeCount();
      if (force) cache.delete(name);
      if (!cache.has(name))
        cache.set(name, api("/assets/" + a.id + "/scopes", "POST", { fingerprint: a.fingerprint }));
      block.replaceChildren(text("正在验证只读账号并读取范围…", "mp-small"));
      try {
        const { scopes } = await cache.get(name);
        if (!database.contains(block)) return;
        if (scopes.length > 8) {
          filter = searchBox("搜索" + scoped(a));
          filter.oninput = () => draw(scopes, filter.value);
          block.before(filter);
        }
        draw(scopes);
      } catch (e) {
        cache.delete(name);
        block.replaceChildren(
          div("mp-hint alert", e.message),
          action("重试", () => load(true), "ghost mp-link")
        );
      } finally {
        refresh.disabled = false;
      }
    }
    if (g.scopes.length && !cache.has(a.fingerprint)) {
      // Opening a saved permission sheet should not connect to a production source.
      draw(g.scopes);
      more = action("读取全部可选范围", () => load(true), "ghost mp-link");
      refresh.before(more);
      refresh.hidden = true;
    } else void load(false);
  }
  function paintMode() {
    for (const b of options.children) b.setAttribute("aria-pressed", String(g.mode === b.dataset.mode));
    detail.textContent = modes[g.mode][1];
    detail.classList.toggle("alert", g.mode === "query");
    updateCount();
    renderDatabase();
  }
  for (const [mode, [name]] of Object.entries(modes)) {
    const button = action(name, () => {
      if (g.mode === mode) return;
      if (g.mode === "documents" && !g.scopes.length) {
        delete g.allTables;
        g.tables = [];
      }
      g.mode = mode;
      paintMode();
      changed();
    });
    if (a.masked && ["confirm", "query"].includes(mode)) {
      button.disabled = true;
      button.title = "启用按列名脱敏时不开放 SQL，请使用专用数据库视图。";
    }
    button.dataset.mode = mode;
    options.append(button);
  }
  body.append(options, detail, database, docs);
  paintMode();
  return body;
}
