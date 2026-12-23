// Run only against a fresh, isolated browser-fixture.ts demo using playwright-cli run-code --filename.
async page => {
  if (!/^http:\/\/127\.0\.0\.1:\d+\/demo$/.test(page.url()) || !(await page.title()).includes("本地交互演示"))
    throw Error("Open the synthetic local demo first");
  const views = page.locator("d4-analysis[data-iui]");
  const first = views.first();
  const published = view => view.locator(".iu-head:not([data-pending])").waitFor({ state: "attached", timeout: 25000 });
  const input = page.getByRole("textbox", {name: "分析目标"});
  async function ask(question) {
    const index = await views.count();
    await input.fill(question);
    await page.locator("#btnSend:enabled").waitFor();
    await input.press("Enter");
    const next = views.nth(index);
    await next.locator(".iui-root").first().waitFor({timeout: 20000});
    return next;
  }

  async function verifyEvidence(button, value, sourceRow) {
    await button.click();
    const dialog = page.getByRole("dialog", {name: "数值来源"});
    await dialog.locator(".value-number").filter({hasText: value}).waitFor();
    await dialog.locator("tbody td.value-target").filter({hasText: value}).waitFor();
    await dialog.locator(".value-row").filter({hasText: sourceRow}).waitFor();
    await dialog.getByRole("button", {name: "关闭", exact: true}).click();
  }

  await published(first);
  if (await views.count() !== 1) throw Error("Start a fresh demo for this check");
  const figure = first.locator(".iui-root .d4-figure");
  const canvas = figure.locator(".d4-plot canvas").first();
  await canvas.waitFor();
  await figure.getByRole("button", {name: "下一项"}).click();
  await first.getByRole("slider", {name: "客单价变化百分比"}).press("ArrowRight");
  const estimate = first.locator(".iui-root [aria-live='polite']").filter({hasText: "438275.57"});
  await estimate.waitFor();
  await first.getByText("已保存", {exact: true}).waitFor();
  await first.screenshot({path: ".tmp/iui-forecast.png"});
  await verifyEvidence(figure.locator(".d4-readout button"), "135487", "广告");
  await figure.getByRole("button", {name: "表格", exact: true}).click();
  await verifyEvidence(figure.locator("d4-live-table .iu-selected button").filter({hasText: "135487"}), "135487", "广告");
  await figure.getByRole("button", {name: "折线图", exact: true}).click();
  await canvas.waitFor();
  await estimate.waitFor();
  await page.reload();
  await estimate.waitFor();
  await figure.locator(".d4-readout").filter({hasText: "广告"}).waitFor();

  // Move a real UI SDK control before the second widget arrives. The final
  // snapshot should preserve the reader's input and the surrounding prose.
  const second = await ask("讲解复利");
  const years = second.getByRole("slider", {name: "投资年数"});
  await years.waitFor({state: "attached"});
  if (!await second.locator(".iu-head[data-pending]").count()) throw Error("Missing interactive preview");
  await years.press("ArrowRight");
  await published(second);
  await second.locator(".web-prose").nth(2).waitFor();
  const sequence = await second.locator(".iu-content").evaluate(el =>
    Array.from(el.children, c => c.classList.contains("web-prose") ? "text" : "view").join());
  if (sequence !== "text,view,text,view,text") throw Error("Incorrect answer order");
  await second.getByText("1710.34 元", {exact: true}).waitFor();
  await second.getByRole("button", {name: "查看单利"}).click();
  await second.getByText("单利 1,500.00 元", {exact: true}).waitFor();

  const examples = await ask("你能画什么图");
  await published(examples);
  async function verifyPlot(name, shape, count, labels, keyboard = false) {
    const tab = examples.getByRole("button", {name, exact: true});
    if (keyboard) await tab.press("Enter");
    else await tab.click();
    const svg = examples.getByRole("img", {name, exact: true});
    await svg.waitFor();
    const rendered = await svg.evaluate((plot, {shape, count, labels}) => {
      const marks = plot.querySelectorAll(shape);
      const texts = plot.querySelectorAll("text");
      return marks.length === count && texts.length === labels && [...marks, ...texts].every(node => {
        const box = node.getBoundingClientRect();
        return box.width > 0 && box.height > 0;
      });
    }, {shape, count, labels});
    if (!rendered) throw Error("Missing SVG marks or labels in " + name);
  }
  await verifyPlot("柱状", "rect", 3, 3);
  await verifyPlot("环形占比", "circle", 4, 3);
  await verifyPlot("雷达", "polygon", 5, 6);
  const mixed = await ask("退款演练，画出净收入柱状图和饼图");
  await published(mixed);
  await mixed.locator(".d4-figure[data-kind='bar'] .d4-plot canvas").first().waitFor();
  const fallback = mixed.locator(".d4-figure[data-kind='table']");
  await fallback.locator(".d4-note").filter({hasText: "已展示原始数据"}).waitFor();
  await fallback.locator("d4-live-table").filter({hasText: "-20"}).waitFor();
  if (await views.locator("iframe").count()) throw Error("A new IUI answer mounted a legacy frame");
  const before = page.viewportSize();
  try {
    await page.setViewportSize({width: 390, height: 844});
    await verifyPlot("柱状", "rect", 3, 3, true);
    await mixed.screenshot({path: ".tmp/iui-mobile.png"});
    if (await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)
      || await views.locator(".iui-root").evaluateAll(roots => roots.some(r => r.scrollWidth > r.clientWidth + 1)))
      throw Error("A surface overflows a narrow viewport");
  } finally { if (before) await page.setViewportSize(before); }
  return {sequence, verified: ["438275.57", "1710.34", "1,500.00"], svg: ["bar","donut","radar"],
    evidence: ["chart", "table"], recovered: "bar+table", mobileWidth: 390};
}
