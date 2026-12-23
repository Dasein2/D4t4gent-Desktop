import assert from "node:assert/strict";
import { it } from "node:test";
import { join } from "node:path";
import { AnalysisWorkspace } from "../src/analysis/workspace.js";
import { SnapshotStore } from "../src/analysis/snapshots.js";
import { DiagramRenderer } from "../src/artifacts/diagram-renderer.js";
import type { SharedAssets } from "../src/db/shared-assets.js";
import { AppError } from "../src/errors.js";
import { DataBindingResolver } from "../src/presentation/bindings.js";
import { AnalysisService } from "../src/agent/service.js";
import { compileLive } from "../src/presentation/live/compiler.js";
import { cleanup, testConfig, until } from "./support.js";

for(const source of [
  '<iframe/>','<script>x</script>','<img src="file:///tmp"/>','<svg><foreignObject/></svg>',
  '<svg><path href="https://evil.example"/></svg>', '<svg onLoad={()=>1}/>', '<box style={{color:"red"}}/>',
  '<text dangerouslySetInnerHTML={{__html:"x"}}/>','import fs from "node:fs"\n<text>x</text>',
  'const x=fetch("https://example.invalid")\n<text>{x}</text>', '<box {...rows}/>',
]) it("rejects unsafe UI syntax "+source.slice(0,34),()=>assert.throws(()=>compileLive(source)));

it("fails closed on session, shared asset, lineage, data and evidence mismatches", async () => {
  const app = await testConfig();
  const service = await AnalysisService.create(app);
  try {
    const session = "sess_presentationshared", owner = "account/fixture";
    const ref = "shared:fixture";
    let version = 2, active = true;
    const shared = { versionFor() {
      if (!active) throw new AppError("ASSET_ACCESS_REVOKED", "fixture revocation");
      return version;
    } } as SharedAssets;
    service.history.saveSession(owner, { session_id: session, assetRef: ref, status: "closed" });
    const workspace = new AnalysisWorkspace(service.history, service.results, new SnapshotStore(join(app.dataDir, "snapshots")),
      service.artifacts, new DiagramRenderer(join(app.dataDir, "diagrams")), shared);
    const resolver = new DataBindingResolver(workspace, service.results);
    async function save(sessionId: string, patch = {}, raw: unknown = "123.4500") {
      const writer = await service.results.create({ sessionId, previewRows: 1, sql: "private" });
      writer.setColumns([{ name: "amount", type: "numeric" }]);
      await writer.append([raw]);
      const meta = { ...await writer.finish("none", 1), sourceAsset: { ref, version: 2 }, ...patch };
      await service.results.saveMeta(meta);
      return meta;
    }
    const source = await save(session);
    const foreign = await save("sess_different");
    const stale = await save(session, { sourceAsset: { ref, version: 1 } });
    const partial = await save(session, { truncated: "rows" });
    const synthetic = await save(session, { synthetic: true });
    const derived = await save(session, { lineage: { parent_result_id: stale.id, operation: "local_sql" } });
    const unsafe = await save(session, {}, 9007199254740992);
    const inert = await save(session, {}, '<img src="https://example.invalid/x">');
    function bind(id: string, field = "amount", reviewed = id + "#row=0&col=0", caller = owner) {
      return resolver.resolve(caller, session, { status: "supported", refs: [reviewed], limitations: [] }, [{id,fields:[field]}]);
    }
    const data = await bind(source.id);
    assert.deepEqual(data.tables[0]!.rows, [["123.4500"]]);
    assert.equal((await bind(inert.id)).tables[0]!.rows[0]![0], '<img src="https://example.invalid/x">');
    await assert.rejects(bind(source.id, "amount", source.id + "#row=1&col=0"), { code: "INVALID_INPUT" });
    await assert.rejects(bind(source.id, "missing"), { code: "INVALID_INPUT" });
    await assert.rejects(bind(source.id, "amount", source.id + "#row=0&col=0", "account/other"), { code: "NOT_FOUND" });
    for (const result of [foreign, stale, derived]) await assert.rejects(bind(result.id), { code: "RESULT_NOT_FOUND" });
    for (const result of [partial, synthetic, unsafe]) await assert.rejects(bind(result.id), { code: "INVALID_INPUT" });
    const masked = await save(session,{privacy:{masked_columns:["amount"]}});
    await assert.rejects(bind(masked.id),{code:"INVALID_INPUT"});
    version++;
    await assert.rejects(bind(source.id), { code: "RESULT_NOT_FOUND" });
    active = false;
    await assert.rejects(bind(source.id), { code: "ASSET_ACCESS_REVOKED" });
  } finally {
    await service.shutdown();
    await cleanup(app);
  }
});
