import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { AnalysisService } from "../src/agent/service.js";
import { createHttpApp } from "../src/api/http.js";
import { businessContextScope } from "../src/business-context/store.js";
import { ConnectionConfig } from "../src/db/types.js";
import { DesktopMcp } from "../src/desktop/mcp/host.js";
import { McpListener } from "../src/desktop/mcp/listener.js";
import { McpStore, DESKTOP_OWNER, newKey, type Grant } from "../src/desktop/mcp/store.js";
import { McpAssets, validateQuery } from "../src/desktop/mcp/assets.js";
import { McpTools } from "../src/desktop/mcp/tools.js";
import { cleanup, testConfig } from "./support.js";

const baseGrant: Grant = {
  profileId: randomUUID(),
  fingerprint: "0".repeat(64),
  mode: "query",
  scopes: ["sales"],
  tables: [{ schema: "sales", name: "orders" }],
  documents: [],
};
test("MCP SQL allowlist applies to physical sources in joins, CTEs, unions and nested queries", () => {
  for (const engine of ["postgres", "mysql", "doris", "starrocks"] as const) {
    const config = { engine } as ConnectionConfig;
    const quote = engine === "postgres" ? '"' : "`";
    for (const text of [
      "SELECT count(*) FROM sales.orders",
      "SELECT id FROM sales.orders WHERE id > 2 LIMIT 10;",
      "WITH t AS (SELECT id FROM sales.orders) SELECT * FROM t",
      "SELECT * FROM " + quote + "sales" + quote + "." + quote + "orders" + quote,
      "SELECT o.id, sum(o.total) FROM sales.orders AS o GROUP BY o.id",
      "SELECT sum(total) AS total FROM sales.orders WHERE id IN (1, 2, 3)",
      "SELECT id FROM sales.orders UNION ALL SELECT id FROM sales.orders",
      "SELECT * FROM (SELECT id FROM sales.orders) AS t",
    ])
      assert.doesNotThrow(() => validateQuery(baseGrant, config, text), engine + " " + text);
    for (const text of [
      "UPDATE sales.orders SET id=1",
      "DELETE FROM sales.orders",
      "SELECT * FROM orders",
      "SELECT * FROM private.orders",
      "SELECT * FROM sales.orders; SELECT * FROM sales.secret",
      "SELECT * FROM sales.orders JOIN sales.secret s ON 1=1",
      "SELECT * FROM sales.secret",
      "SELECT * FROM sales.orders WHERE id IN (SELECT id FROM sales.secret)",
      "WITH x AS (SELECT * FROM sales.secret) SELECT * FROM x",
      "SELECT * FROM sales.orders UNION ALL SELECT * FROM sales.secret",
      "SELECT * FROM sales.orders FOR UPDATE",
      "SELECT custom_func(id) FROM sales.orders",
      "SELECT sales.fn(id) FROM sales.orders",
      "SELECT * FROM sales.orders /* note */",
      "SHOW DATABASES",
      "SELECT 1",
      "EXPLAIN SELECT * FROM sales.orders",
      "SELECT " + "(".repeat(65) + "id" + ")".repeat(65) + " FROM sales.orders",
      "WITH MixedName AS (SELECT id FROM sales.orders) SELECT * FROM MixedName",
      "SELECT id FROM sales.orders WHERE id = (SELECT max(id) FROM private.people)",
    ])
      assert.throws(() => validateQuery(baseGrant, config, text), engine + " " + text);
    assert.throws(() => validateQuery({ ...baseGrant, mode: "structure" }, config, "SELECT * FROM sales.orders"));
  }
});

test("MCP shutdown cancels a pending endpoint lookup before a listener can bind", async t => {
  const config = await testConfig();
  config.profileSecretKey = newKey();
  const service = await AnalysisService.create(config);
  const store = new McpStore(config.dataDir, config.profileSecretKey);
  const tools = new McpTools(store, new McpAssets(service), () => {});
  const listener = new McpListener(store, tools, () => {});
  t.after(async () => {
    listener.stop();
    await service.shutdown();
    await cleanup(config);
  });
  const starting = listener.start();
  listener.shutdown();
  await assert.rejects(starting, /startup cancelled/);
  assert.equal(listener.listening, false);
});

test("an unanswered request and a client expiring mid-approval both fail closed before any database access", async t => {
  const config = await testConfig();
  config.profileSecretKey = newKey();
  const service = await AnalysisService.create(config);
  t.after(async () => {
    t.mock.timers.reset();
    await service.shutdown();
    await cleanup(config);
  });
  const assets = new McpAssets(service);
  const profile = service.profiles.save(
    DESKTOP_OWNER,
    "确认测试",
    ConnectionConfig.parse({
      engine: "postgres",
      host: "127.0.0.1",
      port: 1,
      database: "qa",
      user: "reader",
      password: "unused",
      analysisScopes: ["sales"],
    }),
    true
  );
  const store = new McpStore(config.dataDir, config.profileSecretKey);
  const tools = new McpTools(store, assets, () => {});
  const grant = {
    ...baseGrant,
    profileId: profile.id,
    fingerprint: assets.resolve(profile.id).fingerprint,
    mode: "confirm" as const,
  };
  const client = {
    id: randomUUID(),
    name: "测试",
    key: newKey(),
    enabled: true,
    updatedAt: new Date().toISOString(),
    grants: [grant],
    callsPerMinute: 60,
    maxRows: 10,
    timeoutSeconds: 3,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };
  store.save(store.state.revision, { enabled: true, clients: [client] });
  const attempt = () =>
    tools.call(
      client,
      {
        tool: "execute_query",
        input: {
          asset_id: profile.id,
          sql: "SELECT id FROM sales.orders",
        },
      },
      new AbortController().signal
    );
  const db = t.mock.method(assets, "database");
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const first = attempt();
  const id = tools.pending()[0]!.id;
  t.mock.timers.tick(45_001);
  assert.match(JSON.stringify((await first).content), /EXPIRED/);
  assert.throws(() => tools.decide(id, true), { code: "NOT_FOUND" });
  const later = attempt();
  assert.equal(tools.pending().length, 1);
  t.mock.timers.tick(15_000);
  tools.recheck();
  assert.equal(tools.pending().length, 0);
  assert.match(JSON.stringify((await later).content), /DENIED/);
  assert.match(JSON.stringify((await attempt()).content), /DENIED/);
  assert.equal(db.mock.callCount(), 0);
  tools.shutdown();
});

type Entry = { command: string; args: string[]; env: { D4T4GENT_MCP_TOKEN: string } };
async function connect(entry: Entry) {
  const client = new Client({ name: "local-workbench-test", version: "1.0.0" });
  const transport = new StdioClientTransport({
    ...entry,
    stderr: "pipe",
    args: ["--import", "tsx", "src/desktop/mcp/bridge.ts"],
  });
  let diagnostic = "";
  transport.stderr?.on("data", d => (diagnostic += String(d)));
  try {
    await client.connect(transport);
    return client;
  } catch (e) {
    await client.close().catch(() => {});
    assert.ok(!diagnostic.includes(entry.env.D4T4GENT_MCP_TOKEN));
    throw e;
  }
}

test(
  "desktop MCP uses independent authorizations, real stdio, a read-only account and pinned business documents",
  { timeout: 90_000 },
  async t => {
    const config = await testConfig();
    config.apiToken = "a".repeat(64);
    config.profileSecretKey = "b".repeat(64);
    config.budgets.queryTimeoutMs = 8000;
    config.budgets.taskTimeoutMs = 20000;
    const pg = new PGlite();
    const socket = new PGLiteSocketServer({ db: pg, host: "127.0.0.1", port: 0, maxConnections: 10 });
    const service = await AnalysisService.create(config);
    const mcp = new DesktopMcp(service);
    const server = createServer(await createHttpApp(service, { desktop: true, mcp }));
    const web = createServer(await createHttpApp(service));
    const clients: Client[] = [];
    t.after(async () => {
      mcp.shutdown();
      await Promise.all(clients.map(c => c.close().catch(() => {})));
      for (const s of [server, web]) {
        s.close();
        s.closeAllConnections();
      }
      await service.shutdown();
      await socket.stop();
      await pg.close();
      await cleanup(config);
    });
    await socket.start();
    await pg.exec(
      "CREATE SCHEMA sales; CREATE SCHEMA private; CREATE TABLE private.people(id int primary key); " +
        "CREATE TABLE sales.secret(id int PRIMARY KEY); CREATE TABLE sales.orders(id bigint primary key, total numeric(20,4), sid int references sales.secret(id)); " +
        "INSERT INTO sales.orders SELECT 9007199254740992+i, 12.3400, null FROM generate_series(1,10) i; " +
        "CREATE ROLE mcp_reader LOGIN; GRANT USAGE ON SCHEMA sales,private TO mcp_reader; " +
        "GRANT SELECT ON sales.orders,sales.secret,private.people TO mcp_reader;"
    );
    const original = ConnectionConfig.parse({
      engine: "postgres",
      host: "127.0.0.1",
      port: Number(socket.getServerConn().split(":").at(-1)),
      user: "mcp_reader",
      database: "postgres",
      analysisScopes: ["sales"],
      password: "sensitive-source-password",
    });
    const stored = service.profiles.save(DESKTOP_OWNER, "订单分析", original, true);
    const other = service.profiles.save(DESKTOP_OWNER, "未授权连接", { ...original, database: "not_exposed" }, true);
    const scope = businessContextScope(DESKTOP_OWNER, original);
    const doc = service.businessContext.create(scope, { name: "订单口径", content: "财务📌口径 1.0 仅限测试" });
    const secret = service.businessContext.create(scope, { name: "内部报告", content: "sensitive-document" });
    service.businessContext.setDefaults(scope, [secret.id]);
    for (const s of [server, web]) {
      s.listen(0, "127.0.0.1");
      await once(s, "listening");
    }
    const base = (s: typeof server) =>
      "http://127.0.0.1:" + (s.address() as { port: number }).port + "/v1/desktop/mcp";
    const headers = { authorization: "Bearer " + config.apiToken, "content-type": "application/json" };
    const http = async (path = "", method = "GET", data?: unknown, status = 200) => {
      const res = await fetch(base(server) + path, { method, headers, body: JSON.stringify(data) });
      const text = await res.text();
      assert.equal(res.status, status, path + " " + (res.status === status ? "" : text.slice(0, 240)));
      return text ? JSON.parse(text) : {};
    };
    assert.equal((await fetch(base(server))).status, 401);
    assert.equal((await fetch(base(web), { headers })).status, 404);
    let state = await http();
    assert.equal(state.enabled, false);
    assert.equal(state.listening, false);
    assert.doesNotMatch(JSON.stringify(state), /sensitive-|财务口径|mcp_reader|127\.0\.0\.1/);
    const asset = state.assets.find((a: any) => a.id === stored.id);
    const askScopes = "/assets/" + asset.id + "/scopes";
    await http(askScopes, "POST", { fingerprint: asset.fingerprint }, 403);
    // PGlite runs a single backend. Change its effective role for the read-only wire tests.
    await pg.exec("SET ROLE mcp_reader");
    assert.deepEqual((await http(askScopes, "POST", { fingerprint: asset.fingerprint })).scopes, ["sales"]);
    const tables = await http("/assets/" + asset.id + "/tables", "POST", {
      fingerprint: asset.fingerprint,
      scopes: ["sales"],
    });
    assert.ok(tables.tables.some((v: any) => v.name === "orders"));
    const grant = {
      ...baseGrant,
      profileId: stored.id,
      fingerprint: asset.fingerprint,
      documents: [{ id: doc.id, revision: doc.revision }],
    };
    const draft = {
      name: "编程助手",
      enabled: true,
      maxRows: 3,
      timeoutSeconds: 15,
      callsPerMinute: 60,
      expiresAt: null,
      grants: [grant],
    };
    const create = (client: unknown, status = 201) =>
      http("/clients", "POST", { revision: state.revision, client }, status);
    for (const invalid of [
      { maxRows: 0 },
      { timeoutSeconds: 61 },
      { callsPerMinute: 0 },
      { grants: [] },
      { grants: [{ ...grant, tables: [] }] },
      { grants: [{ ...grant, documents: [...grant.documents, ...grant.documents] }] },
      { grants: [{ ...grant, tables: undefined }] },
      { grants: [{ ...grant, allTables: true }] },
      { grants: [{ ...grant, tables: [{ schema: "private", name: "people" }] }] },
      { expiresAt: new Date(0).toISOString() },
      { key: "unknown" },
      { grants: [grant, grant] },
    ])
      await create({ ...draft, ...invalid }, 400);
    await create({ ...draft, grants: [{ ...grant, documents: [{ id: secret.id, revision: doc.revision }] }] }, 403);
    await create({ ...draft, grants: [{ ...grant, scopes: ["private"], tables: undefined, allTables: true }] }, 409);
    await create({ ...draft, grants: [{ ...grant, tables: [{ schema: "sales", name: "not_present" }] }] }, 409);
    state = await create(draft);
    const url = "/clients/" + state.id;
    const getConfig = async (path: string): Promise<Entry> => {
      const wire = await http(path + "/config", "POST", { revision: state.revision });
      for (const text of Object.values(wire))
        assert.doesNotMatch(String(text), /sensitive-source-password|mcp_reader|127\.0\.0\.1/);
      const entry = Object.values(JSON.parse(wire.json).mcpServers)[0] as Entry;
      assert.ok(wire.codex.includes(entry.env.D4T4GENT_MCP_TOKEN));
      assert.deepEqual(Object.values(JSON.parse(wire.vscode).servers)[0], { ...entry, type: "stdio" });
      assert.ok(entry.args[0]?.endsWith("bridge.js"));
      assert.ok(!JSON.stringify(entry.args).includes(entry.env.D4T4GENT_MCP_TOKEN));
      return entry;
    };
    const entry = await getConfig(url);
    const toggle = (enabled: boolean) => http("/service", "PUT", { revision: state.revision, enabled });
    await assert.rejects(connect(entry));
    state = await toggle(true);
    assert.equal(state.listening, true);
    await http("/service", "PUT", { revision: randomUUID(), enabled: false }, 409);
    const open = async (v: Entry) => {
      const c = await connect(v);
      clients.push(c);
      return c;
    };
    const c = await open(entry);
    assert.equal((await http()).clients[0].connected, 1);
    assert.equal((await c.listTools()).tools.length, 7);
    const call = async (client: Client, name: string, args: any, failure = false) => {
      const result = await client.callTool({ name, arguments: args });
      assert.equal(!!result.isError, failure, name + " " + (result.isError ? JSON.stringify(result.content) : ""));
      assert.doesNotMatch(JSON.stringify(result), /sensitive-|内部报告|未授权连接|127\.0\.0\.1|mcp_reader/);
      return result.structuredContent as any;
    };
    const a = { asset_id: stored.id };
    assert.equal((await call(c, "list_assets", {})).assets.length, 1);
    const list = await call(c, "search_tables", a);
    assert.deepEqual(list.tables, [{ schema: "sales", name: "orders", kind: "table" }]);
    assert.equal(list.next_offset, null);
    await pg.exec("RESET ROLE; REVOKE SELECT ON sales.orders FROM mcp_reader; SET ROLE mcp_reader");
    assert.deepEqual((await call(c, "search_tables", a)).tables, []);
    await call(c, "execute_query", { ...a, sql: "SELECT id FROM sales.orders" }, true);
    await pg.exec("RESET ROLE; GRANT SELECT ON sales.orders TO mcp_reader; SET ROLE mcp_reader");
    const info = await call(c, "describe_table", { ...a, schema: "sales", name: "orders" });
    assert.deepEqual(info.primary_key, ["id"]);
    assert.equal(info.foreign_keys.length, 0);
    await call(c, "describe_table", { ...a, schema: "sales", name: "secret" }, true);
    await call(c, "search_tables", { asset_id: other.id }, true);
    const query = { ...a, sql: "SELECT id, total FROM sales.orders ORDER BY id" };
    const result = await call(c, "execute_query", query);
    assert.equal(result.row_count, 3);
    assert.deepEqual(result.rows[0], ["9007199254740993", "12.3400"]);
    assert.equal(result.truncated, "rows");
    assert.equal((await call(c, "explain_query", query)).estimated, true);
    for (const sql of ["DELETE FROM sales.orders", "SELECT * FROM sales.secret", "SELECT * FROM private.people"])
      await call(c, "execute_query", { ...a, sql }, true);
    assert.equal((await call(c, "list_documents", a)).documents.length, 1);
    assert.equal((await call(c, "read_document", { ...a, document_id: doc.id, limit: 2 })).markdown, "财务");
    const nextPart = await call(c, "read_document", {
      ...a,
      document_id: doc.id,
      revision: doc.revision,
      offset: 2,
      limit: 1,
    });
    assert.equal(nextPart.markdown, "📌");
    assert.equal(nextPart.next_offset, 4);
    await call(c, "read_document", { ...a, document_id: doc.id, revision: randomUUID() }, true);
    await call(c, "read_document", { ...a, document_id: secret.id }, true);
    const readonly = {
      ...draft,
      name: "文档助手",
      grants: [{ ...grant, mode: "documents", scopes: [], tables: undefined }],
    };
    state = await create(readonly);
    const docsUrl = "/clients/" + state.id;
    const docEntry = await getConfig(docsUrl);
    const docClient = await open(docEntry);
    // A valid key for the documents client cannot authenticate as the query client.
    const swapped = docEntry.env.D4T4GENT_MCP_TOKEN.replace(state.id, url.split("/").at(-1)!);
    await assert.rejects(connect({ ...entry, env: { D4T4GENT_MCP_TOKEN: swapped } }));
    assert.deepEqual((await docClient.listTools()).tools.map(t => t.name).sort(), [
      "list_assets",
      "list_documents",
      "read_document",
    ]);
    const denied = await docClient.callTool({ name: "execute_query", arguments: query }).then(
      r => !!r.isError,
      () => true
    );
    assert.equal(denied, true);
    const structure = {
      ...draft,
      name: "仅目录",
      callsPerMinute: 2,
      grants: [{ ...grant, mode: "structure", tables: undefined, allTables: true, documents: [] }],
    };
    state = await create(structure);
    const structuresUrl = "/clients/" + state.id;
    const structureEntry = await getConfig(structuresUrl);
    const catalog = await open(structureEntry);
    assert.deepEqual((await catalog.listTools()).tools.map(t => t.name).sort(), [
      "describe_table",
      "list_assets",
      "search_tables",
    ]);
    const page = await call(catalog, "search_tables", { ...a, limit: 1 });
    assert.equal(page.next_offset, 1);
    assert.equal(page.tables[0].schema, "sales");
    const next = await call(catalog, "search_tables", { ...a, offset: page.next_offset, limit: 1 });
    assert.equal(next.next_offset, null);
    // Opening a second stdio process does not reset the quota.
    const twin = await open(structureEntry);
    const limited = await twin.callTool({ name: "list_assets", arguments: {} });
    assert.ok(limited.isError);
    assert.match(JSON.stringify(limited.content), /RATE_LIMIT/);
    state = await http(structuresUrl, "DELETE", { revision: state.revision });
    await assert.rejects(connect(structureEntry));
    service.businessContext.update(scope, doc.id, { name: doc.name, content: "revised-sensitive-content" });
    assert.equal((await call(c, "list_documents", a)).documents.length, 0);
    assert.equal((await call(docClient, "list_assets", {})).assets.length, 0);
    await call(docClient, "read_document", { ...a, document_id: doc.id }, true);
    const guarded = { ...draft, grants: [{ ...grant, mode: "confirm", documents: [] }] };
    state = await http(url, "PUT", { revision: state.revision, client: guarded });
    const reviewed = await open(entry);
    const waiting = async (count = 1) => {
      let active;
      for (let i = 0; i < 120; i++) {
        active = (await http("/activity")).pending;
        if (active.length === count) break;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      assert.equal(active.length, count);
      return active;
    };
    const review = async (decision: string) => {
      const pending = reviewed.callTool({ name: "execute_query", arguments: query });
      const [active] = await waiting();
      assert.equal(active.sql, query.sql);
      await http("/requests/" + active.id, "POST", { decision }, 204);
      await http("/requests/" + active.id, "POST", { decision }, 404);
      return pending;
    };
    assert.equal((await review("deny")).isError, true);
    assert.equal((await review("approve")).structuredContent?.row_count, 3);
    const abort = new AbortController();
    const cancelled = reviewed.callTool({ name: "explain_query", arguments: query }, { signal: abort.signal }).then(
      r => !!r.isError,
      () => true
    );
    const [request] = await waiting();
    assert.equal(request.limit, 0);
    abort.abort();
    assert.ok(await cancelled);
    await waiting(0);
    await http("/requests/" + request.id, "POST", { decision: "approve" }, 404);
    const queued = ["execute_query", "explain_query"].map(name =>
      reviewed.callTool({ name, arguments: query }).then(
        r => !!r.isError,
        () => true
      )
    );
    const held = await waiting(2);
    const busy = await reviewed.callTool({ name: "list_assets", arguments: {} });
    assert.ok(busy.isError);
    assert.match(JSON.stringify(busy.content), /BUSY/);
    const rotate = async (op: string) => http(url + "/" + op, "POST", { revision: state.revision });
    state = await rotate("rotate");
    assert.deepEqual(await Promise.all(queued), [true, true]);
    await waiting(0);
    for (const p of held) await http("/requests/" + p.id, "POST", { decision: "approve" }, 404);
    await assert.rejects(connect(entry));
    const rotated = await getConfig(url);
    const replacement = await open(rotated);
    assert.notEqual(rotated.env.D4T4GENT_MCP_TOKEN, entry.env.D4T4GENT_MCP_TOKEN);
    service.profiles.setGroup(DESKTOP_OWNER, stored.name, "已分组");
    assert.equal((await call(replacement, "list_assets", {})).assets.length, 1);
    const renamed = service.profiles.updateMetadata(DESKTOP_OWNER, stored.name, { edit: { id: stored.id, name: "新名称" } });
    const reused = service.profiles.save(DESKTOP_OWNER, stored.name, original, true);
    assert.notEqual(reused.id, stored.id);
    const afterRename = (await call(replacement, "list_assets", {})).assets;
    assert.equal(afterRename.length, 1);
    assert.equal(afterRename[0].name, renamed.name);
    assert.equal(afterRename[0].asset_id, stored.id);
    service.profiles.save(DESKTOP_OWNER, renamed.name, { ...original, password: "new-password" }, true);
    assert.equal((await call(replacement, "list_assets", {})).assets.length, 0);
    service.profiles.save(DESKTOP_OWNER, renamed.name, original, true);
    assert.equal((await call(replacement, "list_assets", {})).assets.length, 0);
    await call(replacement, "execute_query", query, true);
    state = await rotate("disable");
    await http(url + "/enable", "POST", { revision: state.revision }, 409);
    service.profiles.remove(DESKTOP_OWNER, renamed.name);
    const recreated = service.profiles.save(DESKTOP_OWNER, renamed.name, original, true);
    assert.notEqual(recreated.id, stored.id);
    await http(url + "/enable", "POST", { revision: state.revision }, 403);
    await assert.rejects(connect(rotated));
    assert.ok(state.recent.some((e: any) => e.action === "execute_query" && e.status === "OK"));
    assert.doesNotMatch(JSON.stringify(state.recent), /SELECT|sensitive|财务|D4T4GENT_MCP_TOKEN/);
    assert.doesNotMatch(JSON.stringify(state), /d4v1\.|"key":/);
    for (const name of ["access.v1", "activity.v1"]) {
      const bytes = await readFile(join(config.dataDir, "mcp", name));
      assert.ok(!bytes.includes("编程助手") && !bytes.includes(rotated.env.D4T4GENT_MCP_TOKEN.split(".").at(-1)!));
    }
    assert.throws(() => new McpStore(config.dataDir, "wrong-key"));
    state = await http(url, "DELETE", { revision: state.revision });
    assert.equal(state.clients.length, 1);
    state = await toggle(false);
    assert.equal(state.listening, false);
    assert.equal(state.enabled, false);
    await assert.rejects(connect(docEntry));
  }
);
