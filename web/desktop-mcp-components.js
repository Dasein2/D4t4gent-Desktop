// All names, document bodies, returned errors and SQL are text nodes. Only fixed icon paths
// and structural markup are defined here.
const paths = {
  plug: "m14 6 4-4m0 8 4-4m-14 6 5-7 6 6-7 5M5 11l8 8m-6-6-3 3a3 3 0 0 0 4 4l3-3m-7 3-2 2",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v5l3 2",
  plus: "M5 12h14M12 5v14",
  close: "M6 6l12 12M18 6 6 18",
  db: "M4 6c0-5 16-5 16 0S4 11 4 6v12c0 5 16 5 16 0V6M4 12c0 5 16 5 16 0",
  key: "M10 12a5 5 0 1 1-5-5 5 5 0 0 1 5 5Zm0 0h12m-2 0v4m-4-4v3",
  shield: "M12 3 4 6v6c0 4 4 8 8 9 4-1 8-5 8-9V6ZM8.5 12l2.5 2.5 4.5-5",
  copy: "M9 9h11v11H9ZM5 15H4V4h11v1",
  arrow: "m6 9 6 6 6-6",
  ok: "m5 12 4.5 4.5L19 7",
  refresh: "M20 6v5h-5M4 18v-5h5M5 9a7.5 7.5 0 0 1 14.5 1M19 15a7.5 7.5 0 0 1-14.5-1",
  screen: "M3 4h18v12H3ZM8 20h8m-4-4v4",
  doc: "M5 3h9l5 5v13H5ZM14 3v5h5M9 12h6m-6 4h5",
  help: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M9 9a3 3 0 1 1 4 3c-1 .5-1 1-1 2m0 3h.01",
  trash: "M4 6h16M9 6V3h6v3m3 0-1 14H7L6 6m4 4v6m4-6v6",
  edit: "M14 6l4 4M4 20l1-5L16 4a2.8 2.8 0 0 1 4 4L9 19l-5 1Z",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6",
};

export function el(tag, cls, ...children) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  for (const child of children) if (child != null && child !== false) node.append(child);
  return node;
}
export const div = (cls, ...children) => el("div", cls, ...children);
export const text = (value, cls = "") => el("span", cls, value);
export function icon(name) {
  const box = text("", "mp-icon");
  box.setAttribute("aria-hidden", "true");
  box.innerHTML = '<svg viewBox="0 0 24 24"><path d="' + paths[name] + '"/></svg>';
  return box;
}
export function action(label, callback, cls = "", glyph) {
  const b = el("button", cls, glyph && icon(glyph), label);
  b.type = "button";
  b.onclick = callback;
  return b;
}
export function glyph(name, label, run) {
  const b = action("", run, "ghost mp-glyph", name);
  b.title = label;
  b.setAttribute("aria-label", label);
  return b;
}
export function clipped(value, cls = "") {
  const node = text(value, "mp-clamp " + cls);
  node.title = value;
  return node;
}
export function check(value, checked, fn, extra) {
  const field = el("input");
  field.type = "checkbox";
  field.checked = checked;
  field.onchange = () => fn(field.checked);
  return el("label", "mp-check", field, clipped(value), extra);
}
export function switcher(label, on, run) {
  const b = action("", run, "mp-switch");
  b.setAttribute("role", "switch");
  b.setAttribute("aria-checked", String(on));
  b.setAttribute("aria-label", label);
  b.title = (on ? "停用" : "启用") + label;
  return b;
}
export const time = iso =>
  new Date(iso).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
export function warn(node, value, ok = false) {
  node.textContent = value;
  node.className = ok ? "mp-message good" : "mp-message";
  node.hidden = !value;
}
export function popup(title, cls = "") {
  const box = el("dialog", "mp mp-popup " + cls);
  box.setAttribute("aria-label", title);
  const body = div("mp-popup-body");
  const status = div("mp-message");
  status.setAttribute("role", "status");
  status.hidden = true;
  const footer = div("mp-buttons");
  const close = () => box.close();
  box.append(div("mp-bar", el("h2", "", title), glyph("close", "关闭", close)), body, status, footer);
  box.onclose = () => box.remove();
  document.body.append(box);
  return { box, body, footer, close, show: () => box.showModal(), message: (v, ok) => warn(status, v, ok) };
}

export function openHelp() {
  const panel = popup("连接其他 AI 工具");
  const steps = [
    [
      "保存数据库连接",
      "在工作台的「数据库资产」中添加连接。查询需要能通过只读验证的账号。敏感数据请用数据库权限或专门的视图限制。",
    ],
    [
      "为每个工具新建客户端",
      "分别选择资产、查询权限和文档。授权某个库的全部表会包含今后新增的表。只授权指定表可进一步缩小范围。",
    ],
    [
      "开启 MCP 服务并复制配置",
      "把配置添加到对应工具的本机 MCP 设置，保存后重新连接。隐藏主窗口后仍可使用，退出应用后服务关闭。",
    ],
    [
      "核对访问记录",
      "逐次确认的请求需在 45 秒内批准。更改授权后请重新连接客户端。若配置泄露，请在访问限制中立即重置密钥。",
    ],
  ];
  steps.forEach(([title, help], i) =>
    panel.body.append(div("mp-step", text(i + 1), div("", el("strong", "", title), el("p", "", help))))
  );
  panel.body.append(
    div(
      "mp-note",
      icon("shield"),
      text("服务通过本机 STDIO 接入。客户端可能把读取的内容发送到它使用的模型，请仅授权可信工具。")
    )
  );
  panel.footer.append(action("知道了", panel.close, "primary"));
  panel.show();
}

export function openConfig(client, request, enabled) {
  const panel = popup("接入配置 · " + client.name, "mp-config");
  const choices = div("mp-segments");
  const note = el("p", "mp-hint");
  const code = el("pre", "mp-code");
  const formats = {
    codex: ["Codex", "添加到本机 .codex/config.toml，保存后重启 MCP 连接。"],
    json: ["通用 JSON", "适用于 Claude Desktop、Cursor 等。已有 mcpServers 时，仅合并其中的客户端项。"],
    vscode: ["VS Code", "添加到用户级 MCP 配置 mcp.json，已有 servers 时请合并客户端项。"],
  };
  let current = "codex",
    visible = false,
    config;
  function paint() {
    for (const button of choices.children)
      button.setAttribute("aria-pressed", String(button.dataset.format === current));
    note.textContent = formats[current][1];
    code.textContent = config
      ? visible
        ? config[current]
        : config[current].replace(/d4v1\.[\w.-]+/g, "••••••••••••••••")
      : "正在读取配置…";
    reveal.textContent = visible ? "隐藏密钥" : "显示密钥";
  }
  for (const [id, [title]] of Object.entries(formats)) {
    const button = action(title, () => {
      current = id;
      visible = false;
      panel.message("");
      paint();
    });
    button.dataset.format = id;
    choices.append(button);
  }
  const reveal = action(
    "",
    () => {
      visible = !visible;
      paint();
    },
    "ghost"
  );
  const copy = action(
    "复制完整配置",
    async () => {
      try {
        await navigator.clipboard.writeText(config[current]);
        panel.message("已复制含密钥的配置，请粘贴到本机设置。", true);
      } catch {
        visible = true;
        paint();
        const range = document.createRange();
        range.selectNodeContents(code);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        panel.message(window.d4Desktop?.mac ? "已选中完整配置，请按 ⌘C 复制。" : "已选中完整配置，请按 Ctrl+C 复制。");
      }
    },
    "primary",
    "copy"
  );
  code.tabIndex = 0;
  copy.disabled = reveal.disabled = true;
  panel.body.append(
    choices,
    note,
    code,
    div("mp-note", icon("shield"), text("复制内容包含此客户端的专用密钥。不要粘贴到聊天、项目仓库或共享配置中。"))
  );
  if (client.expiresAt && Date.parse(client.expiresAt) <= Date.now()) {
    panel.body.append(el("p", "mp-hint", "客户端已过期，请先在「访问限制」更新到期时间。"));
  } else if (!enabled || !client.enabled)
    panel.body.append(el("p", "mp-hint", "当前服务或客户端已停用，请启用后再连接。"));
  panel.footer.append(reveal, copy);
  paint();
  panel.show();
  const hide = () => {
    visible = false;
    paint();
  };
  window.addEventListener("blur", hide);
  panel.box.addEventListener("close", () => {
    window.removeEventListener("blur", hide);
    config = undefined;
    code.textContent = "";
  });
  void request("/clients/" + client.id + "/config", "POST")
    .then(value => {
      if (!panel.box.open) return;
      config = value;
      copy.disabled = reveal.disabled = false;
      paint();
    })
    .catch(e => panel.message(e.message));
}
