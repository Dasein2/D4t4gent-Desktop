import assert from "node:assert/strict";
import { it } from "node:test";
import { resultHeaders } from "../src/agent/interactive-answer.js";
import { AppError } from "../src/errors.js";
import { liveHeaderLines, WEB_LIMIT } from "../src/presentation/live/answer-envelope.js";
import { compileLive } from "../src/presentation/live/compiler.js";
import { compileIui } from "../src/presentation/live/iui.js";
import { liveBindings, type LiveProgram } from "../src/presentation/live/protocol.js";
import { compileWeb, normalizeGeneratedWeb } from "../src/presentation/live/web.js";

const ids = Array.from({ length: 7 }, (_, i) => "res_abcdefgh" + i);
const columns = new Map(ids.map(id => [id, ["region", "amount"]]));
const header = (id: string) => 'data ' + id + ' ["region","amount"]\n';
const block = (source: string, iui = true) => ({ at: 0, closed: true, source, iui });
const tables = (start: number, end: number) => ids.slice(start, end).map(header).join("") +
  ids.slice(start, end).map((_, i) => '<DataTable dataset="' + (start + i) + '"/>').join("\n");
const issue = (name: string) => (e: unknown) => e instanceof AppError && e.details?.view_issue === name;

function checkOrder(program: LiveProgram, n: number) {
  assert.deepEqual(liveBindings(program).map(b => b.id), ids.slice(0, n));
  assert.deepEqual(program.web!.flatMap(b => b.figures.map(f => f.dataset)), Array.from({ length: n }, (_, i) => i));
}

it("binds four through six IUI results in declaration order in one or multiple blocks", () => {
  for (const n of [4, 5, 6]) {
    const parts = [block(tables(0, n))];
    checkOrder(compileWeb(parts, undefined, false, columns), n);
    checkOrder(compileWeb(parts, undefined, true, columns), n);
    checkOrder(compileIui(parts, undefined, false, columns, true), n);
    checkOrder(compileWeb([block(tables(0, 3)), block(tables(3, n))], undefined, false, columns), n);
    checkOrder(compileWeb(ids.slice(0, n).map(id => block(header(id) + "<DataTable/>")), undefined, false, columns), n);
  }
});

it("rejects a seventh source in either layout without truncating or widening the allowed results", () => {
  for (const parts of [[block(tables(0, 7))], [block(tables(0, 3)), block(tables(3, 7))]]) {
    assert.throws(() => compileWeb(parts, undefined, false, columns), issue("header"));
    assert.throws(() => compileIui(parts, undefined, false, columns, true), issue("header"));
  }
  const limited = new Map([...columns].slice(0, 5));
  assert.throws(() => compileWeb([block(tables(0, 6))], undefined, false, limited), issue("unreviewed"));
  const review = { status: "supported" as const, refs: [...limited.keys()].map(id => id + "#row=0&col=1"), limitations: [] };
  assert.throws(() => compileWeb([block(tables(0, 6))], review, false, columns), issue("unreviewed"));
  assert.throws(() => compileWeb([block(tables(0, 6) + " ".repeat(WEB_LIMIT))], undefined, false, columns), issue("complexity"));
});

it("reuses a previously bound sixth result only with its original projection and a valid index", () => {
  const first = block(tables(0, 6));
  const extend = (source: string) => compileWeb([first, block(source)], undefined, false, columns);
  const reused = extend(header(ids[5]!) + '<Chart type="bar" x="region" y="amount"/>');
  assert.equal(liveBindings(reused).length, 6);
  assert.equal(reused.web![1]!.figures[0]!.dataset, 5);
  assert.throws(() => extend('data ' + ids[5] + ' ["amount"]\n<DataTable/>'), issue("header_conflict"));
  for (const index of ["6", "05", "-1", "1.5", "5e0", ""]) {
    assert.throws(() => extend('<DataTable dataset="' + index + '"/>'), issue("result_id"));
  }
});

it("keeps six source hints and HTML figures compatible with IUI while legacy JSX still caps at four", () => {
  assert.deepEqual(liveHeaderLines(resultHeaders(columns)), ids.slice(1).map(id => header(id).trim()));
  assert.deepEqual(liveHeaderLines(tables(0, 7)), []);
  const html = ids.slice(0, 6).map(header).join("") + ids.slice(0, 6)
    .map((_, i) => '<figure data-chart="table" data-dataset="' + i + '"></figure>').join("");
  const parts = [block(html, false)];
  checkOrder(compileWeb(parts, undefined, false, columns), 6);
  const normalized = normalizeGeneratedWeb(parts)!;
  assert.ok(normalized[0]!.iui);
  checkOrder(compileWeb(normalized, undefined, false, columns), 6);
  const jsx = (n: number) => compileLive(ids.slice(0, n).map(header).join("") +
    "<table headers={fields} rows={rows}/>", undefined, false, columns);
  assert.equal(liveBindings(jsx(4)).length, 4);
  assert.throws(() => jsx(5), issue("header"));
});
