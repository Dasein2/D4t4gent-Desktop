/** Scripted model only. The local database, authorization, stream and browser are real. */
export const demoQuestion = "比较各渠道收入。如果只改变一个渠道的客单价，总收入会怎样？";
const block = (raw: string) => "\n\n```d4-iui\n" + raw.trim() + "\n```\n\n";
const channelSQL = "SELECT channel, sum(amount) AS sales FROM revenue GROUP BY channel ORDER BY sales DESC";

function slider(key: string, label: string, min: number, max: number, step = 1) {
  return `<Slider min={${min}} max={${max}} step={${step}} bind:value={${key}}>
  <SliderControl>
    <SliderTrack><SliderIndicator /><SliderThumb aria-label="${label}" /></SliderTrack>
  </SliderControl>
</Slider>`;
}

const forecast = `
<state price={10} />
<card>
  <Chart type="bar" x="channel" y="sales" title="渠道收入 · 美元" />
  <divider />
  <row><title>调整{cell("channel", selected)}渠道的客单价</title><badge>{price > 0 ? "+" : ""}{price}%</badge></row>
  ${slider("price", "客单价变化百分比", -30, 50)}
  <text color="muted">预计总收入（美元）</text>
  <text size="xl" weight="semibold" tabular aria-live="polite">{add(total("sales"), change(cell("sales", selected), price))}</text>
  <details><summary>查看计算口径</summary>只改变所选渠道的客单价，订单量和其他渠道保持不变。</details>
</card>`;

const compound = `
<state years={10} />
<card>
  <row><title>投资年数</title><badge>{years} 年</badge></row>
  ${slider("years", "投资年数", 1, 30)}
  <text color="muted">复利期末金额</text>
  <text size="xl" weight="semibold" tabular aria-live="polite">{round(1000 * Math.pow(1.05, years), 2)} 元</text>
</card>`;

const simple = `
<state simple={false} />
<card>
  <text size="lg" weight="semibold" aria-live="polite">{simple ? "单利 1,500.00 元" : "复利 1,628.89 元"}</text>
  <button on:click={simple = !simple}>{simple ? "查看复利" : "查看单利"}</button>
</card>`;

const breakEven = `
<state cost={6000} />
<card>
  <row><title>固定成本</title><badge>{cost} 元</badge></row>
  ${slider("cost", "固定成本", 1000, 10000, 100)}
  <text>预计保本销量 <strong>{ceil(cost / 40)} 件</strong></text>
</card>`;

// Generate the sample geometry here. The surface only needs a scalar choice and conditional SVG.
const colors = ["#3478ed", "#099c92", "#df9731"];
const labels = ["甲", "乙", "丙"];
const values = [50, 30, 20];
const axes = ["质量", "速度", "成本", "稳定性", "易用性", "覆盖率"];
const angle = (i: number) => i * Math.PI / 3;
function radar(points: number[]) {
  return points.map((v, i) => [200 + v * Math.sin(angle(i)), 116 - v * Math.cos(angle(i))].join(",")).join(" ");
}

const chartExamples = `
<state mode={0} />
<card>
  <row>
    <button aria-pressed={mode == 0} on:click={mode = 0}>柱状</button>
    <button aria-pressed={mode == 1} on:click={mode = 1}>环形占比</button>
    <button aria-pressed={mode == 2} on:click={mode = 2}>雷达</button>
  </row>
  <svg viewBox="0 0 400 232" width="400" fill="currentColor" role="img" aria-label={mode == 0 ? "柱状" : mode == 1 ? "环形占比" : "雷达"}>
    {#if mode == 0}
      <line x1="26" x2="374" y1="190" y2="190" stroke="currentColor" opacity="0.3" />
      ${values.map((v, i) => `<rect x="${54 + i*116}" y="${190 - v*3}" width="60" height="${v*3}" rx="4" fill="${colors[i]}" />
      <text x="${84 + i*116}" y="212" text-anchor="middle">${labels[i]} · ${v}</text>`).join("\n")}
    {:else if mode == 1}
      <circle cx="114" cy="116" r="72" fill="none" stroke="currentColor" stroke-width="24" opacity="0.1" />
      ${values.map((v, i) => `<circle cx="114" cy="116" r="72" fill="none" stroke="${colors[i]}" stroke-width="24" pathLength="100"
        stroke-dasharray="${v} 100" stroke-dashoffset="${[0,-50,-80][i]}" transform="rotate(-90 114 116)" />
      <rect x="246" y="${72 + i*35}" width="12" height="12" rx="3" fill="${colors[i]}" />
      <text x="268" y="${84 + i*35}">${labels[i]} · ${v}%</text>`).join("\n")}
    {:else}
      ${[20, 40, 60, 80].map(r => `<polygon points="${radar(axes.map(() => r))}" fill="none" stroke="currentColor" opacity="0.25" />`).join("\n")}
      <polygon points="${radar([66,43,71,58,62,45])}" fill="#3478ed" fill-opacity=".18" stroke="#3478ed" stroke-width="2" />
      ${axes.map((name, i) => `<text x="${200 + 126*Math.sin(angle(i))}" y="${121 - 100*Math.cos(angle(i))}" text-anchor="middle">${name}</text>`).join("\n")}
    {/if}
  </svg>
</card>`;

export function demoSteps(text: string, id: string | undefined, daily: string, top: string) {
  if (/图表示例|能画什么图/.test(text))
    return [{content: "点击切换图形。以下为示意数据。" + block(chartExamples)}];
  if (/复利|讲解/.test(text)) return [{content: "以本金 1,000 元、年利率 5% 为例，复利会把每年新增的利息继续投入。" + block(compound)
    + "**同样存十年，两种算法差多少？** 单利只按本金计息，点一下就能对照。" + block(simple) + "时间越长，利息再投资的影响越明显。"}];
  if (/保本|盈亏/.test(text)) return [{content: "每件产品贡献 40 元时，可以调整固定成本来估算保本销量。" + block(breakEven)}];
  if (/退款演练/.test(text)) return [
    {name: "query_execute", args: {sql: "SELECT '甲' AS channel, 120 AS net UNION ALL SELECT '乙', -20"}},
    {content: "渠道乙的退款超过了收入，净额为负，无法展示为整体占比。" + block(`data ${id} ["channel","net"]
<Chart type="bar" x="channel" y="net" title="净收入" />
<Chart type="pie" x="channel" y="net" title="各渠道净收入占比" />`)},
  ];
  const timeline = /趋势|每日|折线/.test(text);
  const ref = id + "#row=" + (timeline ? 34 : 0) + "&col=1";
  const prose = (timeline ? "最后一天的收入为 16915 美元" : "自然渠道的收入最高，为 " + top + " 美元") + "（" + ref + "）。";
  const pie = /饼图|占比/.test(text);
  const fields = timeline ? '["day","income","自然","广告","推荐"]' : '["channel","sales"]';
  const ui = timeline ? '<Chart type="line" x="day" y="自然,广告,推荐" title="每日收入 · 美元" />'
    : pie ? '<Chart type="donut" x="channel" y="sales" title="渠道收入 · 美元" />'
    : /表格/.test(text) ? '<DataTable title="渠道收入 · 美元" />' : forecast;
  return [
    {name: "analysis_plan", args: {kind: "descriptive", delivery: "report", scope_status: "ready", metric: "收入", definition_basis: "合成收入明细，美元"}},
    {name: "query_execute", args: {sql: timeline ? daily : channelSQL}},
    {content: /只要|只给|不要交互|纯文字/.test(text) ? prose : prose + block("data " + id + " " + fields + "\n" + ui)
      + (ui === forecast ? "选择上方渠道，拖动滑块观察总收入的变化。" : "")},
  ];
}
