import assert from "node:assert/strict";
import { compileLive } from "../src/presentation/live/compiler.js";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import type { TaskRecord } from "../src/agent/runtime.js";
import { AnalysisService } from "../src/agent/service.js";
import { SnapshotStore } from "../src/analysis/snapshots.js";
import { AnalysisWorkspace } from "../src/analysis/workspace.js";
import { DiagramRenderer } from "../src/artifacts/diagram-renderer.js";
import type { SharedAssets } from "../src/db/shared-assets.js";
import { AppError } from "../src/errors.js";
import { DataBindingResolver } from "../src/presentation/bindings.js";
import { InteractionRequest } from "../src/presentation/interaction.js";
import { PresentationRuntime } from "../src/presentation/runtime.js";
import { cleanup, testConfig } from "./support.js";

const owner = "account/fixture", session = "sess_presentationpatch";
const date = "2026-12-01";

async function fixture(t: TestContext) {
  const app = await testConfig();
  const service = await AnalysisService.create(app);
  t.after(async () => { await service.shutdown(); await cleanup(app); });
  const ref = "shared:fixture", access = { active: true, version: 1 };
  const shared = { versionFor() {
    if (!access.active) throw new AppError("ASSET_ACCESS_REVOKED", "fixture revocation");
    return access.version;
  } } as unknown as SharedAssets;
  service.history.saveSession(owner, { session_id: session, assetRef: ref, status: "closed" });
  const workspace = new AnalysisWorkspace(service.history, service.results, new SnapshotStore(join(app.dataDir, "snapshots")),
    service.artifacts, new DiagramRenderer(join(app.dataDir, "diagrams")), shared);
  const runtime = new PresentationRuntime(new DataBindingResolver(workspace, service.results));
  const writer = await service.results.create({ sessionId: session, previewRows: 1, sql: "private" });
  writer.setColumns(["day", "amount", "online", "extra"].map(name => ({ name, type: name === "day" ? "text" : "numeric" })));
  await writer.append([date, "31.20", "11.20", "20.00"]);
  await writer.append(["2026-12-02", "35.90", "13.90", "22.00"]);
  const meta = await writer.finish("none", 1);
  const saveLabels = (names: string[]) => service.results.saveMeta({ ...meta, sourceAsset: { ref, version: access.version },
    columns: meta.columns.map((column, i) => names[i] ? { ...column, displayName: names[i] } : column) });
  await saveLabels([]);
  const result_id = meta.id;
  const citation = result_id + "#row=0&col=0";
  const task: TaskRecord = {
    id: "task_0123456789abcdefghij", session_id: session, goal: "每日销售", status: "running", results: [result_id],
    created_at: new Date().toISOString(), turns: 0, queries_used: 0,
    analysis_plan: { kind: "comparison", delivery: "chart", scope_status: "ready", metric: "销售额",
      definition_basis: "每日合计", answered_at_lock: 0 },
    analysis_review: { status: "supported", limitations: [], refs: [citation] },
  };
  const published: TaskRecord = { ...task, status: "succeeded", answer: date + " " + citation, surface_id: "ui_" + task.id };
  const request = (body: object) => InteractionRequest.parse({
    revision: 1, surface_id: published.surface_id, idempotency_key: "fixture0001", ...body,
  });
  const view = (fields = ["day","amount"], tag="bars") => compileLive(
    'data '+JSON.stringify(fields)+'\nconst [selected,pick]=useState(0)\n<'+tag+' labels={rows.map(r=>r[0])} values={rows.map(r=>r[1])} onChange={pick} value={selected}/>',task.analysis_review);
  return { runtime, task, published, request, view, result_id, access, saveLabels, file: service.results.dataPath(result_id) };
}

it("projects only authorized column captions in field order and replays pre-caption snapshots", async t => {
  const { runtime, task, published, view, saveLabels } = await fixture(t);
  const live = view(["online", "day"]);
  const previous = await runtime.stageLive(owner, task, live);
  await saveLabels(["", "未投影的金额", "线上收入"]);
  const historical = await runtime.read(owner, published, previous.saved);
  assert.deepEqual(historical.messages, [previous.message]);
  const next = await runtime.stageLive(owner, task, live, previous.saved);
  assert.equal(next.patch, undefined);
  const table = next.message.createSurface.dataModel!.tables[0];
  assert.deepEqual(table.columns, [2, 0]);
  assert.deepEqual(table.captions, ["线上收入", ""]);
  assert.deepEqual(table.fields, ["online", "day"]);
  assert.doesNotMatch(JSON.stringify(next.message), /未投影的金额/);
  assert.deepEqual((await runtime.read(owner, published, next.saved)).messages, [next.message]);
  await saveLabels(["", "", "变更后的说明"]);
  await assert.rejects(runtime.read(owner, published, next.saved), { code: "RESULT_FAILED" });
});

it("patches only a program with identical authorized data across streamed revisions", async t=>{
  const {runtime,task,view}=await fixture(t);
  const first=await runtime.stageLive(owner,task,view());
  const next=await runtime.stageLive(owner,task,view(undefined,"linechart"),first.saved);
  assert.equal(next.patch?.length,1);
  assert.equal(next.patch?.[0]?.updateDataModel.path,"/live");
  assert.deepEqual(JSON.parse(JSON.stringify(next.patch?.[0]?.updateDataModel.value)),JSON.parse(JSON.stringify(next.saved.live)));
  assert.doesNotMatch(JSON.stringify(next.patch),/31\.20|35\.90/);
  const changed=await runtime.stageLive(owner,task,view(["day","online"]),next.saved);
  assert.equal(changed.patch,undefined);
  assert.equal(changed.base_revision,2);
  assert.equal(changed.saved.revision,3);
  const data = changed.message.createSurface.dataModel as any;
  assert.deepEqual(data.tables[0].columns,[0,2]);
  assert.deepEqual(data.tables[0].rows[1],["2026-12-02","13.90"]);
  assert.equal(data.live.binding.fields[1],"online");
});

it("rechecks access and evidence before state or style changes, even for a same-size change outside the row preview", async t => {
  const { runtime, task, published, request, view, access, file } = await fixture(t);
  const { saved } = await runtime.stageLive(owner, task, view());
  const filter = request({action:"state",values:{selected:1}});
  assert.throws(()=>request({action:"restyle",component_id:"plot",kind:"line"}));
  const run = () => runtime.interact(owner, published, saved, filter);
  assert.equal((await run()).snapshot.mode, "state");
  await assert.rejects(runtime.interact(owner, published, saved, request({action:"state",values:{selected:2}})),{code:"INVALID_INPUT"});
  await assert.rejects(runtime.interact(owner, { ...published, answer: "missing evidence" }, saved, filter), { code: "TASK_NOT_FOUND" });
  await assert.rejects(runtime.interact("account/other", published, saved, filter), { code: "NOT_FOUND" });
  access.version++;
  await assert.rejects(run(), { code: "RESULT_NOT_FOUND" });
  access.version--;
  access.active = false;
  await assert.rejects(run(), { code: "ASSET_ACCESS_REVOKED" });
  access.active = true;
  const original = await readFile(file, "utf8");
  await writeFile(file, original.replace("35.90", "35.91"));
  await assert.rejects(run(), { code: "RESULT_FAILED" });
  await assert.rejects(runtime.read(owner,published,saved),{code:"RESULT_FAILED"});
  const next = await runtime.stageLive(owner, task, view(undefined,"linechart"), saved);
  assert.equal(next.patch, undefined);
  assert.equal(next.message.createSurface.dataModel!.tables[0].rows[1][1], "35.91");
});

it("rejects retired snapshots and tampered state or program source before replay",async t=>{
  const {runtime,task,published,view}=await fixture(t);
  const {saved}=await runtime.stageLive(owner,task,view());
  await assert.rejects(runtime.read(owner,published,{...saved,live:undefined}),{code:"FEATURE_UNSUPPORTED"});
  await assert.rejects(runtime.read(owner,published,{...saved,view:{inputs:{selected:2}}}),{code:"RESULT_FAILED"});
  await assert.rejects(runtime.read(owner,published,{...saved,live:{...saved.live!,program:"return 0"}}),{code:"RESULT_FAILED"});
  const read=await runtime.read(owner,published,saved);
  assert.equal(read.messages.length,1);
});
