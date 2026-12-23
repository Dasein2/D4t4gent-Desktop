/** Restore saved figures close to the reading position. Live output bypasses this queue. */
export function createHistoryFigures(root, onSettle) {
  const controller = new AbortController();
  const { signal } = controller;
  const loaders = new Map();
  const ready = new Set();
  let active = 0;
  const observer = typeof IntersectionObserver === "undefined" ? null : new IntersectionObserver(entries => {
    // Most recent turns come last in the transcript. Load those first on initial restore.
    for (const { target, isIntersecting } of entries.reverse()) {
      if (!loaders.has(target)) continue;
      if (isIntersecting) ready.add(target);
      else ready.delete(target);
    }
    drain();
  }, { root, rootMargin: "480px 0px" });

  function drain() {
    while (!signal.aborted && active < 3 && ready.size) {
      const slot = ready.values().next().value;
      ready.delete(slot);
      const load = loaders.get(slot);
      loaders.delete(slot);
      observer?.unobserve(slot);
      slot.onfocus = null;
      if (slot.isConnected) void run(slot, load);
    }
  }

  async function run(slot, load) {
    active++;
    slot.tabIndex = -1;
    slot.setAttribute("aria-busy", "true");
    slot.replaceChildren();
    try {
      await load(slot, signal);
    } catch {
      if (!signal.aborted) slot.textContent = "暂时无法加载，请查看正文与证据。";
    } finally {
      active--;
      if (!signal.aborted) {
        slot.style.minHeight = "";
        slot.removeAttribute("aria-busy");
        onSettle();
        drain();
      }
    }
  }

  function add(host, label, load, { prepend = false } = {}) {
    const slot = document.createElement("div");
    slot.style.minHeight = "360px";
    slot.tabIndex = 0;
    slot.setAttribute("role", "group");
    slot.setAttribute("aria-label", label);
    const hint = document.createElement("span");
    hint.className = "muted";
    hint.textContent = label + "…";
    slot.append(hint);
    if (prepend) host.prepend(slot);
    else host.append(slot);
    loaders.set(slot, load);
    slot.onfocus = () => { ready.add(slot); drain(); };
    if (observer) observer.observe(slot);
    else slot.onfocus();
  }

  function dispose() {
    controller.abort();
    observer?.disconnect();
    for (const slot of loaders.keys()) slot.onfocus = null;
    loaders.clear();
    ready.clear();
  }
  return { add, dispose };
}

/** Only a server-published Intelligent UI answer can mount a visual surface. */
export function answerFigures(host, task, { load, showPresentation }) {
  if (!task.surface_id || (!["running", "succeeded"].includes(task.status) && task.error?.code !== "TABLE_PARTIAL")) return;
  // Promote a streaming preview in place so it keeps its selection and keyboard focus.
  if (host.querySelector("d4-analysis")) void showPresentation(host, task);
  else {
    const section = document.createElement("div");
    section.className = "answer-figures";
    host.insertBefore(section, host.querySelector(".task-process"));
    load(section, "交互视图", (slot, signal) => showPresentation(slot, task, null, signal));
  }
  // Keep citations and the complete original text, including all prose limitations.
  if (task.status !== "succeeded") return;
  for (const table of host.querySelectorAll(".answer-prose .table-scroll")) {
    const count = table.querySelectorAll("tbody tr").length;
    if (count < 5) continue;
    const fold = document.createElement("details");
    fold.className = "answer-more";
    const label = document.createElement("summary");
    label.textContent = "查看正文表格 · " + count + " 行";
    table.replaceWith(fold);
    fold.append(label, table);
  }
}

export function createEvidenceFiles({ state, authHeaders, escapeHtml, cellToString, openRef, onDownload }) {
  async function downloadFile(path, fallbackName) {
    onDownload?.("start");
    const headers = authHeaders?.() ?? (state.token ? { authorization: "Bearer " + state.token } : {});
    const res = await fetch(path, { headers });
    if (!res.ok) {
      const { error } = await res.json().catch(() => ({})) ?? {};
      throw Object.assign(new Error(error?.message || "HTTP " + res.status), { status: res.status, code: error?.code });
    }
    // The server names the file (it carries the artifact id and title); fall back to our guess.
    const disposition = res.headers.get("content-disposition") || "";
    const match = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
    const name = match ? decodeURIComponent(match[1]) : fallbackName;
    const blob = await res.blob();
    saveBlob(blob, name);
  }

  function saveBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    onDownload?.("sent");
  }

  function artifactTable(artifact, start = 0, limit = Infinity) {
    const data = artifact.data || { columns: [], rows: [] };
    const table = document.createElement("table");
    const thead = document.createElement("thead");
    // Right-align numeric *types* but always display the exact value from the snapshot.
    const align = data.columns.map(column =>
      /^(?:(?:tiny|small|medium|big)?int(?:eger|[248])?|short|long(?:long)?|float[48]?|double|real|(?:new)?decimal|numeric)\b/i.test(column.type)
        ? ' class="numeric-cell"' : "");
    thead.innerHTML =
      "<tr>" + data.columns.map((column, i) => '<th scope="col"' + align[i] + ">" + escapeHtml(column.name) + "</th>").join("") + "</tr>";
    if (artifact.id) {
      const evidenceHead = document.createElement("th");
      evidenceHead.textContent = "证据";
      thead.firstElementChild.appendChild(evidenceHead);
    }
    table.appendChild(thead);
    const tbody = document.createElement("tbody");
    const rows = data.rows || [];
    const end = Math.min(rows.length, start + limit);
    // Evidence references must keep the zero-based row index in the original snapshot.
    for (let index = start; index < end; index++) {
      const row = rows[index];
      const tr = document.createElement("tr");
      tr.innerHTML = row.map((cell, i) => "<td" + (align[i] || "") + ">" + escapeHtml(cellToString(cell)) + "</td>").join("");
      if (artifact.id) {
        const cell = document.createElement("td");
        const button = document.createElement("button");
        button.type = "button";
        button.className = "ghost";
        button.textContent = "查看";
        button.setAttribute("aria-label", "查看第 " + (index + 1) + " 行的证据");
        button.onclick = () => openRef(artifact.id + "#row=" + index);
        cell.appendChild(button);
        tr.appendChild(cell);
      }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    return table;
  }

  return { downloadFile, artifactTable };
}
