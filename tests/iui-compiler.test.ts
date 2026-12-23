import { parse as parseServer } from "@open-intelligent-ui/core";
import { parse as parseBrowser } from "../web/presentation/iui/upstream/core/src/markup/index.js";
import assert from "node:assert/strict";
import { it } from "node:test";
import { AppError } from "../src/errors.js";
import { livePrefixLength, splitLiveAnswer, WEB_LIMIT } from "../src/presentation/live/answer-envelope.js";
import { liveBindings, liveState } from "../src/presentation/live/protocol.js";
import { compileWeb, validateFigures } from "../src/presentation/live/web.js";

const first = "res_abcdefgh", second = "res_ijklmnop";
const fields = ["region", "amount"];
const sources = new Map([[first, fields], [second, fields]]);
const header = (id = first, projection = fields) => "data " + id + " " + JSON.stringify(projection) + "\n";
const block = (source: string, closed = true) => ({ source, closed, at: 0, iui: true });
const fence = (body: string, lang = "d4-iui") => "\n\x60\x60\x60" + lang + "\n" + body + "\n\x60\x60\x60\n";
const bar = '<Chart type="bar" x="region" y="amount"/>';
const compile = (...parts: string[]) => compileWeb(parts.map(s => block(s)), undefined, false, sources);

it("keeps the packaged server and the vendored renderer on the same markup semantics", () => {
  const raw = '<state pct={-5}/><card><Chart chartType="bar" xField="region" yKey="amount" color="blue"/>' +
    '<button on:click={pct += 1}>+1</button>{#if pct > 0}<text>{pct}%</text>{/if}</card>';
  const compiled = compile(header() + raw).web![0]!;
  assert.equal(compiled.figures[0]?.kind, "bar");
  for (const source of [raw, compiled.iui!, raw.slice(0,-12)])
    assert.deepEqual(parseBrowser(source, {streaming:true}), parseServer(source, {streaming:true}));
});

it("holds split IUI fences out of prose, preserves insertion offsets and refuses mixed protocols", () => {
  const intro = "按区域比较📊";
  const text = intro + fence(header() + bar) + "明细如下" + fence("<DataTable/>", "iui");
  for (let n = intro.length + 1; n <= text.length; n++) {
    const chunk = text.slice(0, n);
    assert.equal(chunk.slice(0, livePrefixLength(chunk)).trim(), intro);
  }
  const answer = splitLiveAnswer(text);
  assert.equal(answer.prose, intro + "\n\n明细如下");
  assert.deepEqual(answer.web?.map(b => [b.iui, b.closed, b.at]), [[true,true,intro.length],[true,true,answer.prose.length]]);
  assert.equal(splitLiveAnswer(text + fence("<div/>", "d4-html")).issue, "header_conflict");
  assert.equal(splitLiveAnswer(text + fence("<text/>", "d4-ui")).issue, "header_conflict");
  assert.equal(splitLiveAnswer(fence(bar,"html")).web, undefined);
});

it("previews an incomplete widget, requires a closed final fence and isolates malformed optional markup", () => {
  const tail = header() + "<card>" + bar + "<text>趋势";
  const part = block(tail, false);
  const preview = compileWeb([part], undefined, true, sources);
  assert.equal(preview.web![0]!.pending, true);
  assert.match(preview.web![0]!.iui!, /<ResultView slot="0"\/>/);
  assert.throws(() => compileWeb([part], undefined, false, sources), AppError);
  assert.equal(compile(tail).web![0]!.iui, '<ResultView slot="0"/>');
  const final = compile(tail + "</text></card>").web![0]!;
  assert.equal(final.iui, '<card><ResultView slot="0"/><text>趋势</text></card>');
  assert.deepEqual([final.js, final.css, final.html], ["","",""]);
});

it("denies external resources, scripts, host actions and caller-authored result slots even in previews", () => {
  const invalid = [
    '<box hidden><DataTable/></box>', '<svg><path filter="url(#foo)"/></svg>',
    '<img src="https://example.invalid/image"/>', '<a href="https://example.invalid/">link</a>',
    '<svg><rect fill="url(#paint)"/></svg>', '<div style="display:none">hidden</div>',
    '<style>p{color:red}</style>', '<box>before</box><script>blocked()</script>',
    '<query tool="results"/>', '<Button on:click={call("fetch")}>open</Button>',
    '<button on:click={send("message")}>send</button>', '<text>{window.location}</text>',
    '<text>{Math.random()}</text>', '<text>{total(open("url"))}</text>',
    '<ResultView slot="0"/>', '<Chart type="bar" y="amount" data="values"/>',
    '<DataTable><text>untrusted rows</text></DataTable>', '{#if true}<DataTable/>{/if}',
  ];
  for (const source of invalid) {
    for (const preview of [false,true]) {
      const part = block(header() + bar + source, !preview);
      assert.throws(() => compileWeb([part], undefined, preview, sources), AppError, source);
    }
  }
});

it("limits writes to each block's own scalar controls, leaving source selection under host control", () => {
  const slider = '<state pct={-2}/><Slider bind:value={pct}/><button on:click={pct += 1}>+1</button>';
  const out = compile(header() + bar + slider + '<text>{adjust(cell("amount",selected),pct)}</text>', slider);
  const [a,b] = out.web!.map(v => v.inputs.pct!);
  assert.notEqual(a,b);
  assert.deepEqual(out.states, {[a!]:-2,[b!]:-2,selected:0});
  assert.equal(liveState(out.states, {[a!]:5}, 2)?.[a!], 5);
  assert.equal(liveState(out.states, {selected:2}, 2), undefined);
  assert.equal(liveState(out.states, {[a!]:"5"}, 2), undefined);
  for (const source of [
    '<state selected={1}/><text>ok</text>', '<state persist n={1}/><text>ok</text>',
    '<button on:click={selected=1}>go</button>', '<Slider bind:value={undeclared}/>',
    '<state n={0}/><text>{n+=1}</text>', '<state n={0}/><state n={1}/><text>{n}</text>',
  ]) assert.throws(() => compile(source), AppError, source);
});

it("resolves two identical projections by block and never guesses an ambiguous result or slot", () => {
  const local = compile(header(first) + bar, header(second) + bar + "<DataTable/>");
  assert.deepEqual(liveBindings(local).map(b => b.id), [first,second]);
  assert.deepEqual(local.web!.map(b => b.figures.map(f => f.dataset)), [[0],[1,1]]);
  const both = header(first) + header(second);
  const explicit = compile(both + '<DataTable dataset="1"/>' + bar.replace("type=", 'dataset={0} type='));
  assert.deepEqual(explicit.web![0]!.figures.map(f => f.dataset), [1,0]);
  for (const source of [
    both + bar, both + '<DataTable dataset="2"/>', 'data ["region","amount"]\n' + bar,
    header("res_unknown1") + bar, header() + header() + bar,
  ]) assert.throws(() => compile(source), AppError, source);
  assert.throws(() => compile(header() + bar, header(first,["amount"]) + "<DataTable/>"), AppError);
});

it("normalizes unambiguous column names, chart aliases and duplicate measures without inventing fields", () => {
  const source = header() + '<Chart type="column" y="AMOUNT, amount" title="甲 > 乙"/>' +
    '<Chart type="doughnut" x="REGION" y="amount"></Chart><Chart type="line" y="missing"/>';
  const result = compile(source).web![0]!;
  assert.deepEqual(result.figures[0], { kind:"bar", x:"region", y:["amount"], title:"甲 > 乙", dataset:0 });
  assert.equal(result.figures[1]!.kind, "donut");
  assert.equal(result.figures[1]!.x, "region");
  assert.equal(result.figures[2]!.fallback, "fields");
  assert.equal(result.iui, '<ResultView slot="0"/><ResultView slot="1"/><ResultView slot="2"/>');
  const columns = ["region","amount","Amount"];
  const ambiguous = compileWeb([block(header(first,columns) + '<Chart type="line" x="region" y="AMOUNT"/>')],
    undefined, false, new Map([[first,columns]]));
  assert.equal(ambiguous.web![0]!.figures[0]!.fallback, "fields");
});

const clickFields = ["add_date", "sid", "click_cnt"];
const clickHeaders = new Map([[first, clickFields], [second, clickFields]]);
const clickSource = header(first, clickFields);
const clicks = (body: string, preview = false) =>
  compileWeb([block(clickSource + body, !preview)], undefined, preview, clickHeaders);

it("binds the 34 by 7 click heatmap in the provider, legacy and static array forms without a repair", () => {
  const rows = Array.from({length: 34 * 7}, (_, i) =>
    ["2026-12-" + (13 + i % 7), "sid_" + Math.floor(i / 7), String(i * 5)]);
  const data = {id:first, fields:clickFields, columns:[0,1,2], rows};
  for (const channels of [
    'y="sid" value="click_cnt"', 'y="sid" z="click_cnt"', 'y="sid,click_cnt"',
    'y={["sid", "click_cnt"]}', 'yField="sid" valueField="CLICK_CNT"',
    'y="sid,click_cnt" value="click_cnt" z="click_cnt"',
    'y="sid" zField="click_cnt" showLegend={true} colors={["blue","red"]} xLabel="日期" yLabel="人物"',
  ]) {
    const markup = '<card><title>按日点击量</title><Chart type="heatmap" dataset="0" x="add_date" ' + channels + '/></card>';
    for (const preview of [true, false]) {
      const out = clicks(markup, preview);
      validateFigures(out,[data]);
      const result = out.web![0]!;
      assert.deepEqual(result.figures, [{kind:"heatmap",dataset:0,x:"add_date",y:["sid","click_cnt"],title:""}], channels);
      assert.equal(result.iui, '<card><title>按日点击量</title><ResultView slot="0"/></card>');
    }
  }
});

it("binds upstream multi-series field arrays without copying any option or confusing a quoted tag boundary", () => {
  const columns = ["add_date","visit_cnt","click_cnt"];
  const markup = '<Chart type="line" x="add_date" y={["visit_cnt", "click_cnt"]} '
    + 'colors={["red","blue"]} title="点击 \\"A\\" > B" /><text>每日对比</text>';
  const program = compileWeb([block(header(first,columns) + markup)],undefined,false,new Map([[first,columns]]));
  const result = program.web![0]!;
  assert.deepEqual(result.figures, [{
    kind:"line",title:'点击 "A" > B',dataset:0,x:"add_date",y:["visit_cnt","click_cnt"],
  }]);
  assert.equal(result.iui, '<ResultView slot="0"/><text>每日对比</text>');
});

it("downgrades a bad channel to its own projected table, even beside other valid plots", () => {
  for (const channels of [
    'y="sid" value="not_projected"', 'y="sid" z="sid"', 'y="sid" value="add_date"',
    'y="sid" value="click_cnt" z="sid"', 'y="sid,click_cnt" value="sid"',
    'y="sid" value="click_cnt" valueField="sid"', 'y="sid" value="click_cnt" xField="sid"',
    'y="sid" value="click_cnt" aggregate="sum"', 'y="sid" value="click_cnt" unexpectedOption="x"',
    'y={["sid", "missing"]}', 'y={["sid", "sid", "click_cnt"]}',
  ]) {
    const out = clicks(
      header(second, clickFields) +
      '<Chart type="bar" dataset="0" x="add_date" value="click_cnt" showLabels={true}/>' +
      '<Chart type="heatmap" dataset="1" x="add_date" ' + channels + '/>' +
      '<Chart type="line" dataset="1" x="add_date" y={["click_cnt"]} series="sid"/>'
    );
    const result = out.web![0]!;
    assert.deepEqual(result.figures.map(f => [f.kind,f.dataset,f.fallback]), [
      ["bar",0,undefined], ["table",1,"fields"], ["line",1,undefined],
    ],channels);
    assert.equal(result.iui, '<ResultView slot="0"/><ResultView slot="1"/><ResultView slot="2"/>');
  }
});

it("never recovers ambiguous datasets, dynamic channel references or embedded resources as a chart", () => {
  for (const extra of [
    'dataset="1"', 'dataset="0" dataset="1"', 'dataset={selected}', 'data="rows"', 'source="res_ijklmnop"',
    'on:click={open("bad")}', 'style="display:none"', 'src="https://example.invalid"', 'href="url"',
    'value={selected}', 'value={cell("click_cnt",0)}', 'y={["sid",selected]}', 'y={["sid",...fields]}',
  ]) {
    for (const preview of [true, false])
      assert.throws(() => clicks('<Chart type="heatmap" x="add_date" y="sid" ' + extra + '/>',preview), AppError,extra);
  }
  assert.throws(() => clicks(header(second,clickFields) +
    '<Chart type="heatmap" x="add_date" y="sid" value="click_cnt"/>'), AppError);
});

it("downgrades only non-plottable IUI figures while preserving projection, source and decimal precision", () => {
  const data = {id:first, fields, columns:[2,5], rows:[["A","-20.50"], ["B","9007199254740993.01"]]};
  const before = structuredClone(data);
  const out = compile(header() + bar + '<Chart type="pie" x="region" y="amount"/><Metric row={7} y="amount"/>');
  validateFigures(out,[data]);
  assert.deepEqual(out.web![0]!.figures.map(f => [f.kind,f.fallback,f.dataset]), [
    ["bar",undefined,0],["table","incompatible",0],["table","incompatible",0],
  ]);
  assert.deepEqual(data,before);
  assert.throws(() => validateFigures(out,[]), AppError);
  const empty = compile(header() + '<Chart type="scatter" x="region" y="amount"/>');
  validateFigures(empty,[{...data, rows:[[1,null],[null,2]]}]);
  assert.equal(empty.web![0]!.figures[0]!.fallback, "incompatible");
});

it("requires unique grouped coordinates, never aggregating duplicate or missing dimensions", () => {
  const columns = ["day","channel","amount"];
  const part = block(header(first, columns) + '<Chart type="line" series="channel" x="day" y="amount"/>');
  const valid = [["01","A",1],["01","B",1],["02","A",2]];
  for (const rows of [valid, [...valid,valid[0]!], [...valid,["02",null,1]],
    Array.from({length:9},(_,i) => ["01",String(i),1])]) {
    const out = compileWeb([part],undefined,false,new Map([[first,columns]]));
    validateFigures(out,[{id:first, fields:columns, columns:[0,1,2], rows}]);
    const f = out.web![0]!.figures[0]!;
    assert.equal(f.kind, rows === valid ? "line" : "table");
    assert.equal(f.series, rows === valid ? "channel" : undefined);
  }
});

it("enforces aggregate limits over the whole response including independent fragments", () => {
  assert.throws(() => compile("<text/>".repeat(1601)), AppError);
  assert.throws(() => compile("x".repeat(WEB_LIMIT + 1)), AppError);
  assert.throws(() => compile(header() + bar.repeat(5), bar.repeat(4)), AppError);
  assert.throws(() => compile(...Array(7).fill("<text>A</text>")), AppError);
});
