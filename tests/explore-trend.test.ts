import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { resultColumnLabel, resultTitle } from "../web/answer-evidence.js";
import { compareCells } from "../web/result-order.js";
import { decimal, isoCalendar, trendModel } from "../src/presentation/trend-model.js";

const explorer = readFileSync(new URL("../web/explore.js", import.meta.url), "utf8").replace(/^import .+$/gm, "");
const page = {
  id: "res_daily123", sessionId: "session", trend_eligible: true, truncated: "none",
  rowCount: 2, nextOffset: null, offset: 0,
  columns: ["直营", "其他", "日期", "总量", "渠道"].map(name => ({ name })),
  rows: [["9007199254740993.02", "A", "2026-01-31", "9007199254740993.03", "0.01"],
    ["1.02", "B", "2026-02-01", "1.03", "0.01"]],
};

class Element {
  style = {};
  dataset = {};
  value = "";
  hidden = false;
  open = false;
  disabled = false;
  checked = false;
  children: Element[] = [];
  onclose?: () => void;
  onclick!: () => Promise<void>;
  onchange!: (event: { target: Element }) => void;
  onsubmit!: (event: { preventDefault(): void }) => void;
  constructor(readonly tag: string, public textContent = "") {}
  get childElementCount() { return this.children.length; }
  append(...children: Element[]) { this.children.push(...children); }
  replaceChildren(...children: Element[]) { this.children = children; }
  setAttribute() {}
  removeAttribute() {}
  addEventListener(name: string, fn: () => void) { if (name === "close") this.onclose = fn; }
  remove() {}
  focus() {}
  querySelector() { return null; }
  showModal() { this.open = true; }
  close() { this.open = false; this.onclose?.(); }
  all(tag: string): Element[] {
    return [...(this.tag === tag ? [this] : []), ...this.children.flatMap(n => n.all(tag))];
  }
}

async function workbench(full: any = page, first: Omit<typeof page, "trend_eligible"> & { trend_eligible?: boolean; sql?: string } = page,
  actions: { downloadFile?: () => Promise<void>; copyText?: (sql: string, container: Element) => Promise<void> } = {}) {
  const body = new Element("body");
  const timers = new Set<() => void>();
  const env = {
    resultColumnLabel, resultTitle, compareCells, AbortController, decimal, isoCalendar, trendModel,
    setTimeout: (fn: () => void) => { timers.add(fn); return fn; },
    clearTimeout: (fn: () => void) => timers.delete(fn),
    document: { body, createElement: (tag: string) => new Element(tag), createTextNode: (text: string) => new Element("text", text) },
    Option: class extends Element { constructor(text: string, value: string) { super("option", text); this.value = value; } },
  };
  const createExplorer = runInNewContext(explorer.replaceAll("export function","function") + "\ncreateExplorer",env);
  const requests: string[] = [];
  let signal: AbortSignal | undefined;
  const openRef = () => {};
  await createExplorer({
    ...actions,
    openRef,
    api: (url: string, options?: { signal: AbortSignal }) => {
      requests.push(url);
      signal = options?.signal;
      return requests.length === 1 ? first : full;
    },
  })(page.id);
  const toggle = body.all("button").find(b => b.textContent === "趋势分析")!;
  const panel = body.all("section")[0]!;
  return { body, toggle, panel, requests, openRef, signal: () => signal, timers };
}

test("SQL copy reports success only after writing the original and handles retry in the modal", async () => {
  const sql = "SELECT  123 AS n";
  const write = Promise.withResolvers<void>();
  const received: [string, Element][] = [];
  const { body, timers } = await workbench(page, { ...page, sql }, {
    copyText: async (text, container) => {
      received.push([text, container]);
      if (received.length === 3) throw new Error("denied");
      return write.promise;
    },
  });
  const copy = body.all("button").find(b => b.textContent === "复制 SQL 原文")!;
  body.all("pre")[0]!.textContent = "formatted";
  const clicked = copy.onclick();
  assert.equal(copy.textContent, "复制中…");
  assert.deepEqual(received, [[sql, body.all("dialog")[0]]]);
  write.resolve();
  await clicked;
  assert.equal(copy.textContent, "✓ 已复制");
  await copy.onclick();
  assert.equal(timers.size, 1);
  for (const reset of timers) reset();
  assert.equal(copy.textContent, "复制 SQL 原文");
  await copy.onclick();
  assert.ok(body.all("span").some(node => node.textContent.includes("复制失败")));
  assert.equal(copy.textContent, "复制 SQL 原文");
});

test("CSV download blocks repeat clicks in flight and keeps errors beside the action until retry", async () => {
  const download = Promise.withResolvers<void>();
  let count = 0;
  const { body } = await workbench(page, { ...page, truncated: "rows" }, {
    downloadFile: async () => { if (++count === 1) return download.promise; },
  });
  const csv = body.all("button").find(b => b.textContent === "下载 CSV（不完整）")!;
  const pending = csv.onclick();
  assert.ok(csv.disabled);
  await csv.onclick();
  assert.equal(count, 1);
  download.reject(new Error("HTTP 403"));
  await pending;
  const error = body.all("span").find(node => node.textContent.includes("下载失败"))!;
  assert.match(error.textContent, /403/);
  assert.equal(csv.disabled, false);
  await csv.onclick();
  assert.equal(csv.textContent, "下载 CSV（不完整）");
  assert.equal(error.textContent, "");
  assert.equal(count, 2);
});

test("opening a result never requests an inferred plot or a second copy of the data", async () => {
  for(const trend_eligible of [true,false]){
    const {body,requests,toggle}=await workbench(page,{...page,trend_eligible});
    assert.equal(requests.length,1);
    assert.equal(toggle,undefined);
    assert.ok(body.all("button").every(b=>!/可视化|趋势分析|绘图/.test(b.textContent)));
  }
});

test("result headings use Chinese annotations, retain source identifiers and keep page sort local", async () => {
  const annotated = {
    ...page, columns: [{ name: "status" }, { name: "n", displayName: "记录数" }, { name: "pct" }],
    rows: [["A", "10.02", "0"], ["B", "-2", "1"]], bytes: 42, sortLimit: { maxRows: 1000, maxBytes: 1000 },
  };
  const { body, requests } = await workbench(annotated, annotated as any);
  assert.ok(body.all("div").some(n => n.textContent === "状态分布"));
  assert.ok(body.all("small").some(n => n.textContent === "n"));
  assert.ok(body.all("button").some(n => n.textContent === "记录数"));
  const pick = body.all("thead")[0]!.all("select")[1]!;
  pick.value = "page-asc";
  pick.onchange({ target: pick });
  const first = () => body.all("tbody")[0]!.all("td").slice(0, 3).map(n => n.textContent);
  assert.deepEqual(first(), ["2", "B", "-2"]);
  assert.equal(requests.length, 1);
  await body.all("button").find(b => b.textContent === "清除排序")!.onclick();
  assert.deepEqual(first(), ["1", "A", "10.02"]);
  assert.equal(requests.length, 1);
});

test("result sort requests the original column, preserves evidence row numbers, and skips masked fields", async () => {
  const data = {
    ...page, rowCount: 205, bytes: 128, sortLimit: { maxRows: 1000, maxBytes: 1000 }, nextOffset: 100,
    columns: [{ name: "n" }, { name: "n" }, { name: "secret" }], privacy: { masked_columns: ["secret"] },
    rows: [["1", "22", "***"], ["2", "11", "***"]],
  };
  const { body, requests } = await workbench({ ...data, rowIndices: [122, 140] }, data as any);
  const header = () => body.all("thead")[0]!;
  assert.equal(header().all("select").length, 2);
  await header().all("button")[1]!.onclick();
  assert.match(requests[1]!, /offset=0&limit=100&sortIndex=1&direction=asc$/);
  assert.equal(body.all("tbody")[0]!.all("td")[0]!.textContent, "123");
  await body.all("button").find(b => b.textContent === "下一页 →")!.onclick();
  assert.match(requests[2]!, /offset=100&limit=100&sortIndex=1&direction=asc$/);
  await body.all("button").find(b => b.textContent === "清除排序")!.onclick();
  assert.match(requests[3]!, /offset=0&limit=100$/);
});
