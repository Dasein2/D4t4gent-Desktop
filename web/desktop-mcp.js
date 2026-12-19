import {
  el,
  div,
  text,
  action,
  glyph,
  icon,
  clipped,
  switcher,
  time,
  warn,
  popup,
  openConfig,
  openHelp,
} from "./desktop-mcp-components.js";
import { caption, chooseAsset, newGrant, grantEditor, modes, grantIssue, invalidDocs } from "./desktop-mcp-grants.js";

const root = "/v1/desktop/mcp";
const actions = {
  create: "创建客户端",
  update: "修改授权",
  delete: "删除客户端",
  rotate: "重置密钥",
  config: "读取配置",
  start: "开启服务",
  stop: "停用服务",
  enable: "启用客户端",
  disable: "停用客户端",
  connect: "建立连接",
  list_assets: "列出资产",
  search_tables: "查找表",
  describe_table: "查看结构",
  execute_query: "查询数据",
  explain_query: "估算成本",
  list_documents: "列出文档",
  read_document: "读取文档",
};
const statuses = {
  OK: "成功",
  APPROVED: "已确认",
  DENIED: "无权限",
  DECLINED: "已拒绝",
  EXPIRED: "确认超时",
  CANCELLED: "已取消",
  RATE_LIMIT: "请求过多",
  BUSY: "繁忙",
  TIMEOUT: "查询超时",
  LIMIT: "超出上限",
  SQL_REJECTED: "已拦截",
  READONLY: "未通过只读验证",
  COST: "成本过高",
  UNAVAILABLE: "不可用",
};
const expired = c => c.expiresAt && Date.parse(c.expiresAt) <= Date.now();
const stateLabel = c => (!c.enabled ? "已停用" : expired(c) ? "已过期" : c.connected ? "已连接" : "已启用");

export function createMcp({ api: fetchApi }, { confirm, headers, child }) {
  const api = (path = "", method = "GET", body) => fetchApi(root + path, { method, body });
  const scoped = (path, method = "POST", body = {}) => api(path, method, { ...body, revision: data.revision });
  const cache = new Map();
  const box = el("dialog", "mp mp-manager");
  box.setAttribute("aria-label", "MCP 服务");
  const service = div("mp-service");
  const rail = div("mp-rail"),
    content = div("mp-main");
  const status = div("mp-message");
  status.hidden = true;
  status.setAttribute("role", "status");
  const message = (v, ok) => warn(status, v, ok);
  const refresh = glyph("refresh", "刷新授权与连接状态", async () => {
    if (await leave()) await reload();
  });
  const bar = div(
    "mp-bar",
    icon("plug"),
    el("h2", "", "MCP 服务"),
    text("本机 STDIO", "mp-small mp-local"),
    service,
    refresh,
    glyph("help", "接入说明", openHelp),
    glyph("close", "关闭 MCP 设置", close)
  );
  box.append(bar, status, div("mp-layout", rail, content));
  document.body.append(box);
  let data,
    selected = "",
    draft,
    original,
    sheet = "grants",
    expanded = "",
    source,
    saving = false,
    dirty = false;
  let currentPanel,
    activeRequest,
    pendingCount = 0,
    externalRevision,
    reconnectTimer;
  const alert = action("", () => void approvals(), "mp-pending", "shield");
  alert.hidden = true;
  alert.setAttribute("aria-live", "polite");
  document.body.append(alert);

  function setPending(count) {
    pendingCount = count;
    alert.hidden = count === 0 || !!activeRequest;
    alert.replaceChildren(icon("shield"), text(count + " 条 MCP 请求待确认"), icon("arrow"));
    if (box.open && alert.parentElement !== box) box.insertBefore(alert, status);
    if (!box.open && alert.parentElement !== document.body) document.body.append(alert);
    if (box.open && sheet === "log") void showActivity();
  }

  function updateConnections(info) {
    if (!data || data.revision !== info.revision) return;
    if (data.listening !== info.listening) {
      data.listening = info.listening;
      renderService();
    }
    for (const c of data.clients) {
      c.connected = info.connected[c.id] || 0;
      const row = rail.querySelector('[data-client-id="' + c.id + '"]');
      if (!row) continue;
      const label = row.querySelector(".mp-small");
      if (!label.classList.contains("alert")) label.textContent = stateLabel(c) + " · " + c.grants.length + " 项资产";
      row.querySelector(".mp-dot").className = dotClass(c);
      if (original?.id === c.id) {
        original.connected = c.connected;
        const current = content.querySelector(".mp-client-state .mp-small");
        if (current) current.textContent = stateLabel(c);
      }
    }
  }
  async function subscribe() {
    if (child) return;
    const ctrl = new AbortController();
    source = ctrl;
    try {
      const response = await fetch(root + "/events", { headers: headers(), signal: ctrl.signal });
      if (!response.ok) return;
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += value;
        const parts = buffer.split("\n\n");
        buffer = parts.pop();
        for (const part of parts) {
          if (!part.startsWith("data: ")) continue;
          const info = JSON.parse(part.slice(6));
          if (activeRequest?.requestId && !info.pending.includes(activeRequest.requestId)) activeRequest.close();
          setPending(info.pending.length);
          updateConnections(info);
          externalRevision = info.revision;
          if (box.open && data && externalRevision !== data.revision && !saving)
            message("其他窗口已修改授权。请刷新后再操作。");
        }
      }
    } catch {
      /* The native host may be exiting. */
    } finally {
      if (!ctrl.signal.aborted) reconnectTimer = setTimeout(subscribe, 6000);
    }
  }
  window.addEventListener("pagehide", () => {
    clearTimeout(reconnectTimer);
    source?.abort();
  });
  void subscribe();

  async function leave() {
    return !saving && (!dirty || (await confirm("放弃尚未保存的 MCP 授权更改？")));
  }
  async function close() {
    if (await leave()) box.close();
  }
  box.oncancel = e => {
    e.preventDefault();
    void close();
  };
  box.onclose = () => {
    cache.clear();
    currentPanel = draft = data = original = undefined;
    dirty = false;
    selected = "";
    sheet = "grants";
    content.replaceChildren();
    rail.replaceChildren();
    setPending(pendingCount);
    document.getElementById("dMenu")?.focus();
  };

  async function mutate(fn, after) {
    if (saving) return;
    saving = true;
    box.setAttribute("aria-busy", "true");
    message("");
    try {
      const result = await fn();
      if (!box.open) return;
      data = result;
      after(result);
    } catch (err) {
      message(
        err.code === "INVALID_INPUT" && err.message.startsWith("[")
          ? "请检查客户端名称、有效期和授权范围。"
          : err.message
      );
    } finally {
      saving = false;
      box.removeAttribute("aria-busy");
    }
  }

  function renderService() {
    const running = data.enabled && data.listening;
    const label = !data.enabled ? "服务已关闭" : running ? "服务运行中" : "启动失败";
    const toggle = switcher("MCP 服务", running, async () => {
      if (saving) return;
      if (running && !(await confirm("停用 MCP 服务将断开所有客户端，并取消待处理的请求。授权设置会保留。"))) return;
      await mutate(
        () => scoped("/service", "PUT", { enabled: !running }),
        () => {
          renderService();
          renderRail();
          if (sheet === "log") void showActivity();
          else if (!draft) empty();
          else if (sheet === "grants") syncFoot();
        }
      );
    });
    toggle.id = "mpService";
    service.replaceChildren(text(label, "mp-small " + (running ? "good" : "")), toggle);
  }

  function dotClass(c) {
    return "mp-dot " + (!c.enabled || expired(c) ? "" : c.connected && data.listening ? "live" : "enabled");
  }

  function renderRail() {
    const list = div("mp-clients");
    const add = action(
      "新建客户端",
      async () => {
        if (await leave()) select("");
      },
      "",
      "plus"
    );
    add.id = "mpNew";
    for (const c of data.clients) {
      const b = action(
        "",
        async () => {
          if (await leave()) select(c.id);
        },
        "ghost mp-client"
      );
      b.dataset.clientId = c.id;
      const label = c.grants.some(g => grantIssue(g, data.assets)) ? "授权待核对" : stateLabel(c);
      b.setAttribute("aria-pressed", String(c.id === selected && sheet !== "log"));
      b.append(
        icon("screen"),
        div(
          "mp-stack",
          clipped(c.name),
          text(label + " · " + c.grants.length + " 项资产", "mp-small" + (label === "授权待核对" ? " alert" : ""))
        ),
        text("", dotClass(c))
      );
      list.append(b);
    }
    if (!data.clients.length) list.append(div("mp-small mp-rail-note", "还没有客户端"));
    const logs = action(
      "调用记录",
      async () => {
        if (!(await leave())) return;
        dirty = false;
        draft = original = undefined;
        selected = "";
        sheet = "log";
        message("");
        renderRail();
        void showActivity();
      },
      "ghost mp-log-tab",
      "clock"
    );
    logs.setAttribute("aria-pressed", String(sheet === "log"));
    rail.replaceChildren(add, list, logs);
    list.querySelector("[aria-pressed=true]")?.scrollIntoView({ block: "nearest" });
  }

  function empty() {
    const add = action("新建客户端", () => select(""), "primary", "plus");
    const art = div("mp-art", icon("screen"), text(""), icon("plug"), text(""), icon("db"));
    content.replaceChildren(
      div(
        "mp-empty",
        art,
        el("h3", "", "让 AI 工具使用工作台资产"),
        el("p", "", "为每个客户端单独选择表和业务文档。", el("br"), "数据库凭据只留在桌面端。"),
        div("mp-line", add, action("接入说明", openHelp, "ghost"))
      )
    );
  }

  function select(id, focusAsset) {
    original = data.clients.find(c => c.id === id);
    selected = original?.id || "";
    draft = original
      ? structuredClone(original)
      : {
          name: "",
          enabled: true,
          expiresAt: null,
          maxRows: 100,
          timeoutSeconds: 20,
          callsPerMinute: 30,
          grants: [],
        };
    for (const prop of ["id", "updatedAt", "connected"]) delete draft[prop];
    sheet = "grants";
    dirty = false;
    message("");
    expanded = focusAsset || draft.grants[0]?.profileId || "";
    if (focusAsset && !draft.grants.some(g => g.profileId === focusAsset)) {
      const asset = data.assets.find(a => a.id === focusAsset);
      if (asset) {
        draft.grants.unshift(newGrant(asset));
        dirty = true;
      }
    }
    renderRail();
    renderClient();
    if (!original) document.getElementById("mpClientName").focus();
  }

  function mark() {
    dirty = true;
    message("");
    syncFoot();
  }
  function syncFoot() {
    if (!draft) return;
    const button = box.querySelector("#mpSave");
    if (button) button.disabled = !!original && !dirty;
    const summary = box.querySelector("#mpSummary");
    if (summary) {
      const total = draft.grants.reduce((n, g) => {
        const a = data.assets.find(v => v.id === g.profileId && v.fingerprint === g.fingerprint);
        return (
          n +
          (a ? g.documents.filter(d => a.documents.some(v => d.id === v.id && d.revision === v.revision)).length : 0)
        );
      }, 0);
      summary.textContent =
        draft.grants.length + " 项资产 · " + total + " 篇文档" + (!data.enabled ? " · 服务已关闭" : "");
    }
  }
  function addGrant(a) {
    draft.grants.unshift(newGrant(a));
    expanded = a.id;
    mark();
    renderClient();
  }

  function renderGrants(main) {
    const remaining = data.assets.filter(a => !draft.grants.some(g => g.profileId === a.id));
    const add = action("添加资产", () => chooseAsset(remaining, addGrant), "mp-add-asset", "plus");
    add.disabled = !remaining.length;
    main.append(div("mp-section", el("h3", "", "可访问的资产"), add));
    if (!draft.grants.length) {
      const emptyState = div(
        "mp-blank",
        icon("db"),
        el("strong", "", data.assets.length ? "尚未授权资产" : "还没有已保存的数据库连接"),
        el(
          "p",
          "",
          data.assets.length
            ? "添加资产后，分别设置查表、查询和文档权限。"
            : "请先在工作台保存连接，再为客户端分配权限。"
        )
      );
      if (remaining.length)
        emptyState.append(action("选择资产", () => chooseAsset(remaining, addGrant), "ghost mp-link"));
      main.append(emptyState);
    }
    for (const g of draft.grants) {
      const a = data.assets.find(v => v.id === g.profileId);
      const stale = !a || a.fingerprint !== g.fingerprint;
      const card = div("mp-asset");
      const name = a?.name || "已删除的连接";
      const open = g.profileId === expanded;
      const title = action(
        "",
        () => {
          expanded = open ? "" : g.profileId;
          renderClient(true);
        },
        "ghost mp-asset-toggle"
      );
      title.dataset.profileId = g.profileId;
      title.setAttribute("aria-expanded", String(open));
      title.append(
        icon("db"),
        clipped(name, "mp-name"),
        a ? clipped(caption(a), "mp-small mp-target") : "",
        text(
          grantIssue(g, data.assets) || modes[g.mode][0],
          "mp-grant-status" + (grantIssue(g, data.assets) ? " alert" : "")
        ),
        icon("arrow")
      );
      const remove = glyph("close", "移除授权 " + name, () => {
        draft.grants = draft.grants.filter(v => v !== g);
        if (open) expanded = draft.grants[0]?.profileId || "";
        mark();
        renderClient(true);
      });
      card.append(div("mp-asset-head", title, remove));
      if (open && stale) {
        const note = div(
          "mp-note alert",
          text(a ? "连接信息已改变，旧授权已暂停。请重新选择范围和文档。" : "此资产已删除，请移除该项授权。")
        );
        if (a)
          note.append(
            action("重新选择", () => {
              draft.grants = draft.grants.filter(v => v !== g);
              addGrant(a);
            })
          );
        card.append(note);
      } else if (open)
        card.append(
          grantEditor({
            api,
            a,
            g,
            cache,
            confirm,
            changed() {
              mark();
              const state = title.querySelector(".mp-grant-status");
              state.textContent = grantIssue(g, data.assets) || modes[g.mode][0];
              state.classList.toggle("alert", !!grantIssue(g, data.assets));
            },
          })
        );
      main.append(card);
    }
  }

  function renderLimits(main) {
    main.append(
      el("h3", "", "用量与有效期"),
      div("mp-hint", "每个客户端独立计数。数据库和工作台中更低的限制仍然生效。")
    );
    const rows = div("mp-settings");
    for (const [prop, label, min, max, unit] of [
      ["maxRows", "单次返回行数", 1, 1000, "行"],
      ["timeoutSeconds", "查询超时", 3, 60, "秒"],
      ["callsPerMinute", "每分钟工具调用", 1, 120, "次"],
    ]) {
      const field = el("input");
      field.type = "number";
      field.min = min;
      field.max = max;
      field.value = draft[prop];
      field.required = true;
      field.name = prop;
      field.oninput = () => {
        draft[prop] = field.valueAsNumber;
        mark();
      };
      rows.append(el("label", "mp-setting", text(label), text(min + " – " + max + " " + unit, "mp-small"), field));
    }
    const until = el("input");
    until.type = "datetime-local";
    until.name = "expiresAt";
    if (draft.expiresAt) {
      const date = new Date(draft.expiresAt);
      until.value = new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    }
    until.oninput = () => {
      draft.expiresAt = until.value ? new Date(until.value).toISOString() : null;
      mark();
    };
    rows.append(el("label", "mp-setting", text("到期时间"), text("本地时间，留空长期有效", "mp-small"), until));
    main.append(rows);
    if (!original) return;
    const url = "/clients/" + original.id;
    main.append(
      el("h3", "", "客户端管理"),
      div(
        "mp-manage",
        div("mp-stack", text("重置密钥"), text("立即断开旧连接，之后需要重新复制接入配置。", "mp-small")),
        action(
          "重置密钥",
          async () => {
            if (!(await leave()) || !(await confirm("重置密钥会断开该客户端的所有连接，旧配置将永久失效。继续吗？")))
              return;
            await mutate(
              () => scoped(url + "/rotate"),
              () => {
                select(selected);
                openConfig(original, scoped, data.enabled);
              }
            );
          },
          "",
          "key"
        )
      ),
      div(
        "mp-manage",
        div("mp-stack", text("删除客户端"), text("撤销全部权限并作废密钥，工作台资产和文档会保留。", "mp-small")),
        action(
          "删除客户端",
          async () => {
            if (!(await confirm("删除「" + original.name + "」？此客户端的所有授权和密钥将立即失效。"))) return;
            await mutate(
              () => scoped(url, "DELETE"),
              () => {
                home();
                message("已删除客户端。", true);
              }
            );
          },
          "danger mp-remove",
          "trash"
        )
      )
    );
  }

  function renderClient(keep = false) {
    const scroll = keep ? content.querySelector(".mp-scroll")?.scrollTop || 0 : 0;
    const head = div("mp-client-top");
    const name = el("input");
    name.id = "mpClientName";
    name.placeholder = "客户端名称，例如 Codex";
    name.maxLength = 60;
    name.setAttribute("aria-label", "客户端名称");
    name.autocomplete = "off";
    name.value = draft.name;
    name.oninput = () => {
      draft.name = name.value;
      mark();
    };
    if (original) {
      const title = el("h3", "mp-clamp", original.name);
      title.title = original.name;
      const edit = glyph("edit", "重命名客户端", () => {
        title.replaceWith(name);
        edit.remove();
        name.focus();
        name.select();
      });
      if (draft.name !== original.name) head.append(name);
      else head.append(title, edit);
      const toggle = switcher("此客户端", original.enabled && !expired(original), async () => {
        if (!(await leave())) return;
        const enable = !original.enabled || expired(original);
        if (enable && expired(original)) {
          sheet = "limits";
          renderClient();
          message("请先更新到期时间并保存。");
          return;
        }
        await mutate(
          () => scoped("/clients/" + selected + (enable ? "/enable" : "/disable")),
          () => select(selected)
        );
      });
      head.append(
        div("mp-client-state", text(stateLabel(original), "mp-small"), toggle),
        action("接入配置", () => openConfig(original, scoped, data.enabled), "", "copy")
      );
    } else head.append(el("strong", "", "新建客户端"), name);
    const tabs = div("mp-tabs");
    for (const [key, label] of [
      ["grants", "资产权限"],
      ["limits", "访问限制"],
    ]) {
      const b = action(
        label,
        () => {
          if (key === sheet) return;
          sheet = key;
          renderClient();
          content.querySelector(".mp-tabs [aria-pressed=true]").focus({ preventScroll: true });
        },
        "ghost"
      );
      b.setAttribute("aria-pressed", String(sheet === key));
      tabs.append(b);
    }
    const main = div("mp-scroll");
    if (sheet === "grants") renderGrants(main);
    else renderLimits(main);
    const summary = text("", "mp-small");
    summary.id = "mpSummary";
    const save = action(original ? "保存更改" : "创建客户端", saveClient, "primary");
    save.id = "mpSave";
    const cancel = action("取消", async () => {
      if (!(await leave())) return;
      if (original) select(original.id);
      else home();
    });
    content.replaceChildren(head, tabs, main, div("mp-foot", summary, cancel, save));
    syncFoot();
    main.scrollTop = scroll;
  }

  async function saveClient() {
    if (saving) return;
    if (!draft.name.trim() || /[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(draft.name)) {
      message("请填写有效的客户端名称。");
      document.getElementById("mpClientName")?.focus();
      return;
    }
    if (
      !Number.isInteger(draft.maxRows) ||
      draft.maxRows < 1 ||
      draft.maxRows > 1000 ||
      !Number.isInteger(draft.timeoutSeconds) ||
      draft.timeoutSeconds < 3 ||
      draft.timeoutSeconds > 60 ||
      !Number.isInteger(draft.callsPerMinute) ||
      draft.callsPerMinute < 1 ||
      draft.callsPerMinute > 120 ||
      expired(draft)
    ) {
      sheet = "limits";
      renderClient();
      message("请检查用量限制和到期时间。");
      return;
    }
    const client = structuredClone(draft);
    if (!client.grants.length && client.enabled) {
      sheet = "grants";
      renderClient();
      message("请至少添加一项资产。若要暂停访问，可直接停用此客户端。");
      return;
    }
    for (const g of client.grants) {
      const a = data.assets.find(v => v.id === g.profileId);
      const problem = reason => {
        expanded = g.profileId;
        sheet = "grants";
        renderClient();
        content.querySelector('[aria-expanded="true"]')?.scrollIntoView({ block: "nearest" });
        message((a?.name || "资产") + " · " + reason);
      };
      if (!a || a.fingerprint !== g.fingerprint) return problem("连接已变更，请重新选择或移除。");
      g.documents = g.documents.filter(d => a.documents.some(v => d.id === v.id && d.revision === v.revision));
      if (g.mode === "documents") {
        if (!g.documents.length) return problem("请选择至少一篇业务文档。");
        g.scopes = [];
        delete g.tables;
        delete g.allTables;
      } else {
        if (!g.scopes.length || g.scopes.length > 128) return problem("请选择 1 至 128 个数据库或 Schema。");
        if (!g.allTables && !g.tables?.length) return problem("请至少选择一张表，或明确允许全部表。");
      }
      if (g.documents.length > 100) return problem("最多可授权 100 篇文档。");
    }
    const immediate = client.grants.filter(g => g.mode === "query");
    if (
      immediate.length &&
      !(await confirm(
        "「" +
          client.name +
          "」将能直接查询 " +
          immediate.length +
          " 项资产，无需逐条确认。请核对所选表和文档，确认允许向该工具返回数据？"
      ))
    )
      return;
    const creating = !original;
    await mutate(
      () => scoped("/clients" + (creating ? "" : "/" + selected), creating ? "POST" : "PUT", { client }),
      result => {
        select(result.id || selected);
        message(
          creating
            ? data.enabled
              ? "已创建客户端。请复制接入配置。"
              : "客户端已创建。开启上方 MCP 服务后即可接入。"
            : "授权已更新。请在客户端重新连接。",
          true
        );
        if (creating && data.enabled) openConfig(original, scoped, true);
      }
    );
  }

  function home(preferred) {
    dirty = false;
    sheet = "grants";
    selected = "";
    message("");
    if (data.clients.length) select(data.clients.find(c => c.id === preferred)?.id || data.clients[0].id);
    else {
      draft = original = undefined;
      renderRail();
      empty();
    }
  }

  async function reload(id) {
    const preferred = selected;
    await mutate(
      () => api(),
      () => {
        cache.clear();
        renderService();
        setPending(data.pending.length);
        if (!id) {
          home(preferred);
          return;
        }
        if (!data.assets.some(a => a.id === id)) {
          home();
          message("此连接已变化，请刷新资产列表。");
          return;
        }
        const asset = data.assets.find(a => a.id === id);
        const client = data.clients.find(c => c.grants.some(g => g.profileId === id));
        if (!data.clients.length || (client && data.clients.length === 1)) {
          select(client?.id, id);
          return;
        }
        home();
        const p = popup("选择要授权的客户端");
        p.body.append(el("p", "mp-hint", "为「" + asset.name + "」设置 MCP 权限。"));
        const list = div("mp-choose");
        for (const c of data.clients) {
          const g = c.grants.find(v => v.profileId === id);
          const label = !g
            ? "尚未授权"
            : grantIssue(g, data.assets) ||
              modes[g.mode][0] + " · " + (g.documents.length - invalidDocs(asset, g).length) + " 篇文档";
          const button = action(
            "",
            () => {
              p.close();
              select(c.id, id);
            },
            "ghost mp-pick"
          );
          button.append(
            icon("screen"),
            div("mp-stack", clipped(c.name), text(label, "mp-small")),
            text(stateLabel(c), "mp-small")
          );
          list.append(button);
        }
        p.body.append(list);
        p.footer.append(
          action(
            "新建客户端",
            () => {
              p.close();
              select("", id);
            },
            "primary",
            "plus"
          )
        );
        p.show();
      }
    );
  }

  async function showActivity() {
    const request = (currentPanel = {});
    try {
      const v = await api("/activity");
      if (sheet !== "log" || request !== currentPanel || !box.open) return;
      const top = div(
        "mp-client-top",
        el("h3", "", "调用记录"),
        text("最近 300 条", "mp-small"),
        action("刷新记录", showActivity, "ghost", "refresh")
      );
      const main = div("mp-scroll mp-activity");
      if (v.auditFailed) main.append(div("mp-note alert", "调用记录保存失败，请检查工作台数据目录。"));
      if (v.pending.length)
        main.append(action("查看 " + v.pending.length + " 条待确认请求", approvals, "primary", "shield"));
      for (const r of v.running)
        main.append(
          div(
            "mp-line",
            clipped([r.client, r.asset, actions[r.action]].filter(Boolean).join(" · ")),
            action("取消请求", async () => {
              try {
                await api("/requests/" + r.id, "POST", { decision: "cancel" });
              } catch (e) {
                message(e.message);
              }
              await showActivity();
            })
          )
        );
      if (!v.recent.length) main.append(div("mp-blank", icon("clock"), text("还没有调用记录")));
      else {
        const table = el("table", "mp-history");
        table.append(
          el(
            "thead",
            "",
            el("tr", "", ...["时间", "客户端 / 资产", "操作", "状态", "耗时"].map(h => el("th", "", h)))
          )
        );
        const tbody = el("tbody");
        for (const r of v.recent) {
          const when = el("time", "mp-small", time(r.at));
          when.dateTime = r.at;
          when.title = new Date(r.at).toLocaleString();
          const who = div("mp-stack", clipped(r.client), r.asset && clipped(r.asset, "mp-small"));
          const title =
            r.documentId &&
            data.assets
              .find(a => a.id === r.assetId)
              ?.documents.find(d => d.id === r.documentId && d.revision === r.documentRevision)?.name;
          const op = div(
            "mp-stack",
            text(actions[r.action] || "其他"),
            r.rows != null && text(r.rows + " 行", "mp-small"),
            title && clipped(title, "mp-small")
          );
          const result = text(statuses[r.status] || "失败", ["OK", "APPROVED"].includes(r.status) ? "good" : "alert");
          tbody.append(
            el(
              "tr",
              "",
              ...[when, who, op, result, text(r.durationMs == null ? "—" : r.durationMs + " ms", "mp-small")].map(
                val => el("td", "", val)
              )
            )
          );
        }
        table.append(tbody);
        main.append(table);
      }
      const y = content.querySelector(".mp-activity")?.scrollTop || 0;
      content.replaceChildren(top, main, div("mp-foot", text("不记录 SQL、结果行或文档正文。", "mp-small")));
      main.scrollTop = y;
    } catch (err) {
      message(err.message);
    }
  }

  async function approvals() {
    if (activeRequest) return;
    const p = (activeRequest = popup("MCP 请求确认", "mp-review"));
    p.show();
    setPending(pendingCount);
    let timer,
      sending = false;
    p.box.addEventListener("close", () => {
      clearInterval(timer);
      activeRequest = null;
      setPending(pendingCount);
    });
    async function load() {
      clearInterval(timer);
      try {
        const { pending } = await api("/activity");
        if (!p.box.open) return;
        setPending(pending.length);
        if (!pending.length) {
          p.close();
          return;
        }
        const item = pending[0];
        p.requestId = item.id;
        const ttl = text("", "mp-small");
        async function decide(decision) {
          if (sending) return;
          sending = true;
          try {
            await api("/requests/" + item.id, "POST", { decision });
            // A second approval always requires explicitly opening the next request.
            p.close();
          } catch (e) {
            if (p.box.open) p.message(e.message);
          } finally {
            sending = false;
          }
        }
        const deny = action("拒绝", () => decide("deny"));
        const allow = action("仅允许本次", () => decide("approve"), "primary");
        const code = el("pre", "mp-code", item.sql);
        code.tabIndex = 0;
        p.body.replaceChildren(
          div(
            "mp-note",
            icon("shield"),
            text(
              "「" +
                item.client +
                "」请求" +
                (item.limit
                  ? "读取「" + item.asset + "」的数据，最多返回 " + item.limit + " 行。"
                  : "估算「" + item.asset + "」的查询成本。")
            )
          ),
          code,
          el("p", "mp-hint", "确认后，结果会交给该客户端，可能被发送至它使用的模型。")
        );
        p.footer.replaceChildren(ttl, deny, allow);
        deny.focus({ preventScroll: true });
        const tick = () => {
          const left = Math.ceil((item.expires - Date.now()) / 1000);
          if (left <= 0) {
            allow.disabled = true;
            p.close();
            return;
          }
          ttl.textContent = (pending.length > 1 ? "共 " + pending.length + " 条 · " : "") + left + " 秒后自动拒绝";
        };
        timer = setInterval(tick, 500);
        tick();
      } catch (err) {
        p.message(err.message);
      }
    }
    await load();
  }

  async function open(id) {
    if (box.open) return;
    message("");
    service.replaceChildren();
    content.replaceChildren(div("mp-empty", text("正在读取授权…", "mp-small")));
    box.showModal();
    setPending(pendingCount);
    await reload(id);
    if (!data)
      content.replaceChildren(
        div(
          "mp-empty",
          text("无法读取本机授权，请检查工作台服务。"),
          action("重试", () => reload(id))
        )
      );
  }
  return { open };
}
