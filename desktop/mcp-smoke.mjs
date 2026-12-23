// Real desktop service and MCP wire, ephemeral data and an isolated browser context.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

const require = createRequire(import.meta.url);
const { chromium, webkit } = require(
  require.resolve("playwright-core", {
    paths: [process.env.D4_PLAYWRIGHT_ROOT || join(import.meta.dirname, ".stage/ui")],
  })
);
const runtime = resolve(process.argv[2] || join(import.meta.dirname, process.platform === "darwin"
  ? ".stage/macos/D4t4gent.app/Contents/Resources/runtime" : ".stage/app/runtime"));
const isMac = process.platform === "darwin" || process.env.D4_BROWSER === "webkit";
const bundled = process.platform === "win32" ? join(runtime,"node.exe") : resolve(runtime, "../../MacOS/node");
const node = existsSync(bundled) || process.platform === "darwin" ? bundled : process.execPath;
const data = mkdtempSync(join(tmpdir(), "d4-mcp-qa-"));
const pg = new PGlite();
const db = new PGLiteSocketServer({ db: pg, host: "127.0.0.1", port: 0, maxConnections: 10 });
const key = randomBytes(32).toString("hex");
const errors = [];
let child, browser, page, token, base, client, portEvent;
const shots = process.env.D4_MCP_SCREENSHOTS;
const timeout = setTimeout(() => {
  child?.kill();
  void browser?.close();
}, 120_000);
const shot = async (name, target = page) => {
  if (shots) await target.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
};
async function start() {
  token = randomBytes(32).toString("hex");
  child = spawn(node, ["dist/desktop/server.js"], {
    env: {
      SystemRoot: process.env.SystemRoot,
      WINDIR: process.env.WINDIR,
      LOCALAPPDATA: data,
      TMP: data,
      TEMP: data,
      USERPROFILE: data,
      HOME: data,
      TMPDIR: data,
      DATA_AGENT_DATA_DIR: data,
    },
    cwd: runtime,
    windowsHide: true,
  });
  const ready = new Promise((resolve, reject) => {
    createInterface({ input: child.stdout }).on("line", line => {
      if (!line.startsWith("D4 ")) return;
      const event = JSON.parse(line.slice(3));
      if (event.port) resolve(event.port);
      else if (event.error) reject(Error("Desktop did not start"));
      else if (event.mcpPending) portEvent = event;
    });
    child.on("exit", () => reject(Error("Desktop exited")));
    child.on("error", reject);
  });
  child.stdin.write(JSON.stringify({ token, key }) + "\n");
  base = "http://127.0.0.1:" + (await ready);
}
const stop = async () => {
  await client?.close();
  client = undefined;
  if (child && child.exitCode === null && !child.killed) {
    const exited = once(child, "exit");
    child.stdin.end();
    await exited;
  }
};
async function api(path, method = "GET", body) {
  const response = await fetch(base + path, {
    method,
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw Error(path + " HTTP " + response.status);
  return response.status === 204 ? {} : response.json();
}
async function connect(entry) {
  assert.equal(entry.command, node);
  assert.equal(entry.args[0], join(runtime, "dist/desktop/mcp/bridge.js"));
  const transport = new StdioClientTransport(entry);
  client = new Client({ name: "d4-smoke", version: "1.0.0" });
  await client.connect(transport);
  return client;
}
try {
  await pg.exec(
    "CREATE SCHEMA sales; CREATE TABLE sales.orders(id bigint PRIMARY KEY, total numeric(16,4));" +
      "INSERT INTO sales.orders VALUES(9007199254740993, 123.4500);" +
      "CREATE TABLE sales.refunds(id int); CREATE ROLE fixture_reader LOGIN;" +
      "GRANT USAGE ON SCHEMA sales TO fixture_reader; GRANT SELECT ON ALL TABLES IN SCHEMA sales TO fixture_reader;" +
      "SET ROLE fixture_reader;"
  );
  await db.start();
  await start();
  const connection = {
    engine: "postgres",
    host: "127.0.0.1",
    port: Number(db.getServerConn().split(":").at(-1)),
    user: "fixture_reader",
    password: "local-only",
    database: "postgres",
    analysisScopes: ["sales"],
  };
  const name = "销售分析库";
  const profile = await api("/v1/connections/profiles/" + name, "PUT", { connection });
  await api("/v1/connections/profiles/客户服务数据", "PUT", {
    connection: { ...connection, environment: "non_production" },
  });
  const { session } = await api("/v1/sessions", "POST", { profile: name });
  const contexts = "/v1/sessions/" + session.session_id + "/business-context";
  for (const title of ["退款与取消订单规则", "订单金额与支付口径", "内部核对手册"]) {
    await api(contexts, "POST", {
      name: title,
      content: "仅供本机验证\n\n## 口径\n支付金额保留四位小数。\n<img src=x onerror=alert(1)>",
    });
  }
  await api("/desktop/preferences", "PUT", { "data-agent-desktop-intro-v1": "done" });
  browser = isMac ? await webkit.launch() : await chromium.launch({ channel: process.env.D4_BROWSER || "msedge", headless: true });
  const context = await browser.newContext({ viewport: { width: 1366, height: 870 } });
  await context.addInitScript(({ auth, mac, version }) => {
    window.__d4Launch = auth;
    window.__d4Platform = mac ? "macos" : "windows";
    window.__d4Version = version;
    if (mac) Object.defineProperty(navigator, "platform", { value: "MacIntel" });
    // Capture the copied bytes in this isolated page. Never touch the system clipboard.
    let clipboard;
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async v => {
          clipboard = v;
        },
        readText: async () => clipboard,
      },
    });
  }, { auth: token, mac: isMac, version: require("../package.json").version });
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", e => errors.push(e.message));
  const at = s => page.locator(s);
  const click = async s => at(s).click();
  const byName = label => page.getByRole("button", { name: label, exact: true });
  await page.goto(base, { waitUntil: "domcontentloaded" });
  if (await at("#dBack").isVisible()) await click("#dBack");
  await at(".db-tabs").waitFor({ timeout: 25000 });
  if (isMac) {
    const { macWorkspace, macAnalysis } = await import("./webkit-workspace.mjs");
    await macWorkspace(page, shot, name);
    await macAnalysis(page, shot, session);
  }
  const openMcp = async () => {
    await click("#dMenu");
    await click("#dMcp");
  };
  const cancel = at(".mp-foot").getByRole("button", { name: "取消", exact: true });
  const closed = () => at(".mp-manager").waitFor({ state: "hidden" });
  await openMcp();
  await at(".mp-art").waitFor();
  await shot("01-empty");
  await click("#mpNew");
  await cancel.click();
  await closed();
  await openMcp();
  await click("#mpService");
  await page.locator("#mpService[aria-checked=true]").waitFor();
  await click("#mpNew");
  await at("#mpClientName").fill("Codex");
  await click(".mp-add-asset");
  await page.locator(".mp-pick").filter({ hasText: name }).click();
  assert.equal(await at("[data-mode=documents]").getAttribute("aria-pressed"), "true");
  assert.equal(await at(".mp-doc-list input:checked").count(), 0);
  await click("[data-mode=confirm]");
  await at(".mp-scope-list input").check();
  await page.getByText("请选择允许访问的表", { exact: true }).waitFor();
  await byName("限定表").click();
  await page.locator(".mp-choices label").filter({ hasText: "sales.orders" }).click();
  await shot("02-tables");
  await byName("确认选择").click();
  await page.locator(".mp-doc-list label").filter({ hasText: "订单金额" }).click();
  await page.locator(".mp-doc-list .mp-line").filter({ hasText: "订单金额" }).locator(".mp-link").click();
  await page.getByText(/支付金额保留四位小数/).waitFor();
  assert.equal(await at(".mp-preview img").count(), 0);
  await page.keyboard.press("Escape");
  await shot("03-grants");
  await click("#mpSave");
  await at(".mp-config .mp-code")
    .getByText(/D4T4GENT_MCP_TOKEN/)
    .waitFor();
  assert.ok(!(await at(".mp-config .mp-code").innerText()).includes("d4v1."));
  await shot("04-config");
  await byName("显示密钥").click();
  assert.ok((await at(".mp-config .mp-code").innerText()).includes("d4v1."));
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  assert.ok(!(await at(".mp-config .mp-code").innerText()).includes("d4v1."));
  await byName("通用 JSON").click();
  await byName("复制完整配置").click();
  await page.getByText(/已复制含密钥/).waitFor();
  const json = await page.evaluate(() => navigator.clipboard.readText());
  const entry = Object.values(JSON.parse(json).mcpServers)[0];
  await page.keyboard.press("Escape");
  // Cancel should dismiss the manager, including when no fields have changed.
  assert.ok(await at("#mpSave").isDisabled());
  await cancel.click();
  await closed();
  await openMcp();
  const documentGrant = at(".mp-doc-list label").filter({ hasText: "订单金额" }).locator("input");
  await documentGrant.uncheck();
  await cancel.click();
  await at(".d-ask").getByText(/放弃尚未保存的 MCP 授权更改/).waitFor();
  await click('.d-ask [value="cancel"]');
  assert.ok(await at(".mp-manager").isVisible());
  assert.equal(await documentGrant.isChecked(), false);
  await cancel.click();
  await click('.d-ask [value="ok"]');
  await closed();
  await openMcp();
  assert.ok(await documentGrant.isChecked());
  await connect(entry);
  await page.locator(".mp-client-state").getByText("已连接").waitFor();
  const { assets } = (await client.callTool({ name: "list_assets", arguments: {} })).structuredContent;
  assert.equal(assets[0].asset_id, profile.profile.id);
  assert.equal(assets[0].document_count, 1);
  const asset = { asset_id: profile.profile.id };
  const [shared] = (await client.callTool({ name: "list_documents", arguments: asset })).structuredContent.documents;
  assert.equal(shared.name, "订单金额与支付口径");
  const tables = (await client.callTool({ name: "search_tables", arguments: asset })).structuredContent.tables;
  assert.deepEqual(
    tables.map(t => t.name),
    ["orders"]
  );
  const args = { asset_id: assets[0].asset_id, sql: "SELECT id, total\nFROM sales.orders\nORDER BY id" };
  const result = client.callTool({ name: "execute_query", arguments: args });
  await click(".mp-pending");
  await byName("仅允许本次").waitFor();
  assert.deepEqual(portEvent, { mcpPending: true }, "only a fixed signal should reach the desktop shell");
  await shot("05-approve");
  await byName("仅允许本次").click();
  assert.deepEqual((await result).structuredContent.rows, [["9007199254740993", "123.4500"]]);
  await byName("访问限制").click();
  await shot("06-limits");
  await byName("调用记录").click();
  await at(".mp-history").waitFor();
  await shot("07-activity");
  await page.keyboard.press("Escape");
  await at(".asset-connection").filter({ hasText: name }).first().locator(".asset-more").first().click();
  await page.getByRole("menuitem", { name: "MCP 授权" }).click();
  await at(".mp-scope-list input").waitFor();
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  for (const width of [1280, 800, 670, 390]) {
    await page.setViewportSize({ width, height: width === 1280 ? 800 : 620 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const issues = await page.evaluate(() =>
      Array.from(
        document.querySelectorAll(
          ".mp-manager, .mp-main, .mp-scroll, .mp-layout, .mp-grant-body, .mp-modes, .mp-foot"
        )
      )
        .filter(n => n.scrollWidth > n.clientWidth + 2)
        .map(n => n.className)
    );
    await shot("08-dark-" + width);
    assert.deepEqual(issues, [], "horizontal overflow at " + width);
  }
  await page.setViewportSize({ width: 1366, height: 870 });
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
  await page.keyboard.press("Escape");
  await api(contexts + "/" + shared.document_id, "PUT", { name: shared.name, content: "新版本的支付口径" });
  assert.ok(
    (await client.callTool({ name: "read_document", arguments: { ...asset, document_id: shared.document_id } }))
      .isError
  );
  await openMcp();
  await page.getByText("已更新，需重选", { exact: true }).waitFor();
  assert.equal(await at(".mp-doc-list input:checked").count(), 0);
  await shot("09-document-revision");
  await page.locator(".mp-doc-list label").filter({ hasText: shared.name }).click();
  await click("#mpSave");
  await page.getByText(/授权已更新/).waitFor();
  await client.close();
  await connect(entry);
  const revised = await client.callTool({
    name: "read_document",
    arguments: { ...asset, document_id: shared.document_id },
  });
  assert.equal(revised.structuredContent.markdown, "新版本的支付口径");
  await click("#mpNew");
  await at("#mpClientName").fill("文档助手");
  await click(".mp-add-asset");
  await page.locator(".mp-pick").filter({ hasText: name }).click();
  await page.locator(".mp-doc-list label").filter({ hasText: "退款" }).click();
  await click("#mpSave");
  await at(".mp-config .mp-code")
    .getByText(/D4T4GENT_MCP_TOKEN/)
    .waitFor();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await at(".asset-connection").filter({ hasText: name }).first().locator(".asset-more").first().click();
  await page.getByRole("menuitem", { name: "MCP 授权" }).click();
  await page.getByText("选择要授权的客户端", { exact: true }).waitFor();
  assert.equal(await at(".mp-choose .mp-pick").count(), 2);
  await shot("10-client-scopes");
  await page.locator(".mp-choose .mp-pick").filter({ hasText: "文档助手" }).click();
  await page.locator("[data-mode=documents][aria-pressed=true]").waitFor();
  assert.equal(await at(".mp-doc-list input:checked").count(), 1);
  assert.ok(await page.locator(".mp-doc-list label").filter({ hasText: "退款" }).locator("input").isChecked());
  assert.deepEqual(errors, []);
  await browser.close();
  browser = undefined;
  await stop();
  await start();
  const state = await api("/v1/desktop/mcp");
  assert.ok(state.enabled && state.listening);
  await connect(entry);
  const docs = (await client.callTool({ name: "list_documents", arguments: { asset_id: assets[0].asset_id } }))
    .structuredContent;
  assert.equal(docs.documents.length, 1);
  assert.equal(docs.documents[0].name, shared.name);
  assert.notEqual(docs.documents[0].revision, shared.revision);
  await api("/v1/desktop/mcp/service", "PUT", { enabled: false, revision: state.revision });
  console.log(
    "PASS MCP UI, cancel and discard, clipboard, approval, precise SQL, narrow windows, per-client document revisions and restart"
  );
} catch (error) {
  console.error("Browser errors", errors);
  if (browser && page) await shot("failure").catch(() => {});
  throw error;
} finally {
  clearTimeout(timeout);
  await browser?.close();
  await stop();
  await db.stop();
  await pg.close();
  if (data.startsWith(join(tmpdir(), "d4-mcp-qa-"))) rmSync(data, { recursive: true, force: true });
}
