import { randomUUID } from "node:crypto";
import type { ArtifactService } from "../src/artifacts/service.js";
import type { Artifact, ChartSpec } from "../src/artifacts/types.js";
import type { ResultStore } from "../src/results/store.js";

/** Seed an old immutable snapshot for read/retention tests. No plotting engine or chart creation API. */
export async function archivedEvidence(service: ArtifactService, results: ResultStore,
    {sessionId, taskId, spec}: {sessionId:string; taskId?:string; spec:ChartSpec}) {
  const meta = await results.get(spec.result_id);
  if (!meta || meta.sessionId !== sessionId) throw Error("Missing fixture result");
  const id = "art_" + randomUUID().replaceAll("-","").slice(0,20);
  const fields = [spec.x?.field,spec.y?.field,spec.value?.field].filter(Boolean);
  const columns = meta.columns.filter(c => !fields.length || fields.includes(c.name)).map(c => ({...c,
    role: c.name===spec.x?.field ? "x" as const : c.name===spec.y?.field ? "y" as const :
      c.name===spec.value?.field ? "value" as const : "column" as const}));
  const rows: unknown[][] = [];
  for await(const row of results.iterateRows(meta.id)) rows.push(columns.map(c=>row[meta.columns.findIndex(f=>f.name===c.name)]));
  const artifact: Artifact = {
    id, kind:"chart", status:"ready", session_id:sessionId, task_id:taskId, spec_version:1, spec_hash:id, spec,
    created_at:meta.createdAt, data:{columns,rows,row_key:columns.filter(c=>c.role==="x"||c.role==="y").map(c=>c.name)},
    source:{session_id:sessionId,task_id:taskId,result_id:meta.id,row_count:meta.rowCount,sql:meta.sql,executed_at:meta.createdAt,truncated:meta.truncated},
  };
  await service.store.save(artifact);
  return {artifact};
}
