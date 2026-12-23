export const liveExample = [
  'data ["channel","sales"]',
  "const [selected,setSelected] = useState(0)",
  "const [changePct,setChange] = useState(10)",
  "const base = rows[selected][1]",
  "const total = sum(rows.map(r=>r[1]))",
  '<box>',
  '  <bars labels={rows.map(r=>r[0])} values={rows.map(r=>r[1])} value={selected} onChange={setSelected}/>',
  '  <row><cell row={selected} field="sales" label="该渠道基准"/><metric label="该渠道模拟收入" value={adjust(base,changePct)}/><metric label="全渠道模拟总额" value={add(total,change(base,changePct))}/></row>',
  '  <slider label="客单价变化" unit="%" min={-20} max={30} value={changePct} onChange={setChange}/>',
  '  <note>只调整选中渠道。订单量及其他渠道收入保持不变。</note>',
  '</box>',
].join("\n");
