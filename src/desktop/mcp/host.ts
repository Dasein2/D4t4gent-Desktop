import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { Express, Request, Response } from "express";
import { z } from "zod";
import type { AnalysisService } from "../../agent/service.js";
import { AppError } from "../../errors.js";
import { McpAssets } from "./assets.js";
import { McpListener } from "./listener.js";
import {
  active,
  changed,
  clientDraft,
  dbScopes,
  DESKTOP_OWNER,
  McpStore,
  newKey,
  profileId,
  type Client,
  type Draft,
} from "./store.js";
import { McpTools } from "./tools.js";

const revision = z.strictObject({ revision: z.uuid() });
const profile = z.strictObject({ fingerprint: z.string().regex(/^[a-f0-9]{64}$/) });
const update = revision.extend({ client: clientDraft });
const APP = "/v1/desktop/mcp";

export class DesktopMcp {
  private readonly store: McpStore;
  private readonly assets: McpAssets;
  private readonly tools: McpTools;
  private readonly listener: McpListener;
  private readonly watchers = new Set<Response>();
  private readonly heartbeat: NodeJS.Timeout;
  private starting = false;
  private closed = false;
  private lastAlert = 0;

  constructor(
    service: AnalysisService,
    private readonly onApprovalRequested?: () => void
  ) {
    const config = service.config;
    if (service.accounts || config.host !== "127.0.0.1" || !config.profileSecretKey || !config.apiToken)
      throw new Error("Invalid desktop security context");
    this.store = new McpStore(config.dataDir, config.profileSecretKey);
    this.assets = new McpAssets(service);
    this.tools = new McpTools(this.store, this.assets, requested => this.notify(requested));
    this.listener = new McpListener(this.store, this.tools, () => this.notify());
    this.heartbeat = setInterval(() => this.broadcast(": keepalive\n\n"), 25000);
    this.heartbeat.unref();
  }

  async resume() {
    if (this.store.state.enabled && !this.closed) await this.listener.start().catch(() => this.listener.stop());
  }

  shutdown() {
    this.closed = true;
    clearInterval(this.heartbeat);
    for (const res of this.watchers) res.end();
    this.watchers.clear();
    this.listener.shutdown();
  }

  private notify(requested = false) {
    if (this.closed) return;
    if (requested && Date.now() - this.lastAlert >= 15_000) {
      this.lastAlert = Date.now();
      try {
        this.onApprovalRequested?.();
      } catch {
        /* Native reminders are best effort. */
      }
    }
    if (!this.watchers.size) return;
    const state = this.store.state;
    const event = JSON.stringify({
      pending: this.tools.pending().map(p => p.id),
      revision: state.revision,
      listening: this.listener.listening,
      connected: Object.fromEntries(state.clients.map(c => [c.id, this.listener.connected(c.id)])),
    });
    this.broadcast("data: " + event + "\n\n");
  }

  private broadcast(message: string) {
    for (const res of this.watchers) {
      if (res.writableEnded || res.destroyed || res.writableLength > 32768) {
        this.watchers.delete(res);
        if (!res.destroyed && !res.writableEnded) res.end();
      } else res.write(message);
    }
  }

  private view() {
    const state = this.store.state;
    return {
      enabled: state.enabled,
      listening: this.listener.listening,
      revision: state.revision,
      clients: state.clients.map(({ key, ...client }) => ({
        ...client,
        connected: this.listener.connected(client.id),
      })),
      assets: this.assets.list(),
      pending: this.tools.pending(),
      running: this.tools.running(),
      recent: this.store.recent,
      auditFailed: this.store.auditFailed,
    };
  }

  private client(id: string) {
    const client = this.store.state.clients.find(c => c.id === id);
    if (!client) throw new AppError("NOT_FOUND", "未找到客户端。");
    return client;
  }

  private apply(
    expected: string,
    clients: Client[],
    action: string,
    client?: Client,
    enabled = this.store.state.enabled
  ) {
    if (this.closed || this.store.state.revision !== expected) changed();
    try {
      this.store.save(expected, { clients, enabled });
    } catch {
      this.listener.stop();
      this.tools.cancelAll();
      throw new AppError(
        "SESSION_UNAVAILABLE",
        "无法写入授权，已断开所有客户端。请检查磁盘并重新保存，重启仍会读取上次保存的设置。"
      );
    }
    this.listener.refresh();
    if (!enabled) this.listener.stop();
    this.store.log({ client: client?.name ?? "MCP 服务", clientId: client?.id ?? "", action, status: "OK" });
    this.notify();
  }

  private async toggle(expected: string, enabled: boolean) {
    if (this.starting || this.store.state.revision !== expected) changed();
    if (enabled) {
      this.starting = true;
      try {
        await this.listener.start();
      } catch {
        throw new AppError("SESSION_UNAVAILABLE", "本机 MCP 通道启动失败，请重新打开桌面应用。");
      } finally {
        this.starting = false;
      }
    }
    try {
      this.apply(expected, this.store.state.clients, enabled ? "start" : "stop", undefined, enabled);
    } catch (error) {
      if (!this.store.state.enabled || this.closed) this.listener.stop();
      throw error;
    }
  }

  private async save(expected: string, draft: Draft, id?: string) {
    const { clients, revision } = this.store.state;
    if (revision !== expected) changed();
    const old = id ? this.client(id) : undefined;
    if (!old && clients.length >= 32) throw new AppError("INVALID_INPUT", "最多可配置 32 个客户端。");
    if (clients.some(c => c !== old && c.name.toLowerCase() === draft.name.toLowerCase()))
      throw new AppError("INVALID_INPUT", "已有同名客户端，请更换名称。");
    if (draft.enabled && (!draft.grants.length || (draft.expiresAt && Date.parse(draft.expiresAt) <= Date.now())))
      throw new AppError("INVALID_INPUT", "请至少授权一项资产，并检查有效期。");
    await this.assets.verify(draft.grants, old?.grants ?? []);
    const client = {
      ...draft,
      id: old?.id ?? randomUUID(),
      key: old?.key ?? newKey(),
      updatedAt: new Date().toISOString(),
    };
    this.apply(
      expected,
      old ? clients.map(c => (c === old ? client : c)) : [...clients, client],
      old ? "update" : "create",
      client
    );
    return client.id;
  }

  private config(client: Client) {
    const channel = this.store.state.channel;
    const token = ["d4v1", channel, client.id, client.key].join(".");
    const command = process.execPath;
    const args = [fileURLToPath(new URL("../../../dist/desktop/mcp/bridge.js", import.meta.url))];
    const name = "d4t4gent_" + client.id.slice(0, 8);
    const entry = { command, args, env: { D4T4GENT_MCP_TOKEN: token } };
    return {
      json: JSON.stringify({ mcpServers: { [name]: entry } }, null, 2),
      vscode: JSON.stringify({ servers: { [name]: { type: "stdio", ...entry } } }, null, 2),
      codex: [
        "[mcp_servers." + name + "]",
        "command = " + JSON.stringify(command),
        "args = " + JSON.stringify(args),
        "tool_timeout_sec = 120",
        "[mcp_servers." + name + ".env]",
        "D4T4GENT_MCP_TOKEN = " + JSON.stringify(token),
      ].join("\n"),
    };
  }

  install(app: Express, ownerOf: (req: Request) => string) {
    app.use(APP, (req, res, next) => {
      if (ownerOf(req) !== DESKTOP_OWNER) throw new AppError("FORBIDDEN", "仅限当前桌面工作台。");
      res.set("Cache-Control", "private, no-store");
      next();
    });
    app.get(APP, (_req, res) => res.json(this.view()));
    app.get(APP + "/events", (_req, res) => {
      if (this.watchers.size >= 16) throw new AppError("SESSION_BUSY", "连接的窗口过多。");
      res.set({ "Content-Type": "text/event-stream", "X-Accel-Buffering": "no" });
      res.flushHeaders();
      this.watchers.add(res);
      res.on("close", () => this.watchers.delete(res));
      this.notify();
    });
    app.get(APP + "/activity", (_req, res) =>
      res.json({
        pending: this.tools.pending(),
        running: this.tools.running(),
        recent: this.store.recent,
        auditFailed: this.store.auditFailed,
      })
    );
    app.put(APP + "/service", async (req, res) => {
      const input = revision.extend({ enabled: z.boolean() }).parse(req.body);
      await this.toggle(input.revision, input.enabled);
      res.json(this.view());
    });
    app.post(APP + "/assets/:id/scopes", async (req, res) => {
      const { fingerprint } = profile.parse(req.body);
      res.json({ scopes: await this.assets.scopes(profileId.parse(req.params.id), fingerprint) });
    });
    app.post(APP + "/assets/:id/preview", (req, res) => {
      const q = profile.extend({ id: z.string().regex(/^ctx_[a-f0-9]{20}$/), revision: z.uuid() }).parse(req.body);
      const doc = this.assets.document(
        {
          profileId: profileId.parse(req.params.id),
          fingerprint: q.fingerprint,
          mode: "documents",
          scopes: [],
          documents: [{ id: q.id, revision: q.revision }],
        },
        q.id
      );
      res.json({ content: doc.content });
    });
    app.post(APP + "/assets/:id/tables", async (req, res) => {
      const q = profile
        .extend({
          scopes: dbScopes,
          search: z.string().max(120).default(""),
          offset: z.int().min(0).max(1_000_000).default(0),
        })
        .parse(req.body);
      res.json(await this.assets.browse(profileId.parse(req.params.id), q.fingerprint, q.scopes, q.search, q.offset));
    });
    app.post(APP + "/clients", async (req, res) => {
      const data = update.parse(req.body);
      const id = await this.save(data.revision, data.client);
      res.status(201).json({ ...this.view(), id });
    });
    app.put(APP + "/clients/:id", async (req, res) => {
      const data = update.parse(req.body);
      await this.save(data.revision, data.client, z.uuid().parse(req.params.id));
      res.json(this.view());
    });
    app.post(APP + "/clients/:id/config", (req, res) => {
      if (revision.parse(req.body).revision !== this.store.state.revision) changed();
      const client = this.client(z.uuid().parse(req.params.id));
      this.store.log({ client: client.name, clientId: client.id, action: "config", status: "OK" });
      res.json(this.config(client));
    });
    app.post(APP + "/clients/:id/:action", async (req, res) => {
      const expected = revision.parse(req.body).revision;
      if (this.store.state.revision !== expected) changed();
      const old = this.client(z.uuid().parse(req.params.id));
      const action = z.enum(["rotate", "disable", "enable"]).parse(req.params.action);
      const client = {
        ...old,
        key: action === "rotate" ? newKey() : old.key,
        enabled: action === "rotate" ? old.enabled : action === "enable",
        updatedAt: new Date().toISOString(),
      };
      if (action === "enable" && (!active(client) || !client.grants.length))
        throw new AppError("INVALID_INPUT", "请先核对资产和有效期。");
      if (action === "enable") await this.assets.verify(client.grants, []);
      this.apply(
        expected,
        this.store.state.clients.map(c => (c === old ? client : c)),
        action,
        old
      );
      res.json(this.view());
    });
    app.delete(APP + "/clients/:id", (req, res) => {
      const old = this.client(z.uuid().parse(req.params.id));
      this.apply(
        revision.parse(req.body).revision,
        this.store.state.clients.filter(c => c !== old),
        "delete",
        old
      );
      res.json(this.view());
    });
    app.post(APP + "/requests/:id", (req, res) => {
      const { decision } = z.strictObject({ decision: z.enum(["approve", "deny", "cancel"]) }).parse(req.body);
      if (decision === "cancel") this.tools.cancel(z.uuid().parse(req.params.id));
      else this.tools.decide(z.uuid().parse(req.params.id), decision === "approve");
      res.status(204).end();
    });
  }
}
