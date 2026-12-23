// A compact projection of observed tool calls. No arguments, model text or result data.
const actions = new Map([
  ["session_info", ["了解数据", "检查会话"]],
  ["data_discover", ["了解数据", "查找相关表"]],
  ["catalog_search", ["了解数据", "搜索数据目录"]],
  ["catalog_overview", ["了解数据", "查看数据目录"]],
  ["object_describe", ["了解数据", "读取表结构"]],
  ["data_profile", ["了解数据", "检查字段分布"]],
  ["analysis_plan", ["确定分析口径", "整理指标和条件"]],
  ["query_explain", ["查询数据", "检查查询成本"]],
  ["query_execute", ["查询数据", "执行只读查询"]],
  ["result_read", ["处理结果", "读取已存结果"]],
  ["result_transform", ["处理结果", "整理数据"]],
  ["result_compute", ["处理结果", "计算指标"]],
  ["snapshot_list", ["处理结果", "查找结果快照"]],
  ["execute_code", ["处理结果", "运行分析计算"]],
  ["analysis_review", ["核对依据", "复核结论和引用"]],
  ["analysis_diagram", ["生成视图", "绘制分析图"]],
  ["erd_create", ["生成视图", "绘制关系图"]],
  ["presentation_publish", ["生成视图", "提交分析视图"]],
  ["skill_load", ["准备分析", "加载分析方法"]],
  ["ask_user", ["确认需求", "整理问题"]],
]);

function duration(ms) {
  if (ms < 1000) return Math.max(0, Math.round(ms)) + " ms";
  if (ms < 60_000) return (ms / 1000).toFixed(1) + " s";
  return Math.floor(ms / 60_000) + " 分 " + Math.floor(ms / 1000 % 60) + " 秒";
}

export function createTaskSteps(root, head, { now, inspect, restored }) {
  const doc = root.ownerDocument;
  const make = (tag, className, text) => {
    const node = doc.createElement(tag);
    node.className = className;
    if (text) node.textContent = text;
    return node;
  };
  const toggle = make("button", "step-toggle ghost");
  toggle.type = "button";
  toggle.hidden = true;
  head.append(toggle);
  const panel = make("div", "step-panel");
  const list = make("div", "step-list");
  const older = make("div", "step-earlier");
  older.hidden = true;
  list.append(older);
  panel.append(list);
  head.after(panel);
  panel.hidden = true;
  let count = 0, omitted = 0, ended = false, expanded = true, pausedLabel = "";
  const groups = [], pending = new Map(), visited = new Set();
  const reveal = (button, body, open) => {
    if (!open && body.contains(doc.activeElement)) button.focus({ preventScroll: true });
    button.setAttribute("aria-expanded", String(open));
    body.inert = !open;
    body.setAttribute("aria-hidden", String(!open));
    body.dataset.open = String(open);
  };
  toggle.onclick = () => { expanded = !expanded; reveal(toggle, panel, expanded); };
  function groupFor(label, at) {
    const last = groups.at(-1);
    if (last?.label === label) return last;
    const el = make("section", "step-group");
    const button = make("button", "step-branch");
    button.type = "button";
    const meta = make("span", "step-meta");
    const symbol = make("span", "step-mark");
    symbol.setAttribute("aria-hidden", "true");
    button.append(symbol, make("span", "step-name", label), meta);
    const branch = make("div", "step-children"), items = make("div", "step-items");
    branch.append(items);
    el.append(button, branch);
    const group = { label, at, el, button, meta, branch, items, active: 0, size: 0,
      errors: 0, missing: 0, open: undefined, lastAt: at, removed: 0 };
    button.onclick = () => {
      group.open = button.getAttribute("aria-expanded") !== "true";
      reveal(button, branch, group.open);
    };
    if (!restored || Math.abs(now() - at) < 1200) el.dataset.fresh = "";
    groups.push(group);
    list.append(el);
    return group;
  }
  function update(group) {
    const { el, active, size, errors, missing, meta, branch, button } = group;
    const state = active ? "active" : errors ? "error" : missing ? "unknown" : "ok";
    if (el.dataset.status !== state) el.dataset.status = state;
    const prefix = errors ? `${errors} 次异常` : missing ? `${missing} 次未确认` : "";
    const summary = active ? `${active} 项${pausedLabel || "进行中"}` : size > 1 ? `${size} 次调用` : "";
    const text = [summary, prefix, !active && !missing && duration(group.lastAt - group.at)].filter(Boolean).join(" · ");
    if (meta.textContent !== text) meta.textContent = text;
    const show = group.open ?? (active > 0 || errors > 0);
    if (branch.dataset.open !== String(show)) reveal(button, branch, show);
  }
  function prune() {
    // Keep the compact summary bounded. The full event log lives in the process disclosure.
    while (groups.length > 4) {
      const i = groups.findIndex(g => !g.active && !g.el.contains(doc.activeElement));
      if (i < 0) break;
      const [group] = groups.splice(i, 1);
      omitted += group.size;
      group.el.remove();
      older.hidden = false;
      older.textContent = `另有 ${omitted} 次调用，详见执行过程`;
    }
  }
  function start(data, at) {
    if (!data.call_id || visited.has(data.call_id)) return;
    visited.add(data.call_id);
    const [label, action] = actions.get(data.tool) || ["其他分析步骤", "执行工具"];
    const group = groupFor(label, at);
    const item = make("button", "step-call");
    item.type = "button";
    item.dataset.status = "active";
    item.title = "查看此步骤的执行详情";
    const meta = make("span", "step-meta");
    const id = data.call_id;
    item.onclick = () => inspect(id);
    item.append(make("span", "step-name", action), meta);
    group.items.append(item);
    group.active++;
    group.size++;
    pending.set(id, { group, item, meta, at });
    count++;
    if (count === 1) {
      panel.hidden = toggle.hidden = false;
      reveal(toggle, panel, expanded);
    }
    update(group);
    prune();
  }
  function finish(data, at, interrupted = false) {
    const call = pending.get(data.call_id);
    if (!call) return;
    pending.delete(data.call_id);
    const { group, item, meta } = call;
    const ms = Number.isFinite(data.duration_ms) ? Math.max(0, data.duration_ms) : Math.max(0, at - call.at);
    group.active--;
    group.lastAt = Math.max(group.lastAt, at);
    if (interrupted) group.missing++;
    else if (data.is_error) group.errors++;
    item.dataset.status = interrupted ? "unknown" : data.is_error ? "error" : "ok";
    meta.textContent = interrupted ? "未收到结果" : (data.is_error ? "失败" : "完成") + " · " + duration(ms);
    if (group.items.childElementCount > (group.removed ? 6 : 5)) {
      const old = [...group.items.children].find(n => n.dataset.status && n.dataset.status !== "active" && !n.contains(doc.activeElement));
      if (old) {
        old.remove();
        if (!group.removed++) group.items.prepend(make("div", "step-earlier", "更早的调用见执行过程"));
      }
    }
    update(group);
    prune();
  }
  return {
    observe(event) {
      if (ended) return;
      const data = event.data ?? {}, time = Date.parse(event.at);
      const at = Number.isFinite(time) ? time : now();
      if (event.type === "tool_started") start(data, at);
      if (event.type === "tool_finished") finish(data, at);
    },
    draw(state, finished) {
      if (!count || ended) return;
      if (finished || state === "waiting") {
        for (const id of pending.keys()) finish({ call_id: id }, now(), true);
      }
      const nextLabel = state === "running" ? "" : state === "cancelling" ? "取消中" : "待同步";
      if (nextLabel !== pausedLabel) {
        pausedLabel = nextLabel;
        for (const group of groups) if (group.active) update(group);
      }
      const text = pending.size > 1 && !pausedLabel ? `${pending.size} 项并行` : `${count} 次调用`;
      if (toggle.textContent !== text) toggle.textContent = text;
      const paused = state !== "running";
      if (panel.dataset.paused !== String(paused)) panel.dataset.paused = String(paused);
      for (const call of pending.values()) {
        const value = pausedLabel || duration(now() - call.at);
        if (call.meta.textContent !== value) call.meta.textContent = value;
      }
      if (finished) {
        ended = true;
        expanded = false;
        reveal(toggle, panel, false);
        visited.clear();
      }
    },
  };
}
