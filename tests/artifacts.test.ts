import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { archivedEvidence } from "./archived-evidence.js";
import { csvCell, csvDocument, UTF8_BOM } from "../src/artifacts/csv.js";
import { cellRef, parseRef, resolveRef } from "../src/artifacts/refs.js";
import { ArtifactService } from "../src/artifacts/service.js";
import { ArtifactStore } from "../src/artifacts/store.js";
import type { ArtifactData, ChartSpec } from "../src/artifacts/types.js";
import { ResultStore } from "../src/results/store.js";
const WEEKDAYS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const HOURS = Array.from({ length: 24 }, (_, hour) => `${hour}时`);

const columns = [
  { name: "weekday", type: "text" },
  { name: "hour", type: "text" },
  { name: "orders", type: "int8" },
];

function heatmapRows(): unknown[][] {
  const rows: unknown[][] = [];
  for (const weekday of WEEKDAYS) {
    for (const hour of HOURS) {
      if (weekday === "周日" && hour === "23时") continue;
      rows.push([weekday, hour, String(10 + rows.length)]);
    }
  }
  return rows;
}

function heatmapSpec(extra: Partial<ChartSpec> = {}): ChartSpec {
  return {
    result_id: "res_heatmap0001",
    type: "heatmap",
    title: "下单时段",
    x: { field: "hour", order: HOURS },
    y: { field: "weekday", order: WEEKDAYS },
    value: { field: "orders", format: "integer" },
    ...extra,
  };
}

describe("retired rendering API",()=>{
  for(const method of ["createChart","compileChart","reviseChart","previewChart"])
    it("cannot create or redraw through ArtifactService."+method,()=>assert.equal(method in ArtifactService.prototype,false));
});

describe("artifact refs", () => {
  const data: ArtifactData = {
    columns: [
      { name: "hour", type: "text", role: "x" },
      { name: "weekday", type: "text", role: "y" },
      { name: "orders", type: "int8", role: "value" },
    ],
    row_key: ["hour", "weekday"],
    rows: [
      ["20时", "周五", "1284"],
      ["21时", "周五", "998"],
    ],
  };

  it("round-trips a cell ref through percent-encoding, including non-ASCII labels", () => {
    const ref = cellRef("art_abcdefabcdef", [
      ["hour", "20时"],
      ["weekday", "周五"],
    ]);
    assert.match(ref, /^art_abcdefabcdef#cell\[/);
    const target = parseRef(ref);
    assert.equal(target?.kind, "cell");
    const resolved = resolveRef(ref, data);
    assert.equal(resolved?.value, "1284");
    assert.deepEqual(resolved?.row, ["20时", "周五", "1284"]);
  });

  it("resolves a missing heatmap combination to null rather than failing", () => {
    const ref = cellRef("art_abcdefabcdef", [
      ["hour", "23时"],
      ["weekday", "周日"],
    ]);
    const resolved = resolveRef(ref, data);
    assert.equal(resolved?.value, null);
    assert.equal(resolved?.row, null);
  });

  it("rejects incomplete or repeated keys and preserves large numeric values", () => {
    assert.equal(resolveRef(cellRef("art_abcdefabcdef", [["hour", "20时"]]), data), undefined);
    assert.equal(resolveRef(cellRef("art_abcdefabcdef", [["hour", "20时"], ["hour", "20时"]]), data), undefined);
    const exact = { ...data, rows: [["20时", "周五", "9007199254740993.0001"]] };
    assert.equal(resolveRef(cellRef("art_abcdefabcdef", [["hour", "20时"], ["weekday", "周五"]]), exact)?.value, "9007199254740993.0001");
  });

  it("parses artifact identity and rejects malformed syntax", () => {
    const ref = cellRef("art_otherother", [["hour", "20时"]]);
    assert.equal(parseRef(ref)?.artifactId, "art_otherother");
    assert.equal(resolveRef("not-a-ref", data), undefined);
  });
});

describe("csv export", () => {
  it("neutralises formula injection in text but leaves numbers alone", () => {
    assert.equal(csvCell("=HYPERLINK(\"http://x\")"), "\"'=HYPERLINK(\"\"http://x\"\")\"");
    assert.equal(csvCell("@SUM(1)"), "'@SUM(1)");
    assert.equal(csvCell(-12.5), "-12.5");
    assert.equal(csvCell("-12 apples"), "'-12 apples");
    assert.equal(csvCell(null), "");
    assert.equal(csvCell({ __type: "text", preview: "long…", chars: 99 }), "long…");
  });

  it("emits a BOM and CRLF so Excel opens Chinese text correctly", () => {
    const body = csvDocument(["名称", "值"], [["华东", 1], ['含"引号', null]]);
    assert.ok(body.startsWith(UTF8_BOM));
    assert.ok(body.includes("\r\n"));
    assert.ok(body.includes('"含""引号"'));
  });
});

describe("artifact store and service", () => {
  async function tempDir(): Promise<string> {
    return mkdtemp(join(tmpdir(), "data-agent-artifacts-"));
  }

  async function writtenResult(results: ResultStore, rows: unknown[][], truncated: "none" | "rows" = "none") {
    const writer = await results.create({ sessionId: "sess_1", sql: "SELECT weekday, hour, orders", previewRows: 5, taskId: "task_1" });
    writer.setColumns(columns);
    for (const row of rows) await writer.append(row);
    return writer.finish(truncated, 4);
  }

  it("reads historical snapshots and keeps ownership and export checks", async () => {
    const root = await tempDir();
    const results = new ResultStore(join(root, "results"));
    const service = new ArtifactService(
      new ArtifactStore(join(root, "artifacts")),
      results,
    );
    const meta = await writtenResult(results, heatmapRows());
    const first = await archivedEvidence(service,results,{sessionId:"sess_1",taskId:"task_1",spec:heatmapSpec({result_id:meta.id})});
    assert.deepEqual((await service.get(first.artifact.id))?.data,first.artifact.data);
    assert.deepEqual(await service.listBySession("sess_2"),[]);

    const list = await service.listBySession("sess_1");
    assert.equal(list.length, 1);
    assert.equal(list[0]!.id, first.artifact.id);
    assert.equal(list[0]!.task_id, "task_1");

    // Ownership is enforced per artifact, not just per session listing.
    assert.equal(await service.ownedBy(first.artifact.id, "sess_2").catch((error) => error.code), "FORBIDDEN");
    const csv = service.csv(first.artifact);
    assert.match(csv.filename, new RegExp(`^${first.artifact.id}`));
    assert.ok(csv.body.startsWith(UTF8_BOM));
    assert.equal(csv.body.trim().split("\r\n").length, 168);
  });

  it("rebuilds a lost index from the objects on disk", async () => {
    const root = await tempDir();
    const store = new ArtifactStore(join(root, "artifacts"));
    const results = new ResultStore(join(root, "results"));
    const service = new ArtifactService(store, results);
    const meta = await writtenResult(results, heatmapRows());
    const { artifact } = await archivedEvidence(service,results,{ sessionId: "sess_1", spec: heatmapSpec({ result_id: meta.id }) });
    await rm(join(root, "artifacts", "index", "sess_1.json"));
    assert.deepEqual((await store.listBySession("sess_1")).map((entry) => entry.id), [artifact.id]);
    const rebuilt = await store.rebuildIndex("sess_1");
    assert.deepEqual(rebuilt.map((entry) => entry.id), [artifact.id]);
    const before = await store.get(artifact.id);
    await assert.rejects(() => store.save({ ...artifact, spec: { ...artifact.spec, title: "changed" } }));
    assert.deepEqual(await store.get(artifact.id), before, "an existing artifact must not be overwritten");
  });
});
