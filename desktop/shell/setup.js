const action = action => window.__TAURI_INTERNALS__.invoke("install_action", {action});
const closeBtn = document.querySelector("#close"), accept = document.querySelector("#accept");
const info = document.querySelector("#detail"), line = document.querySelector("#line");
document.addEventListener("contextmenu", e => e.preventDefault());
closeBtn.onclick = () => action("cancel");
window.installFailed = () => {
  line.hidden = true; accept.hidden = true; closeBtn.hidden = false;
  info.textContent = "安装未完成。请从托盘退出已打开的 D4t4gent，检查磁盘空间后重新运行安装包。";
};
accept.onclick = async () => {
  accept.hidden = closeBtn.hidden = true;
  line.hidden = false;
  info.textContent = "正在安装本地工作台，请稍候…";
  try { await action("accept"); } catch { window.installFailed(); }
};
