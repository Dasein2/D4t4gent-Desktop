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
