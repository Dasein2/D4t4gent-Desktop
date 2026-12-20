(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const invoke = (name, args) => window.__TAURI_INTERNALS__.invoke(name, args);
  const browse = Array.from(document.querySelectorAll("[data-browse]"));
  const fields = ["data", "exports", "cache"];
  let info, busy = false, finished = false;
  function status(text, kind = "") {
    $("detail").textContent = text;
    $("detail").className = kind;
  }
  function lock(value) {
    busy = value;
    $("fields").disabled = $("accept").disabled = $("reset").disabled = value || finished || !info;
    $("close").disabled = value;
  }
  function hint() {
    const notes = [];
    if (info.install && info.registered && $("program").value !== info.registered)
      notes.push("快捷方式将指向新位置，原程序目录会保留。");
    if ($("data").value !== info.active.data)
      notes.push("首次启动会把工作台数据复制到新空文件夹，原数据保留。");
    if ($("exports").value !== info.active.exports)
      notes.push("已导出的文件不会移动。");
    status(notes.join("") || (info.install ? "请为各项选择独立的文件夹。升级时会保留已有数据。" : "保存后，请从应用菜单选择「退出应用」，再重新打开。"));
  }
  function fill(program, storage) {
    for (const [key,value] of Object.entries({program,...storage})) {
      $(key).value = value;
      $(key).title = value;
    }
    hint();
    requestAnimationFrame(() => {
      for (const input of document.querySelectorAll("input")) input.scrollLeft = input.scrollWidth;
    });
  }
  function finish(message, kind) {
    finished = true;
    $("line").hidden = $("accept").hidden = $("reset").hidden = true;
    $("close").textContent = "关闭";
    lock(false);
    status(message, kind);
    $("close").focus();
  }
  window.installFailed = () => finish("安装未完成。请从托盘退出 D4t4gent，检查路径、权限和磁盘空间后重新运行安装包。","error");
  $("close").onclick = () => { if (!busy) void invoke("cancel_locations"); };
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && !busy) $("close").click();
    if (e.key === "F5" || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "r")) e.preventDefault();
  });
  $("fields").oninput = e => { e.target.title = e.target.value; hint(); };
  $("reset").onclick = () => fill(info.install ? info.defaultProgram : info.program,info.defaults);
  for (const button of browse) {
    button.onclick = async () => {
      if (busy || finished) return;
      const input = $(button.dataset.browse);
      lock(true);
      try {
        const path = await invoke("browse_location",{start:input.value});
        if (path) { input.title = input.value = path; input.scrollLeft = input.scrollWidth; hint(); }
      } catch (err) { status(String(err),"error"); }
      finally { lock(false); button.focus(); }
    };
  }
  const clean = value => info.platform === "macos"
    ? value.replace(/\/+$/, "") || (value.startsWith("/") ? "/" : "")
    : value.trim().replaceAll("/","\\").replace(/\\+$/,"");
  $("locations").onsubmit = async event => {
    event.preventDefault();
    if (busy || finished || !info) return;
    lock(true);
    const storage = Object.fromEntries(fields.map(k => [k,clean($(k).value)]));
    const target = clean($("program").value);
    status("正在检查文件夹…");
    try {
      await invoke("save_locations",{target,storage});
      if (info.install) {
        $("line").hidden = false;
        $("accept").textContent = "安装中…";
        status("正在安装本地工作台，请稍候。");
      } else {
        finish("位置已保存。请从应用菜单选择「退出应用」，重新打开后生效。","success");
      }
    } catch (err) {
      lock(false); status(String(err),"error");
      $("detail").scrollIntoView?.({block:"nearest"});
    }
  };
  invoke("location_info").then(value => {
    info = value;
    $("heading").textContent = info.install ? "安装 D4t4gent" : "存储位置";
    $("subtitle").textContent = info.install ? "选择安装和保存位置，或直接使用默认设置。" : "可直接输入路径，或浏览本机文件夹。";
    const mac = info.platform === "macos";
    $("version").textContent = (mac ? "macOS" : "Windows x64") + " · " + info.version;
    if (mac) $("cacheHint").textContent = "本地分析引擎的临时文件";
    $("accept").textContent = info.install ? "安装并打开" : "保存位置";
    if (!info.install) {
      $("program").readOnly = true;
      $("programHint").textContent = mac ? "退出后可在访达中移动应用" : "如需更改，请退出应用后重新运行安装包";
      document.querySelector('[data-browse="program"]').hidden = true;
    }
    fill(info.program,info.selected);
    lock(false);
  }).catch(err => finish(String(err),"error"));
})();
