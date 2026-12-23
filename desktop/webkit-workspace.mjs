import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

// Reuse the real local engine and synthetic SQL fixture from mcp-smoke.
// Playwright WebKit exercises the web content; it does not emulate AppKit.
export async function macWorkspace(page, shot, profile) {
  const at = selector => page.locator(selector);
  const press = combo => page.keyboard.press(combo);
  assert.equal(await at("#dMin,#dMax,#dClose").count(), 0);
  assert.equal(await at("#btnCommands").innerText(), "⌘ K");
  assert.match(await at(".d-version").textContent(), /macOS/);
  assert.equal(await page.evaluate(() => window.__d4Launch), undefined);
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await at("html.dark").waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem("data-agent-theme")), null);
  await shot("mac-dark");
  await page.emulateMedia({ colorScheme: "light" });
  await at("html:not(.dark)").waitFor();
  for (const [width, height] of [[840, 570], [1280, 800]]) {
    await page.setViewportSize({ width, height });
    await at("#dMenu").click();
    await at("#dMenuList").waitFor();
    const rect = await at("#dMenuList").boundingBox();
    assert.ok(rect.x >= 0 && rect.x + rect.width <= width && rect.y + rect.height <= height);
    assert.ok(!(await at("#dMenuList").innerText()).includes("托盘"));
    await shot("mac-menu-" + width);
    await press("Escape");
  }
  await press("Meta+o");
  await at(".db-menu,.db-picker").first().waitFor();
  if (await at(".db-menu").count()) await at(".db-menu button").filter({ hasText: profile }).first().click();
  await at(".db-picker .db-object-open").filter({ hasText: "orders" }).first().click({ timeout: 15000 });
  await at(".db-grid").waitFor();
  assert.equal(await at(".db-cell").first().innerText(), "9007199254740993");
  await at(".db-cell").first().click();
  const nativeCopy = await page.evaluate(() => {
    const clipboardData = new DataTransfer();
    const copy = new Event("copy", { cancelable: true, bubbles: true });
    Object.defineProperty(copy, "clipboardData", { value: clipboardData });
    document.activeElement.dispatchEvent(copy);
    return [copy.defaultPrevented, clipboardData.getData("text/plain")];
  });
  assert.deepEqual(nativeCopy, [true, "9007199254740993"]);
  await press("Meta+f");
  await at(".db-findbar input:focus").waitFor();
  await press("Escape");
  await at(".db-findbar").waitFor({ state: "hidden" });
  await press("Meta+Shift+c");
  const copy = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(copy, /id\s+9007199254740993/);
  await shot("mac-table");
  await press("Meta+Shift+BracketLeft");
  await at(".db-tab.db-active").filter({ hasText: "分析" }).waitFor();
  await press("Meta+Shift+BracketRight");
  await at(".db-grid").waitFor();
  await press("Meta+n");
  const editor = at(".cm-content");
  await editor.waitFor();
  await editor.click();
  await page.keyboard.insertText("SEL");
  await press("Meta+i");
  await at(".cm-tooltip-autocomplete").waitFor();
  await press("Escape");
  await page.keyboard.insertText("ECT id, total FROM sales.orders;");
  await at(".db-tab.db-active").filter({ hasText: "*" }).waitFor();
  await press("Meta+Enter");
  await at(".db-grid").waitFor();
  assert.equal(await at(".db-cell").first().innerText(), "9007199254740993");
  await shot("mac-query");
  await editor.click();
  await press("Meta+Shift+f");
  await page.waitForFunction(() => document.querySelectorAll(".cm-content .cm-line").length > 1);
  // The native menu sends the same event after intercepting Cmd+W.
  const close = () => page.evaluate(() => window.dispatchEvent(new Event("d4-close-tab")));
  await close();
  await at(".d-ask button[value=cancel]").click();
  assert.equal(await editor.count(), 1);
  await editor.click();
  const saved = page.waitForEvent("download");
  await press("Meta+s");
  const download = await saved;
  assert.match(download.suggestedFilename(), /\.sql$/);
  assert.match(await readFile(await download.path(), "utf8"), /sales\.orders/);
  // Without a Tauri download receipt, a browser download cannot clear the dirty flag.
  await close();
  await at(".d-ask button[value=ok]").click();
  await at(".db-grid").waitFor();
  await close();
  await at(".db-tabs [role=tab]").first().click();
  // Intercept the last step so this test never shuts down the shared fixture.
  const quit = "**/desktop/window/quit";
  await page.route(quit, route => route.fulfill({ status: 204 }));
  const receipt = page.waitForResponse(response => response.url().endsWith("/desktop/window/quit"));
  assert.equal(await page.evaluate(() => window.dispatchEvent(new Event("d4-request-quit", { cancelable: true }))), false);
  assert.equal((await receipt).status(), 204);
  await page.unroute(quit);
  await page.setViewportSize({ width: 1366, height: 870 });
  await at("#btnTheme").click();
  await at("html.dark").waitFor();
  await page.emulateMedia({ colorScheme: "dark" });
  await page.emulateMedia({ colorScheme: "light" });
  assert.equal(await at("html.dark").count(), 1);
  assert.equal(await page.evaluate(() => localStorage.getItem("data-agent-theme")), "dark");
  await at("#btnTheme").click();
  await at("html:not(.dark)").waitFor();
  console.log("PASS WebKit macOS appearance, Command shortcuts, exact copy, SQL completion, format, download, dirty tab and quit guards");
}

// Keep the real desktop bootstrap and packaged assets. Control only the analysis
// responses so a missing terminal event and an out-of-order session are reproducible.
export async function macAnalysis(parent, shot, session) {
  const page = await parent.context().newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const id = "res_1122334455667788";
  const sql = "WITH ranked AS (SELECT id, ROW_NUMBER() OVER (ORDER BY id) AS rn FROM sales.orders) SELECT id FROM ranked WHERE rn <= 883 ORDER BY id";
  const done = { ...session, title: "订单明细" };
  const busy = { ...session, session_id: "sess_busy", title: "取消测试", current_task_id: "task_busy" };
  const slow = { ...session, session_id: "sess_slow", title: "慢会话" };
  const task = { session_id: done.session_id, id: "task_first", goal: done.title, status: "succeeded", answer: "已保存。", results: [id] };
  const follow = { ...task, id: "task_next", goal: "请导出明细", answer: "883 行数据保存在结果 `" + id + "` 中。", results: [] };
  const running = { session_id: busy.session_id, id: busy.current_task_id, status: "running", goal: busy.title, started_at: new Date().toISOString() };
  const result = { id, sessionId: done.session_id, taskId: task.id, label: "Local SQL on res_abcd", rowCount: 883,
    truncated: "none", durationMs: 6, createdAt: running.started_at, columns: [{ name: "id", type: "INT" }] };
  const csv = "id\n" + Array.from({ length: 883 }, (_, i) => i + 1).join("\n") + "\n";
  const gate = Promise.withResolvers();
  try {
    await page.route("**/v1/sessions**", async route => {
      const path = new URL(route.request().url()).pathname;
      const reply = json => route.fulfill({ json });
      if (path === "/v1/sessions") return reply({ sessions: [done, busy, slow] });
      const [, , , key, part] = path.split("/");
      const selected = [done, busy, slow].find(item => item.session_id === key);
      if (!selected) return route.continue();
      if (!part) {
        if (selected === slow) await gate.promise;
        return reply({ session: selected });
      }
      if (part === "tasks") return reply({ tasks: selected === done ? [task, follow] : selected === busy ? [running] : [] });
      if (part === "results") return reply({ results: selected === done ? [
        { ...result, id: "res_1111aaaa", rowCount: 4 }, result,
        { ...result, id: "res_1111bbbb", upload: { filename: "导入.csv" }, rowCount: 16 },
      ] : [] });
      if (part === "snapshots") return reply({ snapshots: [] });
      return route.continue({ url: route.request().url().replace(key, done.session_id) });
    });
    await page.route("**/v1/results/" + id + "**", route => route.request().url().endsWith("/data.csv")
      ? route.fulfill({ contentType: "text/csv", body: csv })
      : route.fulfill({ json: { ...result, sql, offset: 0, nextOffset: 100, rows: [[1]] } }));
    await page.route("**/v1/tasks/task_busy**", route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/events")) return route.fulfill({ contentType: "text/event-stream", body: ": heartbeat\n\n" });
      if (path.endsWith("/cancel")) {
        busy.cancelling_task_id = running.id;
        return route.fulfill({ json: { cancelled: true, task: running } });
      }
      return route.fulfill({ json: { task: running } });
    });
    await page.goto(parent.url(), { waitUntil: "domcontentloaded" });
    await page.locator("#welcomeOpenHistory").click();
    await page.locator(".context-tabs button").getByText("证据", { exact: true }).click();
    await page.locator(".result-link").waitFor();
    const group = page.locator("#evidence-results .result-group");
    assert.deepEqual(await group.locator("summary").allTextContents(), ["最终结果 · 1", "过程结果 · 1", "上传文件 · 1"]);
    assert.deepEqual(await group.evaluateAll(items => items.map(item => item.open)), [true, false, false]);
    await shot("mac-results", page);
    await page.locator(".result-search").fill("883");
    assert.equal(await group.count(), 1);
    const downloaded = page.waitForEvent("download");
    await group.getByText("导出 CSV", { exact: true }).click();
    const download = await downloaded;
    assert.equal(download.suggestedFilename(), id + ".csv");
    assert.equal(await readFile(await download.path(), "utf8"), csv);
    await page.locator(".result-link").click();
    const source = page.locator(".source-sql").filter({ hasText: "完整 SQL" });
    await source.locator("summary").click();
    await source.getByText("查看原文").waitFor();
    assert.match(await source.locator("pre").textContent(), /\n/);
    await source.getByText("复制 SQL 原文").click();
    await source.getByText("✓ 已复制").waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), sql);
    await shot("mac-sql-preview", page);
    await source.getByText("查看原文").click();
    assert.equal(await source.locator("pre").textContent(), sql);
    await page.keyboard.press("Escape");

    const row = title => page.locator(".asset-session-open").filter({ hasText: title });
    const loading = page.waitForRequest("**/v1/sessions/" + slow.session_id);
    await row(slow.title).click();
    await loading;
    await row(busy.title).click();
    await page.locator("#chatTitle").filter({ hasText: busy.title }).waitFor();
    gate.resolve();
    const received = page.waitForResponse("**/v1/tasks/task_busy/cancel");
    await page.getByRole("button", { name: "取消分析", exact: true }).first().click();
    await received;
    await row(busy.title).locator('[aria-label="正在取消"]').waitFor();
    assert.equal(await row(busy.title).locator(".asset-spinner").count(), 0);
    running.status = "cancelled";
    running.finished_at = new Date().toISOString();
    busy.current_task_id = busy.cancelling_task_id = null;
    await page.locator("#taskPill").getByText(/已取消/).waitFor();
    assert.equal(await row(busy.title).getAttribute("aria-current"), "true");
    assert.equal(await row(busy.title).locator(".asset-task-indicator > *, [aria-label='正在取消']").count(), 0);
    assert.deepEqual(errors, []);
    console.log("PASS WebKit cross-turn results, complete CSV, SQL preview and exact copy, slow session switch and missed cancellation event");
  } catch (error) {
    await shot("mac-analysis-failure", page).catch(() => {});
    throw error;
  } finally {
    gate.resolve();
    await page.close();
  }
}
