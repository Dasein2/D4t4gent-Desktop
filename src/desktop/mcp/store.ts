import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { BusinessContextId } from "../../business-context/types.js";
import { AppError } from "../../errors.js";

export const DESKTOP_OWNER = "account/desktop";
// Profiles saved before stable UUIDs received a hexadecimal ID on migration.
export const profileId = z.union([z.uuid(), z.string().regex(/^[0-9a-f]{64}$/)]);
export const identifier = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^\x00-\x1f]+$/);
export const relation = z.strictObject({ schema: identifier, name: identifier });
export const dbScopes = z.array(identifier).min(1).max(128);
const document = z.strictObject({ id: BusinessContextId, revision: z.uuid() });
const grant = z
  .strictObject({
    profileId,
    fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
    mode: z.enum(["documents", "structure", "confirm", "query"]),
    scopes: z.array(identifier).max(128),
    // Broad access must be explicit even if a buggy editor omits the selected tables.
    allTables: z.literal(true).optional(),
    tables: z.array(relation).min(1).max(256).optional(),
    documents: z.array(document).max(100),
  })
  .superRefine((g, ctx) => {
    if (
      g.mode === "documents"
        ? g.scopes.length || g.tables || g.allTables || !g.documents.length
        : !g.scopes.length || Boolean(g.allTables) === Boolean(g.tables)
    )
      ctx.addIssue({ code: "custom", message: "请选择授权范围或至少一篇文档。" });
    if (
      new Set(g.scopes).size !== g.scopes.length ||
      new Set(g.documents.map(d => d.id)).size !== g.documents.length ||
      g.tables?.some(t => !g.scopes.includes(t.schema)) ||
      (g.tables && new Set(g.tables.map(t => JSON.stringify([t.schema, t.name]))).size !== g.tables.length)
    )
      ctx.addIssue({ code: "custom", message: "授权范围重复或表不属于所选范围。" });
  });
export const clientDraft = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .regex(/^[^\x00-\x1f\u202a-\u202e\u2066-\u2069]+$/),
  enabled: z.boolean(),
  expiresAt: z.iso.datetime().nullable(),
  maxRows: z.int().min(1).max(1000),
  timeoutSeconds: z.int().min(3).max(60),
  callsPerMinute: z.int().min(1).max(120),
  grants: z
    .array(grant)
    .max(50)
    .refine(a => new Set(a.map(g => g.profileId)).size === a.length),
});
const clientRecord = clientDraft.extend({
  id: z.uuid(),
  key: z.string().regex(/^[0-9a-f]{64}$/),
  updatedAt: z.iso.datetime(),
});
const stateSchema = z.strictObject({
  version: z.literal(1),
  revision: z.uuid(),
  channel: z.uuid(),
  enabled: z.boolean(),
  clients: z.array(clientRecord).max(32),
});
export type Grant = z.infer<typeof grant>;
export type Client = z.infer<typeof clientRecord>;
export type Draft = z.infer<typeof clientDraft>;
export type State = z.infer<typeof stateSchema>;
export type Receipt = {
  at: string;
  client: string;
  clientId: string;
  asset?: string;
  action: string;
  status: string;
  durationMs?: number;
  rows?: number;
  bytes?: number;
  requestId?: string;
  assetId?: string;
  documentId?: string;
  documentRevision?: string;
};

export const newKey = () => randomBytes(32).toString("hex");
export const active = (c: Client) => c.enabled && (!c.expiresAt || Date.parse(c.expiresAt) > Date.now());
export function changed(): never {
  throw new AppError("ASSET_CHANGED", "授权、连接或文档已变化，请刷新后重新核对。");
}

// The only writer is the desktop host. Neither the bridge nor any MCP tool opens user files.
export class McpStore {
  private readonly path: string;
  private readonly auditPath: string;
  private readonly key: Buffer;
  private current: State;
  readonly recent: Receipt[] = [];
  auditFailed = false;

  constructor(dataDir: string, masterKey: string) {
    if (!masterKey) throw new Error("Missing desktop key");
    const folder = join(dataDir, "mcp");
    this.path = join(folder, "access.v1");
    this.auditPath = join(folder, "activity.v1");
    this.key = createHmac("sha256", masterKey).update("d4t4gent/desktop/mcp/store/v1").digest();
    this.current = existsSync(this.path)
      ? stateSchema.parse(this.read(this.path))
      : { version: 1, channel: randomUUID(), revision: randomUUID(), clients: [], enabled: false };
    if (existsSync(this.auditPath)) {
      try {
        this.recent.push(...(this.read(this.auditPath) as Receipt[]).slice(0, 300));
      } catch {
        this.auditFailed = true;
      }
    }
  }

  get state() {
    return this.current;
  }

  save(revision: string, update: Pick<State, "enabled" | "clients">) {
    if (revision !== this.current.revision) changed();
    const next = { ...this.current, enabled: update.enabled, clients: update.clients, revision: randomUUID() };
    stateSchema.parse(next);
    this.write(this.path, next);
    this.current = next;
  }

  log(event: Omit<Receipt, "at">) {
    this.recent.unshift({ ...event, at: new Date().toISOString() });
    this.recent.length = Math.min(this.recent.length, 300);
    try {
      this.write(this.auditPath, this.recent);
      this.auditFailed = false;
    } catch {
      this.auditFailed = true;
    }
  }

  private read(path: string): unknown {
    const bytes = readFileSync(path);
    const cipher = createDecipheriv("aes-256-gcm", this.key, bytes.subarray(0, 12));
    cipher.setAAD(Buffer.from(path === this.path ? "access.v1" : "activity.v1"));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString("utf8"));
  }

  private write(path: string, value: unknown) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    cipher.setAAD(Buffer.from(path === this.path ? "access.v1" : "activity.v1"));
    const data = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
    mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
    const tmp = path + "." + randomUUID() + ".tmp";
    try {
      writeFileSync(tmp, Buffer.concat([iv, cipher.getAuthTag(), data]), { mode: 0o600, flag: "wx", flush: true });
      renameSync(tmp, path);
    } finally {
      rmSync(tmp, { force: true });
    }
  }
}
