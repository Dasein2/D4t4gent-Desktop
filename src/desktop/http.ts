import { timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import express from "express";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import { SELECTABLE_MODEL_APIS } from "../agent/model-apis.js";
import { tableFilter } from "./workbench.js";

const actions = ["hide", "minimize", "maximize", "drag", "quit", "restore", "locations", "open-exports"];
const windowSpec = z.object({
  kind: z.enum(["analysis", "table", "query"]),
  sessionId: z.string().min(1).max(160).optional(),
  name: z.string().max(512).optional(), schema: z.string().max(512).optional(),
  sql: z.string().max(100_000).optional(),
  offset: z.number().int().min(0).max(100_000_000).optional(),
  previousOffsets: z.array(z.number().int().min(0).max(100_000_000)).max(256).optional(),
  limit: z.number().int().min(1).max(2000).optional(),
  filters: z.array(tableFilter).max(12).optional(),
  sort: z.array(z.object({ column: z.string(), direction: z.enum(["asc", "desc"]) }).strict()).max(6).optional(),
}).strict();
const assets = ["desktop.js", "desktop.css"] as const;
const preference = /^data-agent-(?:desktop-intro-v1|theme|context-collapsed|assets-collapsed|asset-groups-v1|rail-widths|model-prefs|pinned-(?:session-ids|group-keys|groups))$/;

// The WebView origin changes with each port. Only keep presentation preferences here.
// Tokens, session storage, connection data and form contents never enter this file.
function validPreference(name: string, value: unknown): value is string {
  return preference.test(name) && !/profiles|secret|token|password|auth|credential/i.test(name)
    && name.length < 160 && typeof value === "string" && value.length < 16_384;
}

export async function createDesktopApp(config: AppConfig, windowAction: (name: string) => void, getApi: () => Promise<express.Express>) {
  if (!/^[0-9a-f]{64}$/.test(config.apiToken)) throw new Error("Missing desktop session");
  const expected = Buffer.from("Bearer " + config.apiToken);
  const settings = join(config.dataDir, "desktop.json");
  const webRoot = new URL("../../web/", import.meta.url);
  const shell = express();
  shell.disable("x-powered-by");
  shell.use((req, res, next) => {
    const host = "127.0.0.1:" + req.socket.localPort;
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Cache-Control", "no-store");
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== "http://" + host)
        || (req.headers["sec-fetch-site"] && !["none", "same-origin"].includes(String(req.headers["sec-fetch-site"])))) {
      return void res.status(403).end();
    }
    if (/^\/(?:admin|accounts|admin-console|api\/(?:admin|account|assets)|v1\/(?:assets|auth|model\/import-pi))/i.test(req.path)) {
      return void res.status(404).end();
    }
    if (!["GET", "HEAD"].includes(req.method) || /^\/(?:api|v1|desktop\/|healthz|readyz)/i.test(req.path)) {
      const token = Buffer.from(req.headers.authorization ?? "");
      if (token.length !== expected.length || !timingSafeEqual(token, expected)) return void res.status(401).end();
    }
    next();
  });
  let prefs: Record<string, string> = {};
  try {
    const saved = JSON.parse(readFileSync(settings, "utf8"));
    prefs = Object.fromEntries(Object.entries(saved).filter(([k,v]) => validPreference(k,v))) as Record<string,string>;
  } catch { /* new profile or unreadable display preferences */ }
  shell.get("/desktop/preferences", (_req, res) => res.json(prefs));
  shell.get("/desktop/intro", (_req, res) => res.json({
    empty: !["connections.json", "model-providers.json", "model-settings.json"].some(file => existsSync(join(config.dataDir,file))),
    api_options: SELECTABLE_MODEL_APIS,
  }));
  shell.put("/desktop/preferences", express.json({ limit: "64kb" }), (req, res) => {
    const body = req.body;
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length > 128 ||
      !Object.entries(body).every(([k,v]) => validPreference(k,v))) return void res.status(400).end();
    try {
      writeFileSync(settings + ".tmp", JSON.stringify(body), { mode: 0o600 });
      renameSync(settings + ".tmp", settings);
      prefs = body;
      res.status(204).end();
    } catch { res.status(500).end(); }
  });
  shell.post("/desktop/window/:action", (req, res) => {
    const action = req.params.action;
    if (!actions.includes(action)) return void res.status(404).end();
    res.status(204).end();
    windowAction(action);
  });
  // One-time in-memory handoff. Only an opaque, host-generated ID goes over the native pipe.
  const pending = new Map<string, { spec: z.infer<typeof windowSpec>; opened: () => void }>();
  shell.post("/desktop/windows", express.json({ limit: "512kb", inflate: false }), (req, res) => {
    const spec = windowSpec.safeParse(req.body);
    if (!spec.success) return void res.status(400).end();
    if (pending.size >= 8) return void res.status(429).end();
    const id = crypto.randomUUID().replaceAll("-", "");
    const timer = setTimeout(() => { pending.delete(id); res.status(503).end(); }, 12_000);
    timer.unref();
    pending.set(id, { spec: spec.data, opened: () => { clearTimeout(timer); res.status(204).end(); } });
    res.once("close", () => { clearTimeout(timer); pending.delete(id); });
    windowAction("open:" + id);
  });
  shell.get("/desktop/windows/:id", (req, res) => {
    const entry = pending.get(req.params.id);
    if (!entry) return void res.status(404).end();
    pending.delete(req.params.id);
    res.json(entry.spec);
    entry.opened();
  });
  shell.post("/desktop/windows/:id/:action", (req, res) => {
    const { id, action } = req.params;
    if ((id === "main" || /^[0-9a-f]{32}$/.test(id)) && ["dirty", "clean"].includes(action)) {
      windowAction(action + ":" + id);
      return void res.status(204).end();
    }
    if (!/^[0-9a-f]{32}$/.test(id) || !["drag", "maximize", "minimize", "close"].includes(action))
      return void res.status(404).end();
    res.status(204).end();
    windowAction(action + ":" + id);
  });
  const index = (await readFile(new URL("index.html", webRoot), "utf8"))
    .replace('<html lang="zh-CN">', '<html lang="zh-CN" data-desktop>')
    .replace("</head>", '<link rel="stylesheet" href="/desktop.css"><link rel="stylesheet" href="/desktop-workspace.css"><link rel="stylesheet" href="/desktop-mcp.css"><script src="/desktop.js"></script></head>')
    .replace("D4t4gent Console", "D4t4gent")
    .replace(/<script type="module">/g, '<script type="module" nonce="D4_NONCE">');
  shell.get("/", (_req, res) => {
    const nonce = crypto.randomUUID().replaceAll("-", "");
    res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self' 'nonce-" + nonce +
      "'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; " +
      "object-src 'none'; frame-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    res.type("html").send(index.replaceAll("D4_NONCE", nonce));
  });
  for (const asset of assets) {
    const content = await readFile(new URL(asset, webRoot));
    shell.get("/" + asset, (_req,res) => res.type(asset.endsWith(".css") ? "css" : "js").send(content));
  }
  // The first window can paint before loading Pi and the database drivers. These
  // assets are read from the packaged web tree only, never the writable profile.
  shell.get(/^\/(?:[\w-]+\.(?:js|css)|brand\/[\w-]+\.(?:svg|png|ico)|presentation\/(?:index|desktop-editor|desktop-format|interactive-worker|web-worker|iui|iui-icons|bound-charts)\.js)$/, async (req,res) => {
    try {
      const url = new URL(req.path.slice(1).replace(/^presentation\//,"presentation/dist/"), webRoot);
      if (/^\/presentation\/(?:interactive|web)-worker\.js$/.test(req.path)) {
        res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'wasm-unsafe-eval'; connect-src 'none'; worker-src 'none'");
      }
      const bytes = await readFile(url);
      res.type(req.path.slice(req.path.lastIndexOf(".")+1)).send(bytes);
    } catch { res.status(404).end(); }
  });
  shell.use(async (req,res,next) => {
    if (!/^\/(?:api\/|v1\/|healthz$|readyz$)/i.test(req.path)) return void res.status(404).end();
    const api = await getApi();
    api(req,res,next);
  });
  return shell;
}
