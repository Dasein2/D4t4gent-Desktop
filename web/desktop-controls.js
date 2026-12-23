// Shared workbench controls. Only static paths are interpolated. All connection and cell values use text nodes.
const paths = {
  analysis: "M4 4h16v13H9l-5 4z M8 12l3-3 3 2 3-4",
  table: "M3 4h18v16H3z M3 9h18M3 14h18M9 9v11",
  query: "m8 7-5 5 5 5m8-10 5 5-5 5M14 4l-4 16",
  add: "M12 5v14M5 12h14",
  window: "M11 5H4v15h15v-7M14 4h6v6M20 4l-9 9",
  close: "M6 6l12 12M18 6 6 18",
  down: "m6 9 6 6 6-6",
  prev: "m14 6-6 6 6 6",
  next: "m10 6 6 6-6 6",
  first: "M6 6v12m11-12-6 6 6 6",
  search: "M16 10a6 6 0 1 1-12 0 6 6 0 1 1 12 0M14.5 14.5 21 21",
  up: "m6 15 6-6 6 6",
  refresh: "M20 10a8 8 0 1 0-.9 6M20 4v6h-6",
  run: "m6 4 13 8-13 8z",
  stop: "M5 5h14v14H5z",
  filter: "M3 5h18l-7 8v5l-4 2v-7z",
  sort: "M5 5h14M5 12h10M5 19h5",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  download: "M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4",
  upload: "M12 16V4m-5 5 5-5 5 5M4 16v4h16v-4",
  history: "M4 10a8 8 0 1 1 1 6M4 4v6h6M12 8v5l3 2",
  format: "M4 5h16M8 10h9M8 15h12M4 20h10",
  key: "M14 13a5 5 0 1 0-3-3L3 18v3h4v-3h3v-2zM17 7h.1",
  tree: "M3 4h18v16H3zM9 4v16",
  fields: "M4 5h3v3H4zM11 6h9M4 11h3v3H4zM11 12h9M4 17h3v3H4zM11 18h9",
  database: "M4 6c0-5 16-5 16 0S4 11 4 6v12c0 5 16 5 16 0V6M4 12c0 5 16 5 16 0",
  view: "M2 12q10-15 20 0-10 15-20 0zM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  inspect: "M3 4h18v16H3zM14 4v16M6 9h5M6 13h4",
  more: "M5 12h.5m6.25 0h.5m6.25 0h.5",
  check: "m4 12 5 5L20 6",
  lock: "M6 10h12v10H6zM8 10V7a4 4 0 1 1 8 0v3",
  sortBoth: "M7 20V4M3 8l4-4 4 4M17 4v16m-4-4 4 4 4-4",
  sortAsc: "M12 20V5m-6 6 6-6 6 6",
  sortDesc: "M12 4v15m-6-6 6 6 6-6",
  info: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 11v5M12 7.5v.2",
};
export function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}
export const box = (cls, ...nodes) => {
  const b = el("div", cls);
  b.append(...nodes);
  return b;
};
export function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("db-icon");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", paths[name]);
  svg.append(path);
  return svg;
}
export function shortcut(label) {
  if (!window.d4Desktop?.mac || typeof label !== "string") return label;
  return label
    .replace(/  F5$/, "  ⌘R")
    .replace(/Alt\+Shift\+F/g, "⇧⌘F")
    .replace(/Ctrl\s*\+?\s*Shift\s*\+?\s*/g, "⇧⌘")
    .replace(/Ctrl\s*\+?\s*Enter/g, "⌘↩")
    .replace(/Ctrl\s*\+?\s*Space/g, "⌘I")
    .replace(/Ctrl\s*\+?\s*(?=[A-Z]\b)/g, "⌘");
}
export function btn(name, label, handler, title = label, cls = "") {
  const b = el("button", "db-btn " + cls);
  b.type = "button";
  if (name) b.append(icon(name));
  if (label) b.append(el("span", "db-label", label));
  if (title) {
    b.title = /  (?:Ctrl\+|Alt\+|F5$)/.test(title) ? shortcut(title) : title;
    b.setAttribute("aria-label", b.title);
  }
  b.onclick = handler;
  return b;
}
export function select(entries, value, label, change) {
  const node = el("select", "db-select");
  node.setAttribute("aria-label", label);
  node.dataset.dbNative = "";
  for (const pair of entries) {
    const [id, name] = Array.isArray(pair) ? pair : [pair, pair];
    node.add(new Option(name, id));
  }
  node.value = String(value);
  node.onchange = () => change(node.value);
  return node;
}
export function drag(node, horizontal, handle) {
  node.onpointerdown = (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const pos = horizontal ? "clientX" : "clientY";
    const move = handle();
    node.setPointerCapture(e.pointerId);
    node.onpointermove = (ev) => move(ev[pos] - e[pos]);
    node.onlostpointercapture = () => {
      node.onpointermove = null;
    };
  };
}
export const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
export function field(label, value = "", type = "text") {
  const f = el("input", "db-input");
  f.type = type;
  f.placeholder = label;
  f.value = value;
  f.setAttribute("aria-label", label);
  f.autocomplete = "off";
  f.spellcheck = false;
  return f;
}
let dismiss;
export function closePopup() {
  dismiss?.();
}
export function popup(anchor, content, at) {
  closePopup();
  const root = box("db-popup", content);
  document.body.append(root);
  const rect = anchor.getBoundingClientRect();
  const x = at?.clientX ?? rect.left,
    y = at?.clientY ?? rect.bottom + 5;
  root.style.left = clamp(x, 6, innerWidth - root.offsetWidth - 7) + "px";
  root.style.top =
    clamp(
      y + root.offsetHeight > innerHeight && !at && rect.top > root.offsetHeight ? rect.top - root.offsetHeight - 5 : y,
      6,
      innerHeight - root.offsetHeight - 7,
    ) + "px";
  const ac = new AbortController(),
    opt = { signal: ac.signal, capture: true };
  const close = () => {
    ac.abort();
    root.remove();
    dismiss = null;
    content.dispatchEvent(new Event("dispose"));
  };
  dismiss = close;
  window.addEventListener("resize", close, opt);
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (!root.contains(e.target) && !anchor.contains(e.target)) close();
    },
    opt,
  );
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close();
        anchor.focus();
      }
      if (["ArrowDown", "ArrowUp"].includes(e.key) && !e.target.matches("select,textarea,input[type=number]")) {
        const items = [...root.querySelectorAll("button:not(:disabled)")];
        if (items.length) {
          e.preventDefault();
          const i = items.indexOf(document.activeElement);
          items[(i + (e.key === "ArrowDown" ? 1 : i < 0 ? 0 : -1) + items.length) % items.length].focus();
        }
      }
    },
    opt,
  );
  root.querySelector("input,button,select")?.focus({ preventScroll: true });
  return close;
}
export function menu(anchor, entries, at) {
  const body = box("db-menu");
  for (const item of entries.filter(Boolean)) {
    const [symbol, label, action, note] = item;
    const b = btn(symbol, label, () => {
      closePopup();
      action();
    });
    b.disabled = !action;
    if (note) b.append(el("small", null, /^Ctrl (?:Shift )?[A-Z]$/.test(note) ? shortcut(note) : note));
    body.append(b);
  }
  popup(anchor, body, at);
  return body;
}
export async function copy(value) {
  try {
    await navigator.clipboard.writeText(value);
    window.d4Desktop.toast("已复制");
  } catch {
    window.d4Desktop.toast("未能写入剪贴板，请检查系统权限。");
  }
}
export function download(name, content, type) {
  const a = el("a");
  a.download = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_");
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  return a.href.split("/").at(-1).replaceAll("-", "").toLowerCase();
}
export function dialog(title, content) {
  closePopup();
  const node = el("dialog", "db-dialog");
  node.setAttribute("aria-label", title);
  node.append(
    box(
      "db-line",
      el("strong", "db-grow", title),
      btn("close", "", () => node.close(), "关闭"),
    ),
    content,
  );
  node.onclose = () => node.remove();
  document.body.append(node);
  node.showModal();
  return node;
}
