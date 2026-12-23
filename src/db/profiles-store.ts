import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID, scryptSync } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { AppError } from "../errors.js";
import { ConnectionConfig } from "./types.js";

/**
 * Saved connection profiles live on the service, not in a browser, so the console and any API
 * caller share the same set.
 *
 * Account profiles encrypt the entire connection using a per-owner key derived from
 * DATA_AGENT_PROFILE_SECRET_KEY. Legacy profiles keep public fields and opt in to encrypting
 * just the credentials. Writes requiring encryption fail if the key is missing.
 */
export const PROFILE_NAME = /^(?!\.{1,2}$)(?! )(?!.* $)[\p{L}\p{M}\p{N} ._:-]{1,60}$/u;
export const SHARED_OWNER = "shared";

export interface SharedProfileMetadata {
  description: string;
  createdBy: string;
  enabled: boolean;
  version: number;
}

export const ProfileMetadata = z.object({
  edit: z.object({ id: z.string().min(1), name: z.string() }).optional(),
  group: z.string().trim().max(60).optional(),
});
export const SaveProfileRequest = ProfileMetadata.extend({
  connection: ConnectionConfig,
  /** Keep password / SSH credentials with the profile. Requires DATA_AGENT_PROFILE_SECRET_KEY. */
  rememberSecret: z.boolean().optional().default(false),
});
export type SaveProfileRequest = z.infer<typeof SaveProfileRequest>;

/** What the API returns: never includes secrets, only whether some are stored. */
export interface ProfileView {
  id: string;
  name: string;
  group?: string;
  config: Record<string, unknown>;
  hasSecret: boolean;
  updatedAt: string;
}

interface Secrets {
  clientKey?: string;
  password?: string;
  ssh?: Array<{ password?: string; privateKey?: string; passphrase?: string }>;
}

interface StoredProfile {
  id: string;
  name: string;
  owner: string;
  group?: string;
  config?: Record<string, unknown>;
  /** `v1:<iv>:<tag>:<ciphertext>` for legacy secrets; v2 for the entire account connection. */
  secret?: string;
  /** Only a rename retains the MCP revision. Bound to the exact replacement ciphertext. */
  sealedRevision?: string;
  updatedAt: string;
  shared?: SharedProfileMetadata;
}

interface StoreFile {
  version: 1;
  profiles: StoredProfile[];
}

/** Connection fields that are credentials; everything else is safe to keep in clear text. */
function splitSecrets(connection: ConnectionConfig): { config: Record<string, unknown>; secrets: Secrets } {
  const config: Record<string, unknown> = structuredClone(connection);
  const secrets: Secrets = {};
  if (config.password) secrets.password = String(config.password);
  delete config.password;
  if (connection.ssl?.key) {
    secrets.clientKey = connection.ssl.key;
    delete (config.ssl as Record<string, unknown>).key;
  }

  if (connection.ssh) {
    const hops = connection.ssh.hops.map((hop, index) => {
      const copy = { ...hop, auth: { ...hop.auth } as Record<string, unknown> };
      const stored: NonNullable<Secrets["ssh"]>[number] = {};
      if ("password" in hop.auth && hop.auth.password) stored.password = hop.auth.password;
      if ("privateKey" in hop.auth && hop.auth.privateKey) stored.privateKey = hop.auth.privateKey;
      if ("passphrase" in hop.auth && hop.auth.passphrase) stored.passphrase = hop.auth.passphrase;
      delete copy.auth.password;
      delete copy.auth.privateKey;
      delete copy.auth.passphrase;
      if (Object.keys(stored).length > 0) {
        secrets.ssh = secrets.ssh ?? [];
        secrets.ssh[index] = stored;
      }
      return copy;
    });
    config.ssh = { hops };
  }
  return { config, secrets };
}

function mergeSecrets(config: Record<string, unknown>, secrets: Secrets | undefined): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...structuredClone(config), password: secrets?.password ?? "" };
  if (merged.ssl && secrets?.clientKey) (merged.ssl as Record<string, unknown>).key = secrets.clientKey;
  const ssh = merged.ssh as { hops?: Array<Record<string, unknown>> } | undefined;
  if (ssh?.hops && secrets?.ssh) {
    merged.ssh = {
      hops: ssh.hops.map((hop, index) => {
        const stored = secrets.ssh?.[index];
        if (!stored) return hop;
        const auth = { ...(hop.auth as Record<string, unknown>) };
        if (stored.password) auth.password = stored.password;
        if (stored.privateKey) auth.privateKey = stored.privateKey;
        if (stored.passphrase) auth.passphrase = stored.passphrase;
        return { ...hop, auth };
      }),
    };
  }
  return merged;
}

function hasSecrets(secrets: Secrets | undefined): boolean {
  if (!secrets) return false;
  if (secrets.password || secrets.clientKey) return true;
  return (secrets.ssh ?? []).some((entry) => entry && (entry.password || entry.privateKey || entry.passphrase));
}

export class ProfileStore {
  private readonly key?: Buffer;
  private profiles: StoredProfile[] = [];

  constructor(
    private readonly file: string,
    secretKey?: string,
    private readonly max = 50,
    private readonly sharedMax = 100,
  ) {
    if (secretKey) this.key = scryptSync(secretKey, "data-agent-connections-v1", 32);
    this.load();
  }

  /** Whether this deployment can keep profile secrets at all. */
  get secretStorageEnabled(): boolean {
    return this.key !== undefined;
  }

  list(owner: string): ProfileView[] {
    return this.profiles
      .filter((profile) => profile.owner === owner)
      .map((profile) => this.view(profile))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  get(owner: string, name: string): ProfileView | undefined {
    const profile = this.find(owner, name);
    return profile ? this.view(profile) : undefined;
  }

  getById(owner: string, id: string): ProfileView | undefined {
    const record = this.profiles.find(profile => profile.owner === owner && profile.id === id);
    return record && this.view(record);
  }

  sharedRecords() {
    return this.profiles.filter(profile => profile.owner === SHARED_OWNER).map(({ id, name, shared }) => ({ id, name, ...shared! }));
  }

  sharedMetadata(id: string) {
    return this.profiles.find(profile => profile.owner === SHARED_OWNER && profile.id === id)?.shared;
  }

  saveShared(id: string | undefined, name: string, group: string | undefined, config: ConnectionConfig,
    metadata: Omit<SharedProfileMetadata, "version">, expectedVersion?: number) {
    const old = id ? this.profiles.find(record => record.owner === SHARED_OWNER && record.id === id) : undefined;
    if (id && (!old || old.shared?.version !== expectedVersion)) {
      throw new AppError("ASSET_CHANGED", "资产已更改，请刷新后重试");
    }
    const sameName = this.find(SHARED_OWNER, name);
    if (sameName && sameName !== old) throw new AppError("INVALID_INPUT", "已存在同名共享资产");
    if (!old && this.sharedRecords().length >= this.sharedMax) {
      throw new AppError("PROFILE_LIMIT_REACHED", `共享资产数量已达到上限（${this.sharedMax}）`);
    }
    const shared = { ...metadata, version: (old?.shared?.version ?? 0) + 1 };
    const record: StoredProfile = { id: id ?? randomUUID(), name, group, owner: SHARED_OWNER, shared, updatedAt: new Date().toISOString() };
    record.secret = this.encrypt(JSON.stringify(config), record);
    this.replace(old, record);
    return this.view(record);
  }

  removeShared(id: string): void {
    this.commit(this.profiles.filter(record => record.owner !== SHARED_OWNER || record.id !== id));
  }

  connectionById(owner: string, id: string): ConnectionConfig | undefined {
    const record = this.profiles.find((profile) => profile.owner === owner && profile.id === id);
    return record && (this.isAccount(record) || record.secret
      ? ConnectionConfig.parse(this.readConnection(record)) : undefined);
  }

  /** Full credential saves always start a new revision, even when restoring old values. */
  connectionRevision(owner: string, id: string): string | undefined {
    const record = this.profiles.find(profile => profile.owner === owner && profile.id === id);
    if (!record || !this.isAccount(record) || !record.secret) return undefined;
    const current = createHash("sha256").update(record.secret).digest("hex");
    if (!record.sealedRevision) return current;
    // A credential write by an older app may have kept the metadata but replaced the secret.
    // A stale or invalid receipt must never carry an earlier grant to different credentials.
    try {
      const [bound, revision] = this.decrypt(record.sealedRevision, record).split(":");
      if (bound === current && revision && /^[0-9a-f]{64}$/.test(revision)) return revision;
    } catch { /* An unreadable receipt cannot preserve an old grant. */ }
    return current;
  }

  /**
   * Stores a confirmed host key without touching the rest of the profile. Pinning is a separate
   * action from saving: it must not rewrite the connection or drop the encrypted credentials that
   * were saved earlier.
   */
  pinHostKey(owner: string, name: string, hopIndex: number, fingerprint: string): ProfileView {
    const existing = this.find(owner, name);
    if (!existing) throw new AppError("NOT_FOUND", `Connection profile "${name}" not found`);
    const config = this.isAccount(existing) ? this.readConnection(existing) : structuredClone(existing.config!);
    const ssh = config.ssh as { hops: Array<{ hostFingerprint?: string; host: string }> } | undefined;
    const hop = ssh?.hops[hopIndex];
    if (!hop) {
      throw new AppError("INVALID_INPUT", `Connection profile "${name}" has no SSH hop ${hopIndex + 1}`);
    }
    hop.hostFingerprint = fingerprint;
    const next = { ...existing, updatedAt: new Date().toISOString() };
    if (this.isAccount(next)) {
      delete next.sealedRevision;
      next.secret = this.encrypt(JSON.stringify(config), next);
    } else next.config = config;
    this.replace(existing, next);
    return this.view(next);
  }

  private editTarget(owner: string, currentName: string, edit?: SaveProfileRequest["edit"]) {
    if (owner === SHARED_OWNER) throw new AppError("FORBIDDEN", "Use the shared asset administration API");
    const existing = this.find(owner, currentName);
    if (edit && !existing) throw new AppError("NOT_FOUND", "找不到原连接，请刷新后重试");
    if (edit && existing?.id !== edit.id) throw new AppError("ASSET_CHANGED", "原连接已更改，请刷新后重试");
    const name = edit?.name ?? currentName;
    if (!PROFILE_NAME.test(name)) {
      throw new AppError("PROFILE_NAME_INVALID", '连接名称限 1–60 个字，支持中文、字母、数字、空格和 . _ : -');
    }
    if (currentName !== name && this.find(owner, name)) throw new AppError("INVALID_INPUT", "已存在同名连接，请更换名称");
    return { existing, name };
  }

  /** Saves or replaces a profile. `rememberSecret` controls legacy profiles only. */
  save(owner: string, currentName: string, connection: ConnectionConfig, rememberSecret: boolean, group?: string,
    edit?: SaveProfileRequest["edit"]): ProfileView {
    const { existing, name } = this.editTarget(owner, currentName, edit);
    if (Boolean(connection.ssl?.cert) !== Boolean(connection.ssl?.key))
      throw new AppError("INVALID_INPUT", "请同时提供 TLS 客户端证书和私钥");
    if (connection.ssh && connection.proxy)
      throw new AppError("INVALID_INPUT", "SSH 跳板和 HTTP 代理请二选一");
    if ((connection.analysisScopes || connection.productionScopes) && connection.workspace)
      throw new AppError("INVALID_INPUT", "限定分析范围或按库保护时，请关闭数据库工作区");
    const account = owner.startsWith("account/");
    const { config, secrets } = splitSecrets(connection);
    const keepSecret = rememberSecret && hasSecrets(secrets);
    if ((account || keepSecret) && !this.key) {
      throw new AppError(
        "PROFILE_SECRET_STORAGE_DISABLED",
        "This deployment cannot store profile secrets: set DATA_AGENT_PROFILE_SECRET_KEY and restart, " +
          (account ? "then try again." : "or save the profile without the password."),
      );
    }

    if (!existing && this.profiles.filter((profile) => profile.owner === owner).length >= this.max) {
      throw new AppError(
        "PROFILE_LIMIT_REACHED",
        `This caller already holds ${this.max} saved connection profiles; delete one first`,
      );
    }

    const record: StoredProfile = { id: existing?.id ?? randomUUID(), name, owner, updatedAt: new Date().toISOString() };
    const nextGroup = group === undefined ? existing?.group : group;
    if (nextGroup) record.group = nextGroup;
    if (account) record.secret = this.encrypt(JSON.stringify(connection), record);
    else {
      record.config = config;
      if (keepSecret) record.secret = this.encrypt(JSON.stringify(secrets));
    }
    this.replace(existing, record);
    return this.view(record);
  }

  remove(owner: string, name: string, expectedId?: string): void {
    const profile = this.find(owner, name);
    if (!profile) throw new AppError("NOT_FOUND", `Connection profile "${name}" not found`);
    if (expectedId !== undefined && profile.id !== expectedId) throw new AppError("ASSET_CHANGED", "原连接已更改，请刷新后重试");
    this.commit(this.profiles.filter((entry) => entry !== profile));
  }

  /** Rename the caller's group without touching profile IDs or encrypted credentials. */
  renameGroup(owner: string, from: string, to: string): number {
    const members = this.profiles.filter((entry) => entry.owner === owner && (entry.group ?? "") === from);
    if (!members.length) throw new AppError("NOT_FOUND", "找不到该连接分组");
    if (from === to) return members.length;
    if (this.profiles.some((entry) => entry.owner === owner && entry.group === to)) {
      throw new AppError("INVALID_INPUT", "已存在同名分组");
    }
    const updatedAt = new Date().toISOString();
    this.commit(this.profiles.map((entry) => members.includes(entry) ? { ...entry, group: to, updatedAt } : entry));
    return members.length;
  }

  /** A metadata change never takes credentials from the editor. */
  setGroup(owner: string, name: string, group?: string): ProfileView {
    return this.updateMetadata(owner, name, { group });
  }

  updateMetadata(owner: string, currentName: string, changes: z.infer<typeof ProfileMetadata>): ProfileView {
    const { existing, name } = this.editTarget(owner, currentName, changes.edit);
    if (!existing) throw new AppError("NOT_FOUND", `Connection profile "${currentName}" not found`);
    const next: StoredProfile = { ...existing, name, updatedAt: new Date().toISOString() };
    if (name !== currentName && this.isAccount(existing)) {
      // Account credentials authenticate the name. Keep the existing on-disk format and
      // bind the original connection to its new name in the same atomic write.
      next.secret = this.encrypt(JSON.stringify(this.readConnection(existing)), next);
      const revision = this.connectionRevision(owner, existing.id);
      if (!revision) throw new AppError("ASSET_CHANGED", "连接已失效，请刷新后重试");
      const bound = createHash("sha256").update(next.secret).digest("hex");
      next.sealedRevision = this.encrypt(bound + ":" + revision, next);
    }
    const group = changes.edit && changes.group === undefined ? existing.group : changes.group;
    if (group) next.group = group;
    else delete next.group;
    const view = this.view(next);
    this.replace(existing, next);
    return view;
  }

  /** Full connection for a session/test call, with stored secrets merged back in. */
  reveal(owner: string, name: string): Record<string, unknown> {
    const profile = this.find(owner, name);
    if (!profile) throw new AppError("NOT_FOUND", `Connection profile "${name}" not found`);
    return this.readConnection(profile);
  }

  private isAccount(profile: StoredProfile): boolean {
    return profile.owner === SHARED_OWNER || profile.owner.startsWith("account/");
  }

  private readConnection(profile: StoredProfile): Record<string, unknown> {
    try {
      if (this.isAccount(profile)) return JSON.parse(this.decrypt(profile.secret!, profile));
      const secrets = profile.secret ? JSON.parse(this.decrypt(profile.secret)) as Secrets : undefined;
      return mergeSecrets(profile.config!, secrets);
    } catch {
      throw new AppError("PROFILE_SECRET_STORAGE_DISABLED",
        `Stored secret for profile "${profile.name}" cannot be decrypted. Restore DATA_AGENT_PROFILE_SECRET_KEY or re-save the profile.`);
    }
  }

  private replace(existing: StoredProfile | undefined, next: StoredProfile): void {
    this.commit(existing ? this.profiles.map((entry) => entry === existing ? next : entry) : [...this.profiles, next]);
  }

  private find(owner: string, name: string): StoredProfile | undefined {
    return this.profiles.find((profile) => profile.owner === owner && profile.name === name);
  }

  private view(profile: StoredProfile): ProfileView {
    return {
      id: profile.id,
      name: profile.name,
      group: profile.group,
      config: this.isAccount(profile) ? splitSecrets(ConnectionConfig.parse(this.readConnection(profile))).config : structuredClone(profile.config!),
      hasSecret: Boolean(profile.secret),
      updatedAt: profile.updatedAt,
    };
  }

  private aad(profile: StoredProfile): Buffer {
    return Buffer.from(JSON.stringify(profile.owner === SHARED_OWNER ? [profile.owner, profile.id] : [profile.owner, profile.id, profile.name]));
  }

  private secretVersion(profile?: StoredProfile): string {
    return profile?.owner === SHARED_OWNER ? "v3" : profile ? "v2" : "v1";
  }

  private keyFor(profile?: StoredProfile): Buffer {
    if (!this.key) throw new AppError("PROFILE_SECRET_STORAGE_DISABLED", "No profile secret key configured");
    return profile ? createHmac("sha256", this.key).update(`data-agent-profile-${this.secretVersion(profile)}:${profile.owner}`).digest() : this.key;
  }

  private encrypt(plain: string, profile?: StoredProfile): string {
    const key = this.keyFor(profile);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    if (profile) cipher.setAAD(this.aad(profile));
    const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
    return [this.secretVersion(profile), iv.toString("base64"), cipher.getAuthTag().toString("base64"), ciphertext.toString("base64")].join(":");
  }

  private decrypt(encoded: string, profile?: StoredProfile): string {
    const key = this.keyFor(profile);
    const [version, iv, tag, ciphertext] = encoded.split(":");
    if (version !== this.secretVersion(profile) || !iv || !tag || !ciphertext) throw new Error("unsupported secret format");
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
    if (profile) decipher.setAAD(this.aad(profile));
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64")), decipher.final()]).toString("utf8");
  }

  private load(): void {
    if (!existsSync(this.file)) return;
    const parsed = JSON.parse(readFileSync(this.file, "utf8")) as StoreFile;
    if (parsed?.version !== 1 || !Array.isArray(parsed.profiles) || parsed.profiles.some(
      (profile) => !profile || typeof profile.name !== "string" || typeof profile.owner !== "string" ||
        (this.isAccount(profile) ? typeof profile.id !== "string" || typeof profile.secret !== "string" : !profile.config),
    )) {
      throw new Error("Invalid connection profile store; restore or repair connections.json before starting the service");
    }
    // Legacy profiles had no ID. Keep a deterministic ID until the next normal store write.
    this.profiles = parsed.profiles.map((p) => ({ ...p, id: p.id ?? createHash("sha256").update(JSON.stringify([p.owner, p.name])).digest("hex") }));
  }

  private commit(profiles: StoredProfile[]): void {
    const payload: StoreFile = { version: 1, profiles };
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    renameSync(tmp, this.file);
    this.profiles = profiles;
    try {
      chmodSync(this.file, 0o600);
    } catch {
      /* best effort on filesystems without POSIX modes */
    }
  }
}
