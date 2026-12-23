const el = (tag, text, cls) => { const node = document.createElement(tag); if (text !== undefined) node.textContent = text; if (cls) node.className = cls; return node; };
const button = (label, click, cls = "ghost") => { const b = el("button", label, cls); b.type = "button"; b.onclick = click; return b; };
const signed = value => value === null ? "—" : value.startsWith("-") ? "−" + value.slice(1) : value === "0" ? "0" : "+" + value;

export function createBusinessReports({ api, openRef }) {
  async function render(host, id, { signal } = {}) {
    if ([...host.querySelectorAll("[data-business-result]")].some(n => n.dataset.businessResult === id)) return;
    const card = el("section", undefined, "business-report");
    card.dataset.businessResult = id;
    card.append(el("p", "正在读取已保存的分析结果…", "muted"));
    // Put the result before the transcript/activity; the chat stays available for follow-ups.
    host.prepend(card);
    try {
      const report = await api(`/v1/results/${encodeURIComponent(id)}/business-report`, { signal });
      if (!signal?.aborted) mount(card, report);
    } catch (error) {
      if (!signal?.aborted) card.replaceChildren(el("p", `无法读取结果：${error.message}`));
    }
  }

  function mount(card, report) {
    const { metric, days, dimension, request } = report;
    const dateRange = w => `${w.start} 至 ${w.end}（不含）`;
    const status = { verified: "✓ 已核验", limited: "◐ 限定范围", unconfirmed: "⚠ 待确认" }[report.status];
    const heading = el("h2", metric.label);
    const context = el("p", `${status} · ${dateRange(request.window)} · ${report.timezone}${request.comparison ? ` · 对比 ${dateRange(request.comparison)}` : ""}`, "muted");
    const definition = el("details");
    definition.append(el("summary", "指标口径与执行范围"), el("p", metric.definition), el("p", `负责人：${metric.owner} · 签认：${report.reviewer} · 版本：${report.version}`),
      el("p", `完整覆盖至：${report.complete_through ?? "待核验"} · 执行时间：${report.executed_at ?? "—"} · 结果：${report.result_id}`),
      el("p", report.tables.map(t => `${t.schema}.${t.name}（${t.grain}；键：${t.keys.join("、")}）`).join("；")));
    if (report.relations.length) {
      const list = el("ul");
      for (const r of report.relations) list.append(el("li", `${r.from} (${r.fromFields.join("、")}) → ${r.to} (${r.toFields.join("、")}) · ${r.purpose} · ${r.cardinality}；依据：${r.source}${r.check ? `（${dateRange(r.check.window)}，${r.check.inputRows} → ${r.check.outputRows} 行，重复 ${r.check.duplicateKeys}，未匹配 ${r.check.unmatchedRows}）` : ""}`));
      definition.append(el("p", "涉及的表关系"), list);
    }
    const headline = el("p", undefined, "business-headline");
    const reasons = el("p", report.reasons.join("；"), "muted");
    const select = el("select"); select.setAttribute("aria-label", "选择观察日期");
    for (const d of days) { const opt = el("option", d.day); opt.value = d.day; select.append(opt); }
    const controls = el("div", undefined, "business-actions");
    const layout = el("div", undefined, "business-values");
    const channels = el("div", undefined, "business-channels");
    let index = Math.max(0, days.findLastIndex(d => d.current)), selectedChannel;
    select.selectedIndex = index;
    if (request.grain === "day" && days.length > 1) controls.append(select);
    layout.append(channels);
    card.replaceChildren(heading, context, headline, controls, layout, reasons, definition);
    const cell = (label, datum, unit = metric.unit) => datum ? button(`${label}${datum.value} ${unit}`, () => openRef(datum.ref)) : el("span", `${label}—`);
    function breakdown(label, current, previous, change, currentDay, previousDay, deductions = []) {
      const dlg = el("dialog", undefined, "object-dialog business-evidence");
      dlg.setAttribute("aria-label", `${label}数值来源`);
      const head = el("header"); head.append(el("h2", label), button("关闭", () => dlg.close()));
      dlg.append(head);
      const values = el("div", undefined, "business-operands");
      for (const [day, entry] of [[currentDay, current], [previousDay, previous]]) {
        if (!day) continue;
        const side = el("section"); side.append(el("strong", day), cell("", entry?.value));
        if (entry?.numerator) side.append(cell(deductions.length || entry.deduction_count !== null ? "支付：" : "分子：", entry.numerator, deductions.length || entry.deduction_count !== null ? metric.unit : ""));
        if (entry?.denominator) side.append(cell(entry.deduction_count !== null ? "退款：" : "分母：", entry.denominator, entry.deduction_count !== null ? metric.unit : ""));
        values.append(side);
      }
      dlg.append(values);
      if (change !== null && current?.value && previous?.value) dlg.append(el("p", `${current.value.value} − ${previous.value.value} = ${change.replace(/^-/, "−")} ${report.measure === "ratio" && report.ratio_multiplier === 100 ? "个百分点" : metric.unit}`, "business-headline"));
      else if (current?.numerator && current?.denominator && current.deduction_count !== null) dlg.append(el("p", `${current.numerator.value} − ${current.denominator.value} = ${current.value.value} ${metric.unit}`, "business-headline"));
      deductions.forEach((datum, i) => dlg.append(cell(`退款 ${datum.label ?? i + 1}：`, datum)));
      dlg.append(el("p", "差额反映增减构成，不能单独证明原因。点操作数查看结果行、SQL 和执行时间。", "muted"));
      document.body.append(dlg); dlg.addEventListener("close", () => dlg.remove(), { once: true }); dlg.showModal();
    }

    function update() {
      const d = days[index];
      if (!d) return;
      const deltaUnit = report.measure === "ratio" && report.ratio_multiplier === 100 ? "个百分点" : metric.unit;
      const delta = d.change === null ? "" : `，${request.comparison ? "较对比期" : "较前日"}${d.change === "0" ? "持平" : `${d.change.startsWith("-") ? "减少" : "增加"} ${d.change.replace(/^-/, "")} ${deltaUnit}`}${d.comparison_zero ? "（基期为 0，不计算相对变化率）" : ""}`;
      headline.replaceChildren(d.current ? button(`${d.current.value.value} ${metric.unit}${delta}`, () => breakdown(metric.label, d.current, d.comparison, d.change, d.day, d.comparison_day, d.deductions), "ghost business-total")
        : el("span", report.empty ? "该范围未返回数据（不等于零）" : "该日期没有可展示的总数"));
      channels.replaceChildren();
      if (dimension) channels.append(el("h3", `${dimension.label}${d.breakdown_comparable ? "增减" : "明细"}`));
      if (dimension && !dimension.additive) channels.append(el("p", "各组不可加总；点分组查看数值及可用的分子、分母。", "muted"));
      if (dimension && !d.channels.length) channels.append(el("p", "该日期无已保存分组。", "muted"));
      for (const c of d.channels) {
        const b = button(undefined, () => {
          selectedChannel = c.key;
          for (const peer of channels.querySelectorAll(".business-channel")) peer.setAttribute("aria-pressed", String(peer === b));
          breakdown(c.label, c.current, c.comparison, c.change, d.day, d.comparison_day);
        }, "business-channel");
        b.setAttribute("aria-pressed", String(selectedChannel === c.key));
        b.append(el("span", c.label));
        if (d.breakdown_comparable) {
          b.append(el("strong", `${signed(c.change)} ${metric.unit}`));
        } else b.append(el("strong", `${c.current?.value?.value ?? "—"} / ${c.comparison?.value?.value ?? "—"} ${metric.unit}`));
        channels.append(b);
      }
    }
    select.onchange = () => { index = select.selectedIndex; selectedChannel = undefined; update(); };
    update();

  }
  return render;
}
