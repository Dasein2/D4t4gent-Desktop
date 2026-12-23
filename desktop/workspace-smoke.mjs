// Optional Windows acceptance check. Uses a disposable WebView2 profile, isolated
// exports and a loopback PGlite fixture. No change to the installed application.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

const require = createRequire(import.meta.url);
const root = import.meta.dirname;
const { chromium } = require(
  require.resolve("playwright-core", { paths: [process.env.D4_PLAYWRIGHT_ROOT || join(root, ".stage/ui")] }),
);
const app = join(root, ".stage/app/D4t4gent.exe");
if (process.platform !== "win32" || !existsSync(app)) throw Error("Build the Windows desktop package first");
const running = execFileSync("tasklist.exe", ["/FI", "IMAGENAME eq D4t4gent.exe", "/FO", "CSV", "/NH"], {
  windowsHide: true,
  encoding: "utf8",
});
if (/D4t4gent\.exe/i.test(running)) throw Error("Close D4t4gent before running its single-instance test");
const dir = mkdtempSync(join(tmpdir(), "d4-workspace-qa-"));
const profile = join(dir, "D4t4gent");
const storage = { data: join(profile, "data"), cache: join(profile, "cache"), exports: join(profile, "exports") };
for (const path of Object.values(storage)) mkdirSync(path, { recursive: true });
writeFileSync(join(profile, "locations.json"), JSON.stringify({ active: storage, pending: null }));
const db = new PGlite();
const socket = new PGLiteSocketServer({ db, host: "127.0.0.1", port: 0, maxConnections: 8 });
let child, browser, main;
async function waitFor(read, duration = 20000) {
  const start = Date.now();
  while (Date.now() - start < duration) {
    if (child.exitCode !== null) throw Error("Test application exited unexpectedly");
    const result = await read();
    if (result) return result;
    await delay(100);
  }
  throw Error("Timed out waiting for WebView2");
}
const ready = (p) => p.locator(".db-tabs").waitFor({ state: "visible", timeout: 16000 });
try {
  await db.exec(
    "CREATE TABLE orders(id bigint PRIMARY KEY, channel text, buyer_id bigint, amount numeric(24,4));" +
      "INSERT INTO orders SELECT i, (ARRAY['direct','partner','store'])[1+i%3],9007199254740992+i,i*1.2345 FROM generate_series(1,100000) i;" +
      "CREATE TABLE bulky(id int PRIMARY KEY, payload text, detail text);" +
      "INSERT INTO bulky SELECT i, repeat('a',7400), repeat('b',7200) FROM generate_series(1,1000) i;" +
      "CREATE TABLE wide_table AS SELECT " +
      Array.from({ length: 180 }, (_, i) => "i+" + i + " AS value_" + i).join(",") +
      " FROM generate_series(1,500) i;",
  );
  await socket.start();
  const connection = {
    engine: "postgres",
    database: "postgres",
    host: "127.0.0.1",
    user: "postgres",
    password: "fixture-only",
    port: Number(socket.getServerConn().split(":").at(-1)),
  };
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  const env = {
    ...process.env,
    LOCALAPPDATA: dir,
    TEMP: dir,
    TMP: dir,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-address=127.0.0.1 --remote-debugging-port=" + port,
  };
  child = spawn(app, [], { env, cwd: root, windowsHide: true, stdio: "ignore" });
  const url = "http://127.0.0.1:" + port;
  await waitFor(() =>
    fetch(url + "/json/version")
      .then((r) => r.ok)
      .catch(() => false),
  );
  // Preserve the native download policy. Playwright's automatic download
  // interception would bypass the WebView2 destination and success event.
  browser = await chromium.connectOverCDP(url, { timeout: 15000, noDefaults: true });
  const ctx = browser.contexts()[0];
  ctx.setDefaultTimeout(9000);
  const pages = () => ctx.pages().filter((p) => p.url().startsWith("http://127.0.0.1:"));
  main = await waitFor(() => pages()[0]);
  main.on("pageerror", (e) => console.error("WebView error", e.message));
  await main
    .locator("#dBack,.db-tabs")
    .first()
    .waitFor({ state: "attached", timeout: 30000 })
    .catch(async (error) => {
      console.log(
        "Boot state",
        await main.evaluate(() => [
          document.readyState,
          document.body.className,
          document.title,
          Boolean(window.d4Desktop),
          document.getElementById("loginStatus")?.textContent,
        ]),
      );
      throw error;
    });
  await main.evaluate(async (connection) => {
    const setup = async (path, body) => {
      const r = await fetch(path, {
        method: "PUT",
        headers: { ...window.d4Desktop.headers(), "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!r.ok) throw Error("Fixture setup failed " + r.status);
    };
    await setup("/v1/connections/profiles/QA_DB", { connection });
    await setup("/desktop/preferences", { "data-agent-desktop-intro-v1": "done", "data-agent-theme": "light" });
    localStorage.setItem("data-agent-desktop-intro-v1", "done");
  }, connection);
  await main.reload();
  await ready(main);
  await main.locator(".db-tab-tools button").first().click();
  await main.locator(".db-menu button").filter({ hasText: "QA_DB" }).first().click();
  await main.locator(".db-picker .db-object-open").filter({ hasText: "orders" }).first().click({ timeout: 15000 });
  await main.locator(".db-grid").waitFor({ timeout: 10000 });
  console.log("100,000 row source table opened without a model");
  await main.locator(".db-tabs [role=tab]").first().click();
  await main.locator("#btnClose").click();
  await main.locator("#btnReconnect").click();
  await main.locator("#btnClose").waitFor();
  await main.locator(".db-tab-name").filter({ hasText: "orders" }).first().click();
  await main.getByRole("button", { name: "刷新数据和表结构  F5", exact: true }).click();
  await main.locator(".db-grid").waitFor();
  console.log("Restored the same model-free connection and refreshed the source table");
  const addWindow = async (p) => {
    const n = pages().length;
    const prev = pages();
    await p.locator(".db-tab-tools button").nth(2).click();
    const w = await waitFor(() => pages().find((x) => !prev.includes(x)), 18000);
    await ready(w);
    console.log("window", n + 1, await w.title());
    return w;
  };
  const data = await addWindow(main);
  await data.locator(".db-grid").waitFor();
  assert.equal(await data.locator(".db-cell").first().innerText(), "1");
  await data.getByRole("button", { name: "下一页", exact: true }).click();
  await data.waitForFunction(() => document.querySelector(".db-cell")?.textContent === "101");
  assert.equal(await main.locator(".db-cell").first().innerText(), "1");

  console.log("independent page positions confirmed");
  await data.locator(".db-subtools .db-btn").filter({ hasText: "SQL" }).click();
  await data.locator(".cm-content").waitFor();
  await data.locator(".cm-content").click();
  await data.keyboard.press("Control+a");
  await data.keyboard.insertText("SELECT * FROM public.ord");
  await data.keyboard.press("Control+Space");
  await data.locator(".cm-tooltip-autocomplete").getByText("orders", { exact: true }).waitFor();
  await data.keyboard.press("Escape");
  await data.keyboard.press("Control+a");
  await data.keyboard.insertText("SELECT 9007199254740999::bigint AS n\nINVALID TRAILING TEXT");
  await data.keyboard.press("Control+Home");
  await data.keyboard.press("Shift+End");
  await data.keyboard.press("Control+Enter");
  await data.waitForFunction(() => document.querySelector(".db-cell")?.textContent === "9007199254740999");
  console.log("Catalog completion, selected SQL and BIGINT precision passed");
  await data.locator(".cm-content").click();
  await data.keyboard.press("Control+a");
  await data.keyboard.insertText("SELECT channel, count(*) AS n FROM public.orders GROUP BY channel;");
  await data.keyboard.press("Control+Enter");
  await data.waitForFunction(() => document.querySelector(".db-grid .db-col-name")?.textContent === "channel");
  assert.equal(await data.locator(".db-grid .db-col-name").first().innerText(), "channel");
  const sql = await addWindow(data);
  await sql.locator(".cm-content").waitFor();
  assert((await sql.locator(".cm-content").innerText()).includes("GROUP BY channel"));
  assert.equal(await sql.locator(".db-grid").count(), 0);
  await sql.locator(".db-tools .db-primary").click();
  await sql.locator(".db-grid").waitFor();

  console.log("SQL draft received once, did not auto-run, manual execution passed");
  await sql.locator(".cm-content").click();
  await sql.keyboard.press("Control+End");
  await sql.keyboard.insertText("\n-- export test");
  await sql.locator(".db-tab.db-active").filter({ hasText: "*" }).waitFor();
  await sql.getByRole("button", { name: /另存为 SQL 文件/ }).click();
  await sql.waitForFunction(() => !document.querySelector(".db-tab.db-active").textContent.includes("*"));
  const scripts = readdirSync(storage.exports).filter((name) => name.endsWith(".sql"));
  assert.equal(scripts.length, 1);
  assert(readFileSync(join(storage.exports, scripts[0]), "utf8").includes("-- export test"));
  console.log("Saved SQL correlated with its own native download");
  await main.getByRole("button", { name: "将表名带入分析输入框" }).click();
  await main.locator("#goal").waitFor();
  assert.equal(await main.locator("#goal").inputValue(), '请分析 "public"."orders"：');
  const chat = await addWindow(main);
  await chat.locator("#btnClose").waitFor({ state: "visible" });

  console.log("analysis window ready", pages().length);
  assert.equal(pages().length, 4);
  await chat.locator("#dClose").click();
  await waitFor(() => pages().length === 3);
  assert.equal(await main.locator("#chat").isVisible(), true);
  await sql.locator("#dClose").click();
  await waitFor(() => pages().length === 2);
  await data.locator("#dClose").click();
  await data.locator(".d-ask button[value=cancel]").click();
  assert.equal(pages().length, 2);
  await data.locator("#dClose").click();
  await data.locator(".d-ask button[value=ok]").click();
  await waitFor(() => pages().length === 1);
  console.log("child close, unsaved confirmation and parent survival passed");
  await main.locator(".db-tabs [role=tab]").nth(1).click();
  await main.evaluate(() => {
    window.qaDownloads = [];
    for (const event of ["d4-export-saved", "d4-export-failed"])
      window.addEventListener(event, () => window.qaDownloads.push(event));
  });
  await main.locator(".db-subtools .db-btn").last().click();
  await main.locator(".db-menu button").first().click();
  await main.waitForFunction(() => window.qaDownloads.includes("d4-export-saved"));
  await main.locator("#dToast").getByRole("button", { name: "打开文件夹" }).waitFor();
  const files = readdirSync(dir, { recursive: true }).filter((x) => x.endsWith(".csv"));
  assert.equal(files.length, 1);
  const body = readFileSync(join(dir, files[0]), "utf8");
  assert(body.includes("9007199254740993"));
  assert.equal(body.split("\r\n").length, 101);
  console.log("native CSV exact raw values and row count passed");

  // Exercise the result modal in a real WebView2. Only the saved result is synthetic.
  const result = "res_abcdef123456";
  await main.route("**/v1/results/" + result + "/data.csv", route =>
    route.fulfill({ contentType: "text/csv", body: "id\n1\n" }));
  await main.evaluate(async id => {
    const { createExplorer } = await import("/explore.js");
    const { createEvidenceFiles } = await import("/answer-surface.js");
    const { downloadFile } = createEvidenceFiles({ state: {}, authHeaders: window.d4Desktop.headers });
    await createExplorer({
      api: async () => ({ id, sql: "SELECT 1 AS id", offset: 0, rowCount: 1, truncated: "none",
        columns: [{ name: "id", type: "int" }], rows: [[1]], createdAt: new Date().toISOString() }),
      copyText: async text => { window.qaCopied = text; },
      downloadFile,
    })(id);
  }, result);
  const modal = main.locator("dialog.explorer[open]");
  const idSort = modal.locator(".column-sort");
  assert.equal(await idSort.innerText(), "标识");
  await idSort.press("Enter");
  await modal.locator('th[aria-sort="ascending"]').waitFor();
  await idSort.press("Space");
  await modal.locator('th[aria-sort="descending"]').waitFor();
  await modal.getByRole("button", { name: "清除排序", exact: true }).click();
  assert.equal(await modal.locator('th[aria-sort="descending"]').count(), 0);
  await modal.getByText(/完整 SQL/).click();
  await modal.getByText("复制 SQL 原文").click();
  await modal.getByText("✓ 已复制").waitFor();
  assert.equal(await main.evaluate(() => window.qaCopied), "SELECT 1 AS id");
  await modal.getByText("下载完整 CSV").click();
  const openFolder = modal.getByRole("button", { name: "打开文件夹" });
  await openFolder.waitFor();
  assert.equal(readFileSync(join(storage.exports, result + ".csv"), "utf8"), "id\n1\n");
  // Check the action without launching Explorer on the operator's machine.
  await main.route("**/desktop/window/open-exports", route => route.fulfill({ status: 204 }));
  const requested = main.waitForRequest("**/desktop/window/open-exports");
  await openFolder.click();
  assert.equal((await requested).method(), "POST");
  await modal.getByText("关闭 Esc").click();
  console.log("result modal copy, native CSV receipt and open-folder action passed");

  const button = (name) => main.getByRole("button", { name, exact: true });
  await button("筛选数据").click();
  await main.locator(".db-filters select").first().selectOption("channel");
  await main.locator(".db-filters input").fill("store");
  await main.locator(".db-filters input").dispatchEvent("keydown", { key: "Enter", isComposing: true });
  assert(await main.locator(".db-dialog[open] .db-filters").isVisible(), "IME confirmation must not apply a filter");
  await button("应用筛选").click();
  await main.waitForFunction(() => document.querySelector(".db-cell")?.textContent === "2");
  await button("筛选数据").click();
  await button("添加条件").click();
  const toggle = main.locator(".db-filter-join");
  assert.equal(await toggle.innerText(), "AND");
  await toggle.click();
  assert.equal(await toggle.innerText(), "OR");
  await main.locator(".db-filters input").last().fill("1");
  await button("应用筛选").click();
  await main.waitForFunction(() => document.querySelector(".db-cell")?.textContent === "1");
  assert.equal(await main.locator(".db-conditions small").innerText(), "OR");
  await button("筛选数据").click();
  assert.equal(await toggle.innerText(), "OR");
  await toggle.press("Space");
  assert.equal(await toggle.innerText(), "AND");
  await main.locator(".db-filter-body").getByRole("button", { name: "取消" }).click();
  assert.equal(await main.locator(".db-conditions small").innerText(), "OR");
  await main.locator(".db-conditions .db-condition").last().click();
  await main.waitForFunction(() => document.querySelector(".db-cell")?.textContent === "2");
  assert.equal(await main.locator(".db-conditions small").count(), 0);
  await main.locator(".db-heading").first().focus();
  await main.keyboard.press("Alt+ArrowDown");
  await main.getByText("当前页降序排序", { exact: true }).click();
  await main.waitForFunction(() => document.querySelector(".db-cell")?.textContent === "299");
  await main.locator(".db-heading").first().focus();
  await main.keyboard.press("Alt+ArrowDown");
  await main.getByText("清除当前页排序", { exact: true }).click();
  await main.waitForFunction(() => document.querySelector(".db-cell")?.textContent === "2");
  await main.locator(".db-heading").first().focus();
  await main.keyboard.press("Enter");
  await main.locator('.db-heading:focus[aria-sort="ascending"]').waitFor();
  await main.keyboard.press("Enter");
  await main.waitForFunction(() => document.querySelector(".db-cell")?.textContent === "99998");
  assert.equal(await main.locator(".db-heading:focus").getAttribute("aria-sort"), "descending");
  await button("查看整行  Shift+Enter").click();
  assert((await main.locator(".db-records").innerText()).includes("store"));
  await button("关闭").last().click();
  await main.locator(".db-object-open").filter({ hasText: "wide_table" }).click();
  await main.locator(".db-footer select").selectOption("500");
  await main.locator(".db-grid").waitFor();
  await main.locator(".db-grid").evaluate((g) => {
    g.scrollLeft = g.scrollWidth;
    g.scrollTop = g.scrollHeight;
  });
  await main.locator('[data-row="499"] [data-col="179"]').waitFor();
  const cells = await main.locator(".db-cell").count();
  assert(cells > 0 && cells < 3000, "The grid must not render 90,000 cells at once");
  console.log("Server filters, sort, row inspector and virtual grid passed with", cells, "live cells");

  // Nine results of ~3.4 MB exceed the 24 MiB per-window retention target.
  // Reopening an evicted query must retain its text without executing it again.
  const reads = [];
  main.on("request", (req) => {
    if (req.url().endsWith("/desktop/read")) reads.push(req.postDataJSON().kind);
  });
  const text = "SELECT id, repeat('abcd', 1700) AS payload FROM public.orders LIMIT 500;";
  await main.locator(".db-tab-tools button").nth(1).click();
  await main.locator(".cm-content").click();
  await main.keyboard.insertText(text);
  for (let i = 0; i < 9; i++) {
    if (i) {
      await main.locator(".db-tab.db-active").click({ button: "right" });
      await button("复制查询标签").click();
    }
    await main.locator(".cm-content").waitFor();
    await main.locator(".db-tools .db-primary").click();
    await main.locator(".db-grid").waitFor();
  }
  await main.locator(".db-tab-name").filter({ hasText: "查询 1" }).first().click();
  await main.locator(".db-empty").filter({ hasText: "已释放后台结果" }).waitFor();
  assert.equal(await main.locator(".cm-content").innerText(), text);
  assert.deepEqual(reads, Array(9).fill("query"));
  await main.locator(".db-tab.db-active .db-close").click();
  await main.locator(".d-ask button[value=ok]").click();
  await main.locator(".db-tab-name").filter({ hasText: "orders" }).first().click();
  await main.waitForFunction(() => document.querySelector(".db-cell")?.textContent === "99998");
  assert.equal(reads.at(-1), "table");
  console.log("Result eviction preserved the SQL draft, only source pages were reloaded, filters and sort survived");

  // Start a fresh disposable session so the following checks have a separate budget.
  await main.locator(".db-badge").click();
  await main.locator(".db-menu button").filter({ hasText: "新建会话" }).first().click();
  const editor = main.locator(".cm-content");
  await editor.click();
  const statement = "SELECT id AS x, -id AS x FROM public.orders WHERE id < 4 ORDER BY id";
  await main.keyboard.insertText(statement);
  await main.keyboard.press("Control+Enter");
  await main.locator(".db-grid").waitFor();
  const headings = main.locator(".db-heading");
  const sortStates = () => headings.evaluateAll((items) => items.map((n) => n.getAttribute("aria-sort")));
  await headings.nth(1).click();
  assert.deepEqual(await sortStates(), ["none", "ascending"]);
  assert.equal(await main.locator(".db-cell").first().innerText(), "3");
  await headings.first().click();
  assert.deepEqual(await sortStates(), ["ascending", "none"]);
  assert.equal(await main.locator(".db-cell").first().innerText(), "1");
  await main.locator(".db-tab.db-active .db-close").click();
  await main.locator(".d-ask[open] button[value=ok]").click();
  await main.locator("#goal").waitFor();
  await main.locator(".db-tab-tools button").first().click();
  const search = main.locator(".db-picker .db-search input");
  await search.fill("wide_table");
  await main.waitForFunction(() => document.querySelectorAll(".db-picker .db-object-open").length === 1);
  await search.evaluate((input) => {
    input.value = "bulky";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
  await main.locator(".db-tab.db-active").filter({ hasText: "bulky" }).waitFor();
  await main.locator(".db-footer select").selectOption("500");
  await main.locator(".db-footer .db-warning").filter({ hasText: "字节上限" }).waitFor();
  const range = main.locator(".db-range");
  async function turnPage(name) {
    const before = await range.innerText();
    await button(name).click();
    await main.waitForFunction((old) => {
      const label = document.querySelector(".db-range")?.innerText;
      return !!label && label !== old;
    }, before);
    return range.innerText();
  }
  const second = await turnPage("下一页");
  await turnPage("下一页");
  assert.equal(await turnPage("上一页"), second);
  console.log("IME, rapid search, duplicate column sorting and byte-limited previous page passed");

  // Deleting this disposable session must clear its rows in every window
  // while preserving a child's unsaved local SQL for export.
  await button("在编辑器打开本页 SQL").click();
  await editor.waitFor();
  const draft = await addWindow(main);
  const draftEditor = draft.locator(".cm-content");
  await draftEditor.click();
  await draft.keyboard.press("Control+a");
  await draft.keyboard.insertText("SELECT 123 AS keep_me;");
  await draft.keyboard.press("Control+Enter");
  await draft.locator(".db-grid").waitFor();
  await main.locator(".db-tab-name").filter({ hasText: "分析" }).last().click();
  const current = main.locator('.asset-session:has([aria-current="true"])');
  await current.hover();
  await current.locator(".asset-more").click();
  await main.getByText("删除会话…", { exact: true }).click();
  await main.locator(".d-ask[open] button[value=ok]").click();
  await draft.locator(".db-failure").filter({ hasText: "已保留 SQL 草稿" }).waitFor();
  assert.equal(await draft.locator(".db-grid").count(), 0);
  assert.equal(await draftEditor.innerText(), "SELECT 123 AS keep_me;");
  await draft.getByRole("button", { name: /另存为 SQL 文件/ }).click();
  await draft.waitForFunction(() => !window.d4Desktop.workspace.dirty());
  assert(readdirSync(storage.exports).some((file) => file.endsWith(".sql") &&
    readFileSync(join(storage.exports, file), "utf8") === "SELECT 123 AS keep_me;"));
  await draft.locator("#dClose").click();
  await waitFor(() => pages().length === 1);
  console.log("Cross-window deletion cleared results and preserved the unsaved SQL through native export");
} finally {
  if (main)
    await main
      .evaluate(() => fetch("/desktop/window/quit", { method: "POST", headers: window.d4Desktop.headers() }))
      .catch(() => {});
  await browser?.close().catch(() => {});
  for (let i = 0; i < 30 && child?.exitCode === null; i++) await delay(200);
  if (child?.exitCode === null) {
    child.kill();
    await once(child, "exit").catch(() => {});
  }
  await socket.stop();
  await db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 400 });
}
