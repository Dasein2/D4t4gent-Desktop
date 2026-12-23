import assert from "node:assert/strict";
import { it } from "node:test";
import type { Server } from "node:http";
import { AnalysisService } from "../src/agent/service.js";
import { createHttpApp } from "../src/api/http.js";
import { compareCells, orderedIndices } from "../web/result-order.js";
import { cleanup, testConfig } from "./support.js";

it("uses the same stable, precise numeric and natural text order for saved results and page previews", () => {
  const values = ["9007199254740993.01", "1.10", null, "编号10", "-1.02", "1.002", 1.1, "-2", "9007199254740993", "编号2", "1e-3", "-0", 0, ""];
  const asc = [2, 7, 4, 11, 12, 10, 5, 1, 6, 8, 0, 13, 9, 3];
  const desc = [3, 9, 13, 0, 8, 1, 6, 5, 10, 11, 12, 4, 7, 2];
  assert.deepEqual([...orderedIndices(values, "asc")], asc);
  assert.deepEqual([...orderedIndices(values, "desc")], desc);
  assert.deepEqual(values.map((_, i) => i).sort((a, b) => compareCells(values[a], values[b])), asc);
  assert.ok(compareCells({ __type: "text", preview: "物品2" }, "物品10") < 0);
  assert.ok(compareCells({ __type: "bytes", base64Preview: "Z" }, { __type: "bytes", base64Preview: "A" }) > 0);
});

it("sorts authorized saved rows before paging or projection and leaves original evidence and exports intact", async () => {
  const config = await testConfig();
  config.analysis = { maxLocalRows: 1000, maxLocalBytes: 1_000_000 };
  const service = await AnalysisService.create(config);
  let server: Server | undefined;
  try {
    const sessionId = "sess_sortedresult";
    service.history.saveSession("alice", { session_id: sessionId, status: "closed", created_at: new Date().toISOString() });
    const writer = await service.results.create({ sessionId, sql: "SELECT * FROM saved", previewRows: 1 });
    writer.setColumns(["n", "n", "name", "secret"].map(name => ({ name, type: "text" })));
    const values = ["9007199254740993.01", "-3.99", null, "-4.2", "-4.20", "9007199254740993"];
    for (const [i, value] of values.entries()) await writer.append([i, value, "行" + i, "***"]);
    const meta = await writer.finish("none", 1);
    meta.privacy = { masked_columns: ["secret"], boundary: "output-name-defense-in-depth" };
    await service.results.saveMeta(meta);
    const app = await createHttpApp(service);
    server = await new Promise<Server>(resolve => {
      const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    });
    const port = (server.address() as { port: number }).port;
    const request = (suffix: string, caller = "alice") => fetch(`http://127.0.0.1:${port}/v1/results/${meta.id}${suffix}`, {
      headers: { authorization: "Bearer test-token", "x-caller-id": caller },
    });
    const sorted = "?sortIndex=1&direction=asc&limit=2";
    const originalCsv = await (await request("/data.csv")).text();
    const page = await (await request(sorted)).json();
    assert.deepEqual(page.sortLimit, { maxRows: 1000, maxBytes: 1_000_000 });
    assert.deepEqual(page.rowIndices, [2, 3]);
    assert.deepEqual(page.rows.map((row: unknown[]) => row[0]), [2, 3]);
    assert.equal(page.nextOffset, 2);
    const middle = await (await request(sorted + "&offset=2&columns=name")).json();
    assert.deepEqual(middle.rowIndices, [4, 1]);
    assert.deepEqual(middle.rows, [["行4"], ["行1"]]);
    const last = await (await request(sorted + "&offset=4")).json();
    assert.deepEqual(last.rowIndices, [5, 0]);
    assert.equal(last.nextOffset, null);
    assert.deepEqual((await (await request(sorted + "&offset=6")).json()).rows, []);
    assert.deepEqual((await (await request("?sortIndex=1&direction=desc")).json()).rowIndices, [0, 5, 1, 3, 4, 2]);
    const original = await (await request("?offset=0&limit=2")).json();
    assert.equal(original.rowIndices, undefined);
    assert.equal(original.rows[0][1], values[0]);
    assert.equal((await service.resultEvidence(meta.id + "#row=1&col=1", "alice")).value, values[1]);
    assert.match(originalCsv, /行0/);
    assert.equal(await (await request("/data.csv")).text(), originalCsv);
    assert.equal((await request(sorted, "bob")).status, 404);
    for (const query of ["sortIndex=-1&direction=asc", "sortIndex=1.5&direction=asc", "sortIndex=1&direction=x",
      "direction=asc", "sortIndex=0", "sortIndex=3&direction=asc", "sortIndex=4&direction=asc", "sortIndex=0&sortIndex=1&direction=asc"])
      assert.equal((await request("?" + query)).status, 400, query);
    for (const cap of [{ maxLocalRows: 5 }, { maxLocalBytes: 10 }]) {
      config.analysis = cap;
      const response = await request(sorted);
      assert.equal(response.status, 400);
      assert.match((await response.json()).error.message, /当前页排序/);
      assert.equal((await request("")).status, 200);
    }
  } finally {
    server?.closeAllConnections();
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    await service.shutdown();
    await cleanup(config);
  }
});
