/* Runs only in the packaged workbench. No token in URLs, browser storage or the DOM. */
(() => {
  "use strict";
  const token = window.__d4Launch;
  const child = window.__d4Window || "";
  const mac = window.__d4Platform === "macos";
  const version = window.__d4Version;
  let workspace, mcp;
  delete window.__d4Launch;
  delete window.__d4Window;
  delete window.__d4Platform;
  delete window.__d4Version;
  const $ = id => document.getElementById(id);
  const root = document.documentElement;
  root.dataset.desktopPlatform = mac ? "macos" : "windows";
  const headers = () => ({ authorization: "Bearer " + token });
  const path = {
    close: "M6 6l12 12M18 6 6 18", minimize: "M5 12h14", maximize: "M5 5h14v14H5Z",
    restore: "M8 8V5h11v11h-3M5 8h11v11H5Z", more: "M4 6h16M4 12h16M4 18h16",
    macMenu: "M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 0 1 19 0ZM7.5 12h.2M12 12h.2M16.5 12h.2",
    next: "M4 12h16m-6-6 6 6-6 6", back: "M20 12H4m6-6-6 6 6 6", check: "m4 12 5 5L20 6",
    quit: "M12 3v9M6.5 5.6a9 9 0 1 0 11 0",
    folder: "M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 10h18",
    database: "M4 6c0-5 16-5 16 0S4 11 4 6v12c0 5 16 5 16 0V6M4 12c0 5 16 5 16 0",
    model: "M3 7h18M3 17h18M8 4v6m8 4v6",
    shield: "M12 3 4 6v6c0 4 4 8 8 9 4-1 8-5 8-9V6ZM8.5 12l2.5 2.5 4.5-5",
    plug: "m14 6 4-4m0 8 4-4M8 12l5-7 6 6-7 5M5 11l8 8m-6-6-3 3a3 3 0 0 0 4 4l3-3m-7 3-2 2",
    steps: "M4 5h16v14H4ZM9 5v14m3-9h5m-5 4h3",
    down: "m6 9 6 6 6-6", copy: "M9 9h11v11H9ZM5 15H4V4h11v1",
  };
  const icon = name => `<svg class="d-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${path[name]}"/></svg>`;
  const action = name => fetch((child && ["minimize","maximize","drag","close"].includes(name)
    ? "/desktop/windows/" + child + "/" : "/desktop/window/") + name, { method: "POST", headers: headers(), keepalive: true })
    .catch(() => toast("本地服务已暂停，请重新打开应用。"));
  const prefKey = /^data-agent-(?:desktop-|theme$|context-collapsed$|assets-collapsed$|asset-groups-|rail-widths$|model-prefs|pinned-)/;
  const prefs = token ? fetch("/desktop/preferences", { headers: headers() }).then(r => {
    if (!r.ok) throw Error("unauthorized");
    return r.json();
  }).catch(() => null) : Promise.resolve(null);
  let previous = "", writing = Promise.resolve(), timer;
  function persist() {
    const values = {};
    for (const k of Object.keys(localStorage)) if (prefKey.test(k)) values[k] = localStorage.getItem(k);
    const body = JSON.stringify(values);
    if (body === previous) return writing;
    previous = body;
    writing = writing.then(async () => {
      const res = await fetch("/desktop/preferences", {
        method: "PUT", headers: { ...headers(), "content-type": "application/json" }, body, keepalive: true,
      });
      if (!res.ok) throw Error();
    }).catch(() => { previous = ""; toast("设置暂时无法保存，请检查本机可用空间。"); });
    return writing;
  }
  function toast(message, saved = false) {
    clearTimeout(timer);
    $("dToast")?.remove();
    // A modal makes the rest of the page inert, regardless of z-index.
    const host = document.activeElement?.closest("dialog:modal") || [...document.querySelectorAll("dialog:modal")].at(-1) || document.body;
    const item = document.createElement("div");
    item.id = "dToast";
    item.setAttribute("role", "status");
    host.append(item);
    item.textContent = message;
    const scheduleDismiss = () => {
      clearTimeout(timer);
      timer = setTimeout(() => item.remove(), saved ? 6500 : 3600);
    };
    if (saved) {
      const open = document.createElement("button");
      open.type = "button";
      open.innerHTML = icon("folder") + "打开文件夹";
      open.onclick = async () => {
        item.remove();
        const response = await action("open-exports");
        if (response && !response.ok) toast("无法打开导出目录，请在「存储位置」中查看。");
      };
      item.append(open);
      item.onmouseenter = open.onfocus = () => clearTimeout(timer);
      item.onmouseleave = open.onblur = () => {
        if (item.isConnected && !item.matches(":hover, :focus-within")) scheduleDismiss();
      };
    }
    scheduleDismiss();
  }
  window.addEventListener("d4-export-failed", () => toast("未能导出文件，请检查「存储位置」里的导出目录和磁盘空间。"));
  window.addEventListener("d4-export-saved", () => toast("✓ 文件已保存", true));
  function ask(kind, message, value) {
    return new Promise(resolve => {
      const input = kind === "prompt", alert = kind === "alert";
      const danger = /^删除|^放弃|^将用|^退出应用/.test(message);
      const box = document.createElement("dialog");
      const label = input ? "输入内容" : alert ? "提示" : message.startsWith("删除") ? "确认删除" : "请确认";
      box.className = "d-ask";
      box.setAttribute("aria-label", label);
      box.innerHTML = `<form method="dialog"><h2>${label}</h2><p></p>
        ${input ? '<input autocomplete="off" maxlength="1000" />' : ""}
        <footer>${alert ? "" : '<button value="cancel" class="ghost" type="button">取消</button>'}
        <button value="ok" class="primary${danger ? " destructive" : ""}">${message.startsWith("删除") ? "删除" : alert ? "知道了" : "确定"}</button></footer></form>`;
      box.querySelector("p").textContent = message;
      const field = box.querySelector("input");
      if (field) { field.value = value ?? ""; field.setAttribute("aria-label",message); }
      const cancel = box.querySelector('[value="cancel"]');
      if (cancel) cancel.onclick = () => box.close("cancel");
      box.onclose = () => {
        resolve(input ? (box.returnValue === "ok" ? field.value : null) : box.returnValue === "ok");
        box.remove();
      };
      document.body.append(box); box.showModal();
      if (field) { field.focus(); field.select(); }
      else if (danger) cancel?.focus();
      else box.querySelector('[value="ok"]').focus();
    });
  }
  window.alert = message => void ask("alert", String(message));
  const confirm = message => ask("confirm", message);
  const prompt = (message, value) => ask("prompt", message, value);

  // A chip can wrap to either edge as the window or a sidebar changes width.
  // Keep its menu inside the clipping chat pane without moving focus or the chip.
  function fitModelMenus() {
    const chat = $("chat"), composer = $("composer");
    const menus = [$("modelPopover"), $("thinkingPopover")];
    if (!window.ResizeObserver) return;
    const observer = new ResizeObserver(() => {
      for (const menu of menus) {
        if (menu.hidden || getComputedStyle(menu).position !== "absolute") continue;
        const bounds = chat.getBoundingClientRect();
        const anchor = menu.parentElement.getBoundingClientRect();
        const gap = 10;
        menu.style.setProperty("--menu-width", Math.max(0, bounds.width - 2 * gap) + "px");
        menu.style.setProperty("--menu-height", Math.max(0, anchor.top - bounds.top - 2 * gap) + "px");
        const width = menu.getBoundingClientRect().width;
        const target = menu.id === "thinkingPopover" ? anchor.right - width : anchor.left;
        const left = Math.max(bounds.left + gap, Math.min(target, bounds.right - gap - width));
        menu.style.setProperty("--menu-left", (left - anchor.left) + "px");
      }
    });
    // A hidden menu becoming visible also triggers this observer before paint.
    for (const el of [chat, composer, ...menus, ...$("analysisSettings").children]) observer.observe(el);
  }

  function windowFrame(ctx) {
    const head = document.querySelector("body > header");
    const buttons = document.createElement("div");
    buttons.className = "d-controls";
    const control = (id, title, symbol) => `<button type="button" class="ghost" id="${id}" aria-label="${title}" title="${title}">${icon(symbol)}</button>`;
    buttons.innerHTML = control("dMenu","应用菜单",mac ? "macMenu" : "more");
    if (!mac) buttons.insertAdjacentHTML("beforeend", control("dMin","最小化","minimize")
      + control("dMax","最大化","maximize") + control("dClose",child ? "关闭此窗口" : "收起到系统托盘","close"));
    head.append(buttons);
    $("btnCommands").textContent = mac ? "⌘ K" : "Ctrl K";
    $("btnCommands").title = mac ? "命令面板 ⌘ K" : "命令面板 Ctrl + K";
    const menu = document.createElement("div");
    menu.id = "dMenuList"; menu.hidden = true;
    menu.innerHTML = `<div class="d-version">D4t4gent <span></span></div>
      <button id="dGuide">${icon("steps")}设置向导</button>
      <button id="dMcp">${icon("plug")}MCP 服务</button>
      <button id="dLocations">${icon("folder")}存储位置</button>
      <button id="dTray">${icon("down")}${mac ? "隐藏工作台" : "收起到托盘"}</button>
      <button id="dQuit">${icon("quit")}退出应用</button>`;
    menu.querySelector(".d-version span").textContent = (mac ? "macOS" : "Windows") + (version ? " · " + version : "");
    head.append(menu);
    $("dMenu").setAttribute("aria-controls",menu.id);
    function toggle(open) {
      menu.hidden = !open;
      $("dMenu").setAttribute("aria-expanded",String(open));
      if (open) menu.querySelector("button:not([hidden])")?.focus();
    }
    toggle(false);
    $("dMenu").onclick = () => toggle(menu.hidden);
    document.addEventListener("pointerdown", e => {
      if (!menu.hidden && !menu.contains(e.target) && !$("dMenu").contains(e.target)) toggle(false);
    }, true);
    document.addEventListener("keydown", e => {
      if (e.key === "Escape" && !menu.hidden) { e.preventDefault(); toggle(false); $("dMenu").focus(); }
      if (e.key === "F5" || ((e.ctrlKey || e.metaKey) && ["r","p","u"].includes(e.key.toLowerCase()))) e.preventDefault();
    });
    menu.addEventListener("focusout", e => { if (e.relatedTarget && !menu.contains(e.relatedTarget) && e.relatedTarget !== $("dMenu")) toggle(false); });
    menu.addEventListener("click",() => toggle(false));
    $("dTray").onclick = () => action("hide");
    if (child) {
      $("dTray").hidden = $("dQuit").hidden = true;
      window.addEventListener("d4-request-close", requestClose);
    }
    if (mac) window.addEventListener("d4-close-tab", () => {
      if (document.querySelector("dialog[open],#dSetup,.db-popup")) return;
      if (workspace) workspace.closeActive();
      else void requestClose();
    });
    $("dGuide").onclick = () => void setup(ctx);
    $("dMcp").onclick = () => openMcp();
    $("dLocations").onclick = () => action("locations");
    let checkingQuit = false;
    $("dQuit").onclick = async () => {
      if (checkingQuit) return;
      checkingQuit = true;
      try {
        await workspace?.flushDraftState();
        if (ctx.state.taskId) {
          if (mac) await action("restore");
          if (!await confirm("退出应用将停止正在进行的分析。仍要退出吗？")) return;
        }
        await persist(); await action("quit");
      } finally { checkingQuit = false; }
    };
    if (mac && !child) window.addEventListener("d4-request-quit", e => {
      e.preventDefault();
      $("dQuit").click();
    });
    if (mac) return; // AppKit owns the title bar, traffic lights, dragging and full screen.
    $("dMin").onclick = () => action("minimize");
    $("dMax").onclick = () => action("maximize");
    $("dClose").onclick = requestClose;
    const dragTarget = el => !el.closest("button,a,input,#dMenuList,dialog");
    head.addEventListener("mousedown", e => {
      if (e.button === 0 && dragTarget(e.target) && e.detail === 1) { e.preventDefault(); void action("drag"); }
    });
    head.addEventListener("dblclick", e => { if (dragTarget(e.target)) void action("maximize"); });
    function resize() {
      const max = Math.abs(outerWidth - screen.availWidth) < 20 && Math.abs(outerHeight - screen.availHeight) < 20;
      if ($("dMax").dataset.full === String(max)) return;
      $("dMax").dataset.full = String(max);
      $("dMax").title = max ? "还原" : "最大化";
      $("dMax").setAttribute("aria-label",$("dMax").title);
      $("dMax").innerHTML = icon(max ? "restore" : "maximize");
    }
    window.addEventListener("resize",resize); resize();
  }

  let checkingClose = false;
  async function requestClose() {
    if (!child) return action("hide");
    if (checkingClose) return;
    checkingClose = true;
    try {
      if (workspace?.dirty() && !await confirm("放弃此窗口尚未保存的 SQL 草稿并关闭窗口？")) return;
      await action("close");
    } finally { checkingClose = false; }
  }

  function editMenu() {
    let active;
    const panel = document.createElement("div");
    panel.className = "d-edit-menu"; panel.hidden = true;
    for (const [id,label] of [["cut","剪切"],["copy","复制"],["paste","粘贴"],["selectAll","全选"]]) {
      const b = document.createElement("button");
      b.type = "button"; b.textContent = label; b.dataset.edit = id;
      b.onmousedown = e => e.preventDefault();
      b.onclick = async () => {
        panel.hidden = true;
        const target = active;
        target.focus({preventScroll:true});
        try {
          if (id === "paste") {
            const text = await navigator.clipboard.readText();
            if (document.activeElement === target) document.execCommand("insertText",false,text);
          } else document.execCommand(id);
        } catch { toast("请使用键盘快捷键操作剪贴板。"); }
      };
      panel.append(b);
    }
    document.addEventListener("contextmenu", e => {
      e.preventDefault(); panel.hidden = true;
      if (e.defaultPrevented && e.target.closest(".asset-menu")) return;
      active = e.target.closest("input,textarea,[contenteditable=true]");
      if (!active || active.disabled) return;
      (active.closest("dialog") ?? document.body).append(panel);
      for (const b of panel.children) {
        const select = b.dataset.edit === "selectAll", paste = b.dataset.edit === "paste";
        b.disabled = (!select && !paste && (active.type === "password" || active.selectionStart === active.selectionEnd)) ||
          (active.readOnly && ["cut","paste"].includes(b.dataset.edit));
      }
      panel.hidden = false;
      panel.style.left = Math.max(4, Math.min(e.clientX, innerWidth - panel.offsetWidth - 8)) + "px";
      panel.style.top = Math.max(4, Math.min(e.clientY, innerHeight - panel.offsetHeight - 8)) + "px";
    });
    document.addEventListener("pointerdown", e => {if (!panel.contains(e.target)) panel.hidden = true;}, true);
    document.addEventListener("keydown", () => panel.hidden = true);
    window.addEventListener("blur", () => panel.hidden = true);
  }

  // Keep generated storage IDs in the editor. Prefer the configured channel name
  // or the service host in the workbench, including after a fresh app launch.
  function providerLabel(id, providers, model) {
    if (!id) return "";
    const channel = providers?.find(p => p.id === id);
    let name = channel?.name;
    if (!name && model?.provider === id && model.base_url) {
      try { name = new URL(model.base_url).hostname; } catch { /* handle incomplete profiles */ }
    }
    if (["localhost", "127.0.0.1", "[::1]"].includes(name)) return "本地模型";
    return name || (/^desktop-[\da-f]{8}$/.test(id) ? "" : id);
  }
  const doneKey = "data-agent-desktop-intro-v1";
  async function setup(ctx) {
    if ($("dSetup")) return;
    const layer = document.createElement("section");
    layer.id = "dSetup";
    layer.setAttribute("aria-label","首次设置");
    root.classList.add("d-setting");
    $("dGuide").hidden = true;
    const main = document.querySelector("body > main");
    main.inert = true;
    layer.innerHTML = `<div class="d-wizard">
      <aside>
        <h2>设置你的工作台</h2>
        <nav aria-label="配置步骤">
          <button id="dStepModel">${icon("model")}<span>分析模型<small>选择模型服务</small></span>${icon("check")}</button>
          <button id="dStepDb">${icon("database")}<span>数据库连接<small>添加第一个数据源</small></span>${icon("check")}</button>
        </nav>
        <div class="d-note">${icon("shield")}<div><strong>保存在此电脑</strong><p>数据库凭据和模型密钥在本机加密保存。使用云端模型时，问题、表结构和部分查询结果可能发给模型服务商。</p></div></div>
      </aside>
      <article id="dPanel"></article>
    </div>`;
    document.body.append(layer);
    const panel = $("dPanel");
    let catalog, active, profiles = [], busy = false, step = -1;
    const draft = { url: "", key: "", model: "", mode: "key", api: "openai-completions" };
    const setBusy = value => {
      busy = value;
      const form = $("dForm");
      if (form) form.querySelector("fieldset").disabled = value;
      for (const b of layer.querySelectorAll("nav button, footer button")) b.disabled = value;
    };
    const note = (text, tone) => {
      const el = $("dStatus");
      if (el) { el.textContent = text; el.dataset.tone = tone || ""; }
    };
    const fail = e => note(e.message?.slice(0,280) || "无法保存，请检查配置。","error");
    const finish = async () => {
      if (busy) return;
      draft.key = "";
      localStorage.setItem(doneKey,"done");
      layer.remove(); root.classList.remove("d-setting"); main.inert = false;
      $("dGuide").hidden = false;
      $("goal").focus();
      await persist();
    };
    const mark = () => {
      for (const [i,id,ready,description] of [
        [0,"dStepModel",active?.ready,active?.ready ? active.modelId : "选择模型服务"],
        [1,"dStepDb",profiles.length || ctx.state.sessionReady,profiles[0]?.name || (ctx.state.sessionReady ? "已连接" : "添加第一个数据源")],
      ]) {
        const b = $(id);
        b.setAttribute("aria-current", i === step ? "step" : "false");
        b.classList.toggle("done",Boolean(ready));
        b.querySelector("small").textContent = description;
        b.querySelector("small").title = description;
      }
    };
    function rememberDraft() {
      if (!$("dForm")) return;
      Object.assign(draft, {url:$("dUrl").value, key:$("dKey").value, model:$("dModel").value, api:$("dApi").value});
    }
    function go(index) {
      if (busy || !layer.isConnected) return;
      rememberDraft(); step = index; mark();
      panel.dataset.step = String(step);
      if (step === 1) drawDatabases(); else drawModel();
      if ($("dHeading")) $("dHeading").focus({preventScroll:true});
    }
    const foot = (back, label) => `<footer><button class="ghost" id="dBack">${back ? icon("back") + "上一步" : "稍后设置"}</button>
      <button class="primary" id="dNext">${label}${icon("next")}</button></footer>`;
    function drawDatabases() {
      panel.innerHTML = `<h2 id="dHeading" tabindex="-1">连接数据库</h2>
        <p>选择类型，用这台电脑能访问的地址连接。也支持 SSH 跳板机。</p>
        <div id="dEngines"></div>
        <p id="dStatus" role="status"></p>${foot(true,"进入工作台")}`;
      for (const [id, label, port] of [["mysql","MySQL",3306],["postgres","PostgreSQL",5432],["doris","Apache Doris",9030],["starrocks","StarRocks",9030]]) {
        const b = document.createElement("button");
        b.innerHTML = `<img src="/brand/${id}.svg" width="26" height="26" alt=""><b>${label}</b><span>默认端口 ${port}</span>${icon("next")}`;
        b.onclick = () => {
          ctx.openConnectionEditor();
          const dlg = $("connectionDialog");
          dlg.querySelector('.cx-engines [data-engine="'+id+'"]').ondblclick();
          dlg.addEventListener("close", () => {
            profiles = ctx.state.profiles;
            if (ctx.state.sessionReady) void finish();
            else if (layer.isConnected) {
              mark();
              if (profiles.length) note("已保存连接，可以进入工作台。","ok");
              b.focus();
            }
          }, {once:true});
        };
        $("dEngines").append(b);
      }
      $("dBack").onclick = () => go(0);
      $("dNext").onclick = finish;
      note(profiles.length ? "已有 " + profiles.length + " 个连接，进入工作台即可选择。" : "也可以稍后在「数据库资产」中添加连接。");
    }
    function drawModel() {
      if (active?.ready) {
        panel.innerHTML = `<h2 id="dHeading" tabindex="-1">分析模型已设置</h2>
          <p>新建分析会话时将使用下方模型。你可以在工作台里切换模型。</p>
          <div class="d-current">${icon("check")}<strong></strong><span></span></div>
          <button class="ghost" id="dEdit">管理模型渠道</button>
          <p id="dStatus" role="status"></p>${foot(false,"下一步")}`;
        panel.querySelector(".d-current strong").textContent=active.modelId;
        panel.querySelector(".d-current span").textContent=providerLabel(active.provider,catalog.providers,ctx.state.model);
        $("dEdit").onclick = editModels;
        $("dBack").textContent = "返回工作台"; $("dBack").onclick=finish;
        $("dNext").onclick = () => go(1);
        return;
      }
      panel.innerHTML = `<h2 id="dHeading" tabindex="-1">配置分析模型</h2>
        <p>使用自己的 API 密钥，或连接已在本机运行的模型服务。</p>
        <form id="dForm" novalidate><fieldset>
          <div class="d-mode"><button type="button" id="dRemote">API 服务</button><button type="button" id="dLocal">本地 / 无需密钥</button></div>
          <div class="d-field"><label for="dApi">接口协议</label><select id="dApi"></select></div>
          <div class="d-field"><label for="dUrl">服务地址</label><input id="dUrl" autocomplete="off" spellcheck="false" placeholder="https://api.example.com/v1"></div>
          <div class="d-field" id="dKeyRow"><label for="dKey">API 密钥</label><input type="password" id="dKey" autocomplete="new-password" placeholder="输入 API Key"></div>
          <div class="d-field"><label for="dModel">模型 ID</label><div class="d-id">
            <input id="dModel" autocomplete="off" spellcheck="false" placeholder="输入模型 ID 或从接口获取">
            <button type="button" id="dDiscover">获取模型</button></div></div>
          <div id="dOptions" hidden></div>
          <div class="d-test"><button class="ghost" type="button" id="dTest">测试连接</button>
            <button class="ghost" type="button" id="dEdit">完整模型设置</button></div>
          <p id="dStatus" role="status" aria-live="polite"></p>
        </fieldset></form>${foot(false,"保存并继续")}`;
      for (const item of catalog.api_options) {
        if (item.selectable !== false) $("dApi").append(new Option(item.label,item.id));
      }
      $("dApi").value = draft.api; $("dUrl").value = draft.url; $("dKey").value = draft.key; $("dModel").value = draft.model;
      const modes = {key: $("dRemote"), none:$("dLocal")};
      function mode(id) {
        if (id !== draft.mode) {
          $("dUrl").value = id === "none" ? "http://127.0.0.1:11434/v1" : "";
          $("dKey").value = ""; $("dModel").value = "";
          $("dOptions").hidden = true; note("");
        }
        draft.mode=id;
        for (const [k,btn] of Object.entries(modes)) btn.setAttribute("aria-pressed",String(k===id));
        $("dKeyRow").hidden = id==="none";
      }
      mode(draft.mode);
      for (const [k,b] of Object.entries(modes)) b.onclick = () => mode(k);
      $("dEdit").onclick = editModels;
      $("dForm").oninput = () => {note(""); $("dOptions").hidden=true;};
      $("dForm").onsubmit=e=>{e.preventDefault(); void run("save");};
      $("dBack").onclick=()=>go(1);
      $("dNext").onclick=()=>run("save");
      $("dTest").onclick=()=>run("test");
      $("dDiscover").onclick=()=>run("discover");
    }
    function invalid(id, reason) {
      $(id).focus(); throw new Error(reason);
    }
    async function run(type) {
      if (busy) return;
      rememberDraft();
      try {
        let url;
        try { url = new URL(draft.url.trim()); } catch { invalid("dUrl","请填写完整的服务地址，包含 http:// 或 https://。"); }
        if (!["http:","https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash)
          invalid("dUrl","请输入不含密钥、查询参数或片段的 HTTP(S) 地址。");
        if (draft.mode==="key" && !draft.key.trim()) invalid("dKey","请填写 API 密钥，或切换到「本地 / 无需密钥」。");
        if (draft.mode==="key" && url.protocol==="http:" && !["localhost","127.0.0.1","[::1]"].includes(url.hostname))
          invalid("dUrl","向其他电脑发送密钥请使用 HTTPS。");
        const modelId = draft.model.trim();
        if (type!=="discover" && !modelId) invalid("dModel","请填写模型 ID，或从服务接口获取。");
        const id = "desktop-" + crypto.randomUUID().slice(0,8);
        const body = { name:url.hostname.slice(0,120), api:draft.api, baseUrl:draft.url.trim().replace(/\/+$/,""),
          authMode:draft.mode, models:[{ id: modelId || "discovery-placeholder" }] };
        if (draft.mode==="key") body.apiKey = draft.key.trim();
        const base = "/v1/model/providers/" + id;
        setBusy(true);
        if (type==="save") {
          note("正在加密保存…");
          catalog = await ctx.api(base, {method:"PUT",body:{...body,selectModel:modelId,selectThinkingLevel:"off"}});
          active = catalog.active;
          draft.key = ""; $("dKey").value="";
          await ctx.loadModel();
          setBusy(false); go(1);
        } else if (type==="test") {
          note("正在发送最小测试请求…");
          const res = await ctx.api(base+"/test",{method:"POST",body:{config:body,modelId}});
          note(res.ok ? "测试通过 · " + res.latency_ms + " ms" : res.error || "测试失败，请检查接口。",res.ok ? "ok":"error");
        } else {
          note("正在获取可用模型…");
          const res = await ctx.api(base+"/discover",{method:"POST",body});
          const options = $("dOptions");
          options.replaceChildren();
          for (const item of res.models) {
            const button = document.createElement("button");
            button.type="button"; button.textContent=item.id;
            button.onclick=()=>{ $("dModel").value=item.id;options.hidden=true;note("");$("dModel").focus(); };
            options.append(button);
          }
          options.hidden=!res.models.length;
          note(res.models.length ? "请选择要使用的模型。" : "接口未返回模型，请手动填写模型 ID。");
        }
      } catch(error) {fail(error);}
      finally {if(layer.isConnected) setBusy(false);}
    }
    function editModels() {
      if (busy) return;
      $("tabModel").click();
      $("system").addEventListener("close", async () => {
        try {
          catalog = await ctx.api("/v1/model/providers");
          active=catalog.active;
          if (active?.ready && layer.isConnected) go(1);
        } catch(error) {fail(error);}
      },{once:true});
    }
    $("dStepModel").onclick = ()=>go(0);
    $("dStepDb").onclick = ()=>go(1);
    try {
      setBusy(true);
      const intro = await ctx.api("/desktop/intro");
      if (intro.empty) catalog = { api_options:intro.api_options, active:{ready:false} };
      else [catalog, profiles] = await Promise.all([ctx.api("/v1/model/providers"),ctx.api("/v1/profiles").then(r=>r.personal)]);
      active = catalog.active;
      setBusy(false); go(0);
    } catch(error) {
      setBusy(false);
      panel.innerHTML = `<h2>暂时无法读取本机配置</h2><p id="dStatus"></p>${foot(false,"重新加载")}`;
      layer.querySelector("nav").hidden=true;
      fail(error); $("dBack").onclick=finish; $("dNext").onclick=()=>location.reload();
    }
  }

  async function start(ctx) {
    const values = await prefs;
    if (!values) {
      document.body.insertAdjacentHTML("beforeend",'<main class="d-disconnected"><h2>请从 D4t4gent 桌面应用打开工作台</h2><p>本机服务只接受当前应用的连接。</p></main>');
      return false;
    }
    for (const [k,v] of Object.entries(values)) if (prefKey.test(k)) localStorage.setItem(k,v);
    const appearance = mac && window.matchMedia?.("(prefers-color-scheme: dark)");
    const applyTheme = () => {
      const saved = localStorage.getItem("data-agent-theme");
      root.classList.toggle("dark", saved ? saved === "dark" : !!appearance?.matches);
    };
    applyTheme();
    if (appearance) appearance.addEventListener("change", applyTheme);
    windowFrame(ctx);
    if (!mac) editMenu();
    fitModelMenus();
    document.title = "D4t4gent";
    // Only write on preference changes, never on a background polling timer.
    const set = Storage.prototype.setItem, remove = Storage.prototype.removeItem;
    for (const [op,method] of [["setItem",set],["removeItem",remove]]) {
      Storage.prototype[op]=function(key,...args) {
        const result = method.call(this,key,...args);
        if (this===localStorage && prefKey.test(key)) void persist();
        return result;
      };
    }
    if (!child && localStorage.getItem(doneKey)!=="done") await setup(ctx);
    if (ctx.openSession) {
      const { createWorkspace } = await import("/desktop-workspace.js");
      workspace = createWorkspace(ctx, { toast, confirm, child, mac, requestClose });
      mcp = import("/desktop-mcp.js").then(({ createMcp }) => createMcp(ctx, { confirm, headers, child }));
      void mcp.catch(() => toast("MCP 设置加载失败，请重新打开桌面应用。"));
      if (ctx.state.sessionId && ctx.state.session) workspace.analysis(ctx.state.session);
      if (child) void workspace.restore(child);
    }
    root.classList.add("d-ready");
    return true;
  }
  const openMcp = id => { void mcp?.then(p => p.open(id)).catch(() => toast("无法打开 MCP 设置。")); };
  window.d4Desktop = Object.freeze({headers, start, confirm, prompt, toast, providerLabel, openMcp, mac, get workspace() { return workspace; }});
})();
