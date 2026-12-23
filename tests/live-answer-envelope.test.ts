import assert from "node:assert/strict";
import { it } from "node:test";
import { classifyViewError, describeTaskError, viewRepairHint, type ViewIssue } from "../src/agent/task-errors.js";
import { AppError } from "../src/errors.js";
import { compileLive, liveHeaderLines, livePrefixLength, splitLiveAnswer, SOURCE_LIMIT } from "../src/presentation/live/compiler.js";
import { checkAnalysisAnswer } from "../src/agent/analysis-workflow.js";

const id = "res_abcdefgh0123456789ab";
const other = "res_0123456789abcdefghij";
const fields = '["add_date","end_records","total_duration_ms","avg_duration_ms","avg_duration_sec"]';
const header = "data " + id + " " + fields;
const daily = '<linechart labels={rows.map(r=>r[0])} values={rows.map(r=>r[4])}/>';
const fence = (s: string) => "\x60\x60\x60d4-ui\n" + s + "\n\x60\x60\x60";
const review = { status: "supported" as const, refs: [id + "#row=0&col=4"], limitations: [] };

it("separates echoed and displaced headers before findings and citation checks", () => {
  const expected = compileLive(header + "\n" + daily, review);
  for (const raw of [
    "[[findings]]\n" + header + "\n" + fence(daily),
    "[[findings]]\n\ndata " + id + "\r\n" + fields + "\r\n" + fence(header + "\n" + daily),
    "[[findings]]\n" + header.replaceAll(",", ", ") + ";\n" + fence(header + "\n" + daily),
    "[[findings]]\n" + fence(header + "\n" + daily) + "\n" + header,
    "[[findings]]\n" + fence(daily) + "\n" + header,
    "[[findings]]\n" + header + "\n" + fence(header + "\n" + daily) + "\n" + header,
    "[[findings]] " + header + "\n" + fence(daily),
  ]) {
    const split = splitLiveAnswer(raw);
    assert.equal(split.prose, "[[findings]]");
    assert.ok(split.closed);
    assert.equal(split.issue, undefined);
    assert.deepEqual(compileLive(split.source!, review), expected);
    assert.throws(() => compileLive(split.source!, undefined), (error) => classifyViewError(error) === "unreviewed");
  }
  // Even a unique bare result ID in an echoed header must not be credited as a citation.
  const bare = splitLiveAnswer("缺少依据。\n" + header);
  assert.equal(bare.prose, "缺少依据。");
  assert.equal(bare.issue, "missing");
  assert.equal(bare.closed, false);
  assert.deepEqual(liveHeaderLines(bare.source!), [header]);
  const plan = { kind: "lookup" as const, delivery: "chart" as const, metric: "m", definition_basis: "m",
    scope_status: "ready" as const, answered_at_lock: 0 };
  assert.deepEqual(checkAnalysisAnswer(plan, review, bare.prose).missing, review.refs);
  const forged = 'data ' + id + ' ["' + review.refs[0] + '"]';
  assert.equal(splitLiveAnswer(forged + "\n" + fence(daily)).prose, "");
});

it("refuses conflicting IDs, column order, mixed declarations and multiple programs while retaining prose", () => {
  const joined = header + "\n" + daily;
  for (const sample of [
    header.replace(id, other) + "\n" + fence(joined),
    header.replace("add_date", "new_date") + "\n" + fence(joined),
    header.replace('"add_date","end_records"', '"end_records","add_date"') + "\n" + fence(joined),
    header + "\n" + fence(joined.replace(id + " ", "")),
    header + "\n" + fence(joined + "\n") + "\n" + fence(joined),
    header + "\n" + fence(joined.replace(header, header + "\n" + header.replace(id, other))),
  ]) {
    const split = splitLiveAnswer("结论。\n" + sample + "\n但样本有限。");
    assert.equal(split.issue, "header_conflict");
    assert.equal(split.source, undefined);
    assert.equal(split.prose, "结论。\n\n但样本有限。");
  }
  const separated = splitLiveAnswer(header + "\n有另外的口径。\n" + fence(daily));
  assert.equal(separated.issue, "header_conflict");
  assert.equal(separated.prose, "有另外的口径。");
  const malformed = splitLiveAnswer("说明。\ndata " + id + " [oops]\n" + fence(daily));
  assert.equal(malformed.issue, "header");
  assert.equal(malformed.closed, false);
  assert.deepEqual(liveHeaderLines(malformed.source!), []);
  assert.equal(malformed.prose, "说明。");
});

it("preserves normal text, SQL and quoted Markdown examples, including nested fences", () => {
  for (const raw of [
    "data 是一个字段。\n相关数据 " + id + " 已保留。",
    header + " 是一个示例，请忽略。",
    'data ["alpha","beta"]',
    "\x60" + header + "\x60",
    "\x60\x60\x60sql\nSELECT '" + id + "'\n" + header + "\n\x60\x60\x60",
    "~~~~markdown\n" + fence(header + "\n" + daily) + "\n~~~~",
    "\x60\x60\x60\x60text\n" + fence(header + "\n" + daily) + "\n\x60\x60\x60\x60",
  ]) assert.deepEqual(splitLiveAnswer(raw), { prose: raw });
});

it("never treats unfenced UI code or its embedded citations as prose or a complete program", () => {
  const raw = ["结论。", header, "const [n,setN]=useState(1)", "<box>", "<text>" + review.refs[0] + "</text>",
    daily, "</box>", "局限仍然存在。"].join("\n");
  const split = splitLiveAnswer(raw);
  assert.equal(split.prose, "结论。\n局限仍然存在。");
  assert.equal(split.issue, "missing");
  assert.equal(split.closed, false);
  assert.equal(split.source, header);
});

it("holds partial protocol markers and still compiles a preview after a misplaced header", () => {
  const prefix = "结论。\n";
  for (const marker of [header, "[[findings]]\n" + header, "data " + id + "\r\n" + fields]) {
    const raw = prefix + marker + "\n" + fence(daily);
    for (let i = prefix.length; i < raw.length; i++) assert.equal(livePrefixLength(raw.slice(0, i)), prefix.length);
    const partial = splitLiveAnswer(raw.slice(0, -3));
    assert.equal(partial.closed, false);
    assert.equal(compileLive(partial.source!, review, true).binding?.id, id);
    assert.doesNotMatch(partial.prose, /res_|linechart/);
  }
});

it("normalizes declarations without accepting model rows, dropping dimensions or inferring an ID", () => {
  const second = 'data ' + other + ' ["price"]';
  const raw = header + "\n" + second;
  assert.deepEqual(liveHeaderLines(raw + "\n[[1]]\n" + daily), [header, second]);
  assert.deepEqual(liveHeaderLines('data ["a", "b"];\n<box/>'), ['data ["a","b"]']);
  assert.deepEqual(liveHeaderLines(daily), []);
  assert.deepEqual(liveHeaderLines("data " + id + " [oops]\n<box/>"), []);
  assert.deepEqual(liveHeaderLines(header + "\ndata " + other + ' ["oops"\n<box/>'), []);
  const pair = splitLiveAnswer("结论。\n" + raw + "\n" + fence(daily));
  const bound = compileLive(pair.source!, { ...review, refs: [...review.refs, other + "#row=0&col=0"] });
  assert.deepEqual(bound.additional, [{ id: other, fields: ["price"] }]);
  assert.equal(bound.binding?.id, id);
});

it("categorizes failed programs without forwarding parser output, code or identifiers", () => {
  const sample: Array<[ViewIssue, string]> = [
    ["missing", ""],
    ["header", daily],
    ["header", "data " + id + ' ["a","a"]\n' + daily],
    ["header_conflict", header + "\n" + header + "\n" + daily],
    ["unreviewed", header.replace(id, other) + "\n" + daily],
    ["state", header + "\nconst [n,setN]=useState(rows.length-1)\n" + daily],
    ["unsupported", header + "\n<unknownComponent/>"],
    ["unsupported", header + '\n<box style={{}}/>'],
    ["complexity", header + "\n<box>" + "x".repeat(SOURCE_LIMIT) + "</box>"],
    ["syntax", header + "\n<box></broken>"],
    ["program", header + "\nconst unfinished = 1"],
  ];
  for (const [issue, source] of sample) {
    assert.throws(() => compileLive(source, review), (error) => classifyViewError(error) === issue);
    const result = describeTaskError({ code: "VIEW_INCOMPLETE", view_issue: issue, message: source });
    assert.equal(result.view_issue, issue);
    assert.ok(viewRepairHint(issue).length);
    assert.doesNotMatch(JSON.stringify([result, viewRepairHint(issue)]), /res_|<box|add_date|unknownComponent|broken|unfinished/);
  }
  assert.equal(classifyViewError(new AppError("INVALID_INPUT", id, { reason: "invalid_fields" })), "fields");
  assert.equal(classifyViewError(new AppError("INVALID_INPUT", id, { view_issue: id })), "program");
});
