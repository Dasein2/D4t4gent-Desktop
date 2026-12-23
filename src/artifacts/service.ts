import { AppError } from "../errors.js";
import type { ResultStore, ResultMeta } from "../results/store.js";
import type { CalculationFile } from "../results/batches.js";
import { csvDocument, csvLine, UTF8_BOM } from "./csv.js";
import { resolveRef, type ResolvedRef } from "./refs.js";
import { ArtifactStore } from "./store.js";
import type { Artifact } from "./types.js";

/** Calculation exports and read-only access to archived evidence. */
export class ArtifactService {
  constructor(
    readonly store: ArtifactStore,
    private readonly results: ResultStore,
  ) {}

  /** Approved file types only. Keep decimals and integers as their lossless stored strings. */
  async renderCalculationFile(file: CalculationFile, meta: ResultMeta, check: () => void) {
    const csv = file.format === "csv";
    if ((!csv && file.format !== "json") || !/^[A-Za-z][A-Za-z0-9_]{0,31}[.](csv|json)$/.test(file.filename)
      || !file.filename.endsWith("." + file.format) || file.result_id !== meta.id)
      throw new AppError("ARTIFACT_FAILED", "Invalid file manifest");
    const chunks: string[] = [];
    let bytes = 0, count = 0;
    const append = (text: string) => {
      bytes += Buffer.byteLength(text);
      if (bytes > 20 * 1024 * 1024) throw new AppError("ARTIFACT_LIMIT_REACHED", "Export exceeds the download cap");
      chunks.push(text);
    };
    append(csv ? UTF8_BOM + csvLine(meta.columns.map(c => c.name))
      : JSON.stringify({ result_id: meta.id, synthetic: file.synthetic, columns: meta.columns }).slice(0, -1) + ',"rows":[');
    for await (const row of this.results.iterateRows(meta.id)) {
      if (count % 256 === 0) check();
      append(csv ? csvLine(row) : (count ? "," : "") + JSON.stringify(row));
      count++;
    }
    check();
    if (count !== meta.rowCount) throw new AppError("ARTIFACT_FAILED", "Incomplete stored export");
    if (!csv) append("]}");
    return chunks.join("");
  }

  async get(id: string): Promise<Artifact | undefined> {
    return this.store.get(id);
  }

  async listBySession(sessionId: string, includeArchived = false) {
    const list = await this.store.listBySession(sessionId);
    return includeArchived ? list : list.filter(e => !e.archived);
  }

  async archive(id: string, sessionId: string, archived: boolean) {
    await this.ownedBy(id, sessionId);
    await this.store.archive(id, sessionId, archived);
  }

  /** Load an artifact and re-check it belongs to a session the caller can see. */
  async ownedBy(id: string, sessionId: string): Promise<Artifact> {
    const artifact = await this.store.get(id);
    if (!artifact) throw new AppError("ARTIFACT_NOT_FOUND", `Artifact ${id} was not found`);
    if (artifact.session_id !== sessionId) throw new AppError("FORBIDDEN", "Artifact belongs to another session");
    return artifact;
  }

  resolve(ref: string, artifact: Artifact): ResolvedRef | undefined {
    if (!artifact.data) return undefined;
    if (!ref.startsWith(`${artifact.id}#`)) {
      throw new AppError(
        "INVALID_INPUT",
        `Ref ${ref} does not belong to artifact ${artifact.id}`,
      );
    }
    return resolveRef(ref, artifact.data);
  }

  /** CSV of the snapshot, not of the original result: the artifact is the durable, complete object. */
  csv(artifact: Artifact): { filename: string; body: string } {
    if (!artifact.data) throw new AppError("ARTIFACT_FAILED", `Artifact ${artifact.id} has no data snapshot`);
    const header = artifact.data.columns.map((column) => column.name);
    const body = csvDocument(header, artifact.data.rows);
    const slug = (artifact.spec.title ?? artifact.spec.type)
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60);
    return { filename: `${artifact.id}${slug ? `-${slug}` : ""}.csv`, body };
  }
}
