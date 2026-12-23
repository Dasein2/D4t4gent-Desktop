import assert from "node:assert/strict";
import { it } from "node:test";
import { until } from "./support.js";
import { harness, plan, fence } from "./support-phase6.js";
import { InteractionRequest } from "../src/presentation/interaction.js";

for(const action of ["filter","clear","simulate","restyle","explore","relation","style","scenario"]){
  it("does not accept retired editing action "+action,()=>{
    const base={surface_id:"ui_task_12345678901234567890",revision:1,idempotency_key:"action-test"};
    assert.throws(()=>InteractionRequest.parse({...base,action,component_id:"root",value:1}));
    assert.deepEqual(InteractionRequest.parse({...base,action:"state",values:{selected:0}}).values,{selected:0});
  });
}

it("keeps a saved trend bound to its restricted connection when resuming a session", async t => {
  const sql = "SELECT day::text AS day, sum(amount) AS income FROM public.sales GROUP BY day ORDER BY day";
  let resultId = "";
  const h = await harness(turn => {
    if (turn === 0) return plan;
    if (turn === 1) return { name: "query_execute", args: { sql } };
    const ref = resultId+"#row=1&col=1";
    return {content:"第二天收入 98.1200 "+ref+fence('data ["day","income"]\nconst [selected,pick]=useState(1)\n<linechart values={rows.map(r=>r[1])} labels={rows.map(r=>r[0])} value={selected} onChange={pick}/>')};
  },{intelligentUI:true});
  t.after(() => h.close());
  const profile = "销售分析";
  const connection = { ...h.config, analysisScopes: ["public"], productionScopes: ["public"], color: "blue" };
  const send = (path: string, body: object, method = "POST") => fetch(h.base + path, {
    method, headers: { ...h.auth, "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const saved = await send("/v1/connections/profiles/" + encodeURIComponent(profile), { connection, rememberSecret: false }, "PUT");
  assert.equal(saved.status, 200);
  const request = { profile, draft: { ...connection, password: "" }, credentials: { password: h.config.password } };
  const created = await send("/v1/sessions", request);
  assert.equal(created.status, 201);
  const { session: { session_id: id } } = await created.json() as { session: { session_id: string } };
  const session = h.service.getSession(id, h.owner);
  assert.deepEqual(session.db.scopesView, ["public"]);
  await assert.rejects(session.db.query("SELECT * FROM sales"), { code: "SQL_SCOPE_VIOLATION" });
  const task = session.submit("查看每日收入趋势");
  session.watch(task.id, event => {
    if (event.type === "dataset_ready") resultId = String(event.data.result_id);
  });
  await until(() => Boolean(task.finished_at), 22_000);
  assert.equal(task.status, "succeeded", JSON.stringify({error:task.error,resultId,review:task.analysis_review}));
  assert.ok(task.surface_id);
  const result = await fetch(h.base + "/v1/results/" + resultId, { headers: h.auth });
  assert.equal("trend_eligible" in (await result.json() as object),false);
  const value = { selected:0 };
  const changed = await h.service.interactPresentation(task.id, h.owner, {
    surface_id: task.surface_id, revision: 1, idempotency_key: "scoped-trend", action:"state", values:value,
  });
  await h.service.closeSession(id, h.owner);
  const path = "/v1/sessions/" + id + "/reconnect";
  const mismatch = await send(path, { connection: h.config });
  assert.equal((await mismatch.json() as { error: { code: string } }).error.code, "INVALID_INPUT");
  const resumed = await send(path, request);
  assert.equal(resumed.status, 200);
  const restored = await h.service.readPresentation(task.id, h.owner);
  assert.equal(restored.revision, changed.revision);
  assert.deepEqual(restored.view.inputs,value);
  assert.deepEqual(restored.review.refs, []);
});