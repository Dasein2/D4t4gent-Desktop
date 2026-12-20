const invoke = action => window.__TAURI_INTERNALS__.invoke("shell_action", {action});
if (window.d4Theme) document.documentElement.dataset.theme = window.d4Theme;
document.addEventListener("contextmenu", e => e.preventDefault());
document.addEventListener("click", event => {
  const button = event.target.closest("[data-action]");
  if (button) void invoke(button.dataset.action);
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && document.body.classList.contains("tray")) void invoke("dismiss");
});
const statusLine = document.querySelector("#status");
if (statusLine) {
  function showRecovery() {
    document.querySelector("#line").hidden = true;
    document.querySelector("#recovery").hidden = false;
    statusLine.textContent = location.protocol === "tauri:"
      ? "暂时无法打开工作台。请确认应用完整，并允许原用户访问登录钥匙串后重试。本地数据会保留。"
      : "暂时无法打开工作台。请确认应用安装完整，并使用原 Windows 用户重试。你的本地数据会保留。";
  }
  window.addEventListener("d4-failure",showRecovery);
  if(location.hash === "#failed") showRecovery();
  setTimeout(showRecovery, 20000);
}
