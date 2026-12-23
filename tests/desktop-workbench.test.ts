import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import express from "express";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { testConfig, cleanup } from "./support.js";
import { AnalysisService } from "../src/agent/service.js";
import { createHttpApp } from "../src/api/http.js";
import { createDesktopApp } from "../src/desktop/http.js";
import { installWorkbench, tableStatement } from "../src/desktop/workbench.js";
import type { ObjectDescription } from "../src/db/types.js";
import { guardSql } from "../src/db/guard.js";

const fixture: ObjectDescription = {
  object: { schema: "demo", name: "events", kind: "table" },
  columns: ["id", "region", "email"].map((name, i) => ({
    name,
    type: i ? "varchar" : "bigint",
    nullable: false,
    ordinal: i + 1,
  })),
  primaryKey: ["id"],
  indexes: [],
  foreignKeys: [],
};
const page = {
  kind: "table" as const,
  schema: "demo",
  name: "events",
  offset: 0,
  limit: 50,
  filters: [],
  sort: [],
  refresh: false,
};

test("desktop table paging uses dialect quoting, deterministic keys and literal-only filters", () => {
  for (const engine of ["postgres", "mysql", "doris", "starrocks"] as const) {
    const ansi = engine === "postgres";
    const query = tableStatement(
      { ...page, offset: 50, after: "9007199254740993", filters: [{ column: "region", op: "=", value: "O'Brien" }] },
      fixture,
      ansi,
      new Set(),
    );
    assert(query.sql.includes(ansi ? '"demo"."events"' : "\x60demo\x60.\x60events\x60"));
    assert(query.sql.includes(" > '9007199254740993'"));
    assert(query.sql.includes("O''Brien"));
    assert(!query.sql.includes("OFFSET"));
    assert.match(query.sql, /LIMIT 51$/);
    assert.match(query.editorSql, /LIMIT 50$/);
    const guard = guardSql(query.sql, { engine, allowedScopes: ["demo"], savedQuery: true });
    assert(guard.ok, engine + " " + guard.reason);
    const pattern = tableStatement(
      { ...page, filters: [{ column: "region", op: "contains", value: "50%_off!" }] },
      fixture,
      ansi,
      new Set(),
    );
    assert(pattern.sql.includes("50!%!_off!!"));
    assert(guardSql(pattern.sql, { engine, allowedScopes: ["demo"], savedQuery: true }).ok);
  }
  const sorted = tableStatement(
    { ...page, offset: 100, sort: [{ column: "region", direction: "desc" }] },
    fixture,
    true,
    new Set(),
  );
  assert.match(sorted.sql, /ORDER BY "region" DESC, "id" ASC\nLIMIT 51 OFFSET 100$/);
  const unstable = tableStatement(page, { ...fixture, primaryKey: [] }, true, new Set());
  assert.equal(unstable.stable, false);
  assert.doesNotMatch(unstable.sql, /ORDER BY/);
  assert.throws(() =>
    tableStatement({ ...page, filters: [{ column: "email", op: "=", value: "x" }] }, fixture, false, new Set(["email"])),
  );
  assert.throws(() =>
    tableStatement({ ...page, filters: [{ column: "region", op: "=", value: "a\\b" }] }, fixture, false, new Set()),
  );
  assert.throws(() =>
    tableStatement({ ...page, sort: [{ column: "missing", direction: "asc" }] }, fixture, true, new Set()),
  );
});

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Invalid server address");
  return "http://127.0.0.1:" + addr.port;
}
function stop(server?: Server) {
  server?.closeAllConnections();
  server?.close();
}

test("disconnecting one desktop read aborts that statement only", { timeout: 10000 }, async () => {
  const app = await testConfig();
  const ready = Promise.withResolvers<void>(),
    stopped = Promise.withResolvers<void>();
  const session = {
    db: {
      readPage: async (sql: string, _limit: number, signal: AbortSignal) => {
        if (sql === "SELECT 1") {
          ready.resolve();
          await new Promise<void>((resolve) =>
            signal.addEventListener(
              "abort",
              () => {
                stopped.resolve();
                resolve();
              },
              { once: true },
            ),
          );
        }
        return { rows: [[2]], columns: [{ name: "n", type: "int4" }], truncated: "none" };
      },
    },
  };
  const api = express();
  api.use(express.json());
  installWorkbench(api, { getSession: () => session } as unknown as AnalysisService, app, () => "account/desktop");
  const server = createServer(api);
  try {
    const base = await listen(server);
    const post = (sql: string, signal?: AbortSignal) =>
      fetch(base + "/v1/sessions/demo/desktop/read", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "query", sql }),
        signal,
      });
    const abort = new AbortController();
    const pending = post("SELECT 1", abort.signal);
    await ready.promise;
    const other = post("SELECT 2");
    abort.abort();
    await assert.rejects(pending, { name: "AbortError" });
    await stopped.promise;
    assert.deepEqual(((await (await other).json()) as { rows: number[][] }).rows, [[2]]);
  } finally {
    stop(server);
    await cleanup(app);
  }
});

test(
  "desktop window handoff is authenticated, origin bound, one-use and carries no data on stdout",
  { timeout: 10000 },
  async () => {
    const app = await testConfig();
    app.apiToken = "a".repeat(64);
    const headers = { authorization: "Bearer " + app.apiToken, "content-type": "application/json" };
    let resolveAction: (s: string) => void;
    const signal = new Promise<string>((resolve) => {
      resolveAction = resolve;
    });
    const server = createServer(
      await createDesktopApp(
        app,
        (action) => resolveAction(action),
        async () => {
          throw Error("Unexpected API startup");
        },
      ),
    );
    try {
      const base = await listen(server);
      const spec = { kind: "query", sessionId: "synthetic", sql: "SELECT 123" };
      const post = { method: "POST", headers, body: JSON.stringify(spec) };
      assert.equal((await fetch(base + "/desktop/windows", { method: "POST" })).status, 401);
      assert.equal(
        (await fetch(base + "/desktop/windows", { ...post, headers: { ...headers, origin: "https://other.invalid" } }))
          .status,
        403,
      );
      assert.equal(
        (
          await fetch(base + "/desktop/windows", {
            ...post,
            body: JSON.stringify({ ...spec, url: "https://other.invalid" }),
          })
        ).status,
        400,
      );
      const opened = fetch(base + "/desktop/windows", post);
      const action = await signal;
      assert.match(action, /^open:[0-9a-f]{32}$/);
      const path = base + "/desktop/windows/" + action.slice(5);
      assert.equal((await fetch(path)).status, 401);
      assert.deepEqual(await (await fetch(path, { headers })).json(), spec);
      assert.equal((await opened).status, 204);
      assert.equal((await fetch(path, { headers })).status, 404);
      assert.equal((await fetch(path + "/quit", post)).status, 404);
      assert.equal((await fetch(base + "/desktop/windows/main/close", post)).status, 404);
      assert.equal((await fetch(base + "/desktop/windows/main/dirty", post)).status, 204);
      assert.equal((await fetch(base + "/desktop/windows/main/clean", post)).status, 204);
      assert.equal((await fetch(base + "/desktop/windows/main/retry", post)).status, 404);
      const tableSpec = {
        kind: "table", name: "events", schema: "demo",
        filters: [
          { column: "id", op: "=", value: "1" },
          { column: "id", op: "=", value: "2", join: "OR" },
        ],
      };
      const opening = new Promise<string>((resolve) => { resolveAction = resolve; });
      const handoff = fetch(base + "/desktop/windows", { ...post, body: JSON.stringify(tableSpec) });
      const url = base + "/desktop/windows/" + (await opening).slice(5);
      assert.deepEqual(await (await fetch(url, { headers })).json(), tableSpec);
      assert.equal((await handoff).status, 204);
      tableSpec.filters[1]!.join = "XOR";
      assert.equal((await fetch(base + "/desktop/windows", { ...post, body: JSON.stringify(tableSpec) })).status, 400);
      for (const previousOffsets of [[-1], [1.5], Array(257).fill(1)]) {
        const body = JSON.stringify({ kind: "table", name: "events", schema: "demo", previousOffsets });
        assert.equal((await fetch(base + "/desktop/windows", { ...post, body })).status, 400);
      }
    } finally {
      stop(server);
      await cleanup(app);
    }
  },
);

test(
  "desktop reads stay scoped, transient, cancellable and separate from model results and Web routes",
  { timeout: 60000 },
  async () => {
    const app = await testConfig();
    app.profileSecretKey = "fixture-only-profile-key";
    app.apiToken = "b".repeat(64);
    app.analysis = { preflight: "warn", masking: [{ column: "email", mode: "deny" }] };
    app.budgets.queryTimeoutMs = 8000;
    const db = new PGlite();
    const socket = new PGLiteSocketServer({ db, host: "127.0.0.1", port: 0, maxConnections: 8 });
    let service: AnalysisService | undefined, server: Server | undefined, web: Server | undefined;
    try {
      await db.exec(
        "CREATE SCHEMA demo; CREATE SCHEMA private; CREATE TABLE private.denied(id int); " +
          "CREATE TABLE demo.events(id bigint primary key, region text, email text, total numeric(20,4)); " +
          "INSERT INTO demo.events SELECT i+9007199254740992,CASE WHEN i=1 THEN 'O''Brien' ELSE 'east' END,'private-local',12.3400 FROM generate_series(1,221) i;",
      );
      await socket.start();
      service = await AnalysisService.create(app);
      const base = await listen((server = createServer(await createHttpApp(service, { desktop: true }))));
      const webBase = await listen((web = createServer(await createHttpApp(service))));
      const headers = { authorization: "Bearer " + app.apiToken, "content-type": "application/json" };
      const post = (url: string, body: unknown) => fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
      const connection = {
        engine: "postgres",
        database: "postgres",
        host: "127.0.0.1",
        user: "postgres",
        password: "fixture",
        port: Number(socket.getServerConn().split(":").at(-1)),
        analysisScopes: ["demo"],
      };
      const created = await post(base + "/v1/sessions", { connection });
      assert.equal(created.status, 201);
      const { session } = (await created.json()) as any;
      const path = "/v1/sessions/" + session.session_id + "/desktop/read";
      assert.equal((await post(webBase + path, page)).status, 404);
      assert.equal((await fetch(base + path, { method: "POST" })).status, 401);
      const read = async (body: unknown, expected = 200) => {
        const response = await post(base + path, body);
        const value = (await response.json()) as any;
        assert.equal(response.status, expected, JSON.stringify(value.error));
        return value;
      };
      const first = await read(page);
      assert.equal(first.rows.length, 50);
      assert.equal(first.hasMore, true);
      assert.equal(first.stable, true);
      assert.deepEqual(first.rows[0], ["9007199254740993", "O'Brien", null, "12.3400"]);
      assert(!JSON.stringify(first).includes("private-local"));
      assert.equal(first.columns[2].masked, true);
      const next = await read({ ...page, offset: 50, after: first.cursor });
      assert.equal(next.rows[0][0], "9007199254741043");
      const last = await read({ ...page, offset: 200 });
      assert.equal(last.rows.length, 21);
      assert.equal(last.hasMore, false);
      const filtered = await read({ ...page, filters: [{ column: "region", op: "=", value: "O'Brien" }] });
      assert.equal(filtered.rows.length, 1);
      // SQL precedence includes O'Brien even though its id does not meet the last condition.
      const filters = [
        { column: "region", op: "=", value: "O'Brien" },
        { column: "region", op: "=", value: "east", join: "OR" },
        { column: "id", op: ">", value: "9007199254741211" },
      ];
      const mixed = await read({ ...page, limit: 2, filters });
      assert.deepEqual(mixed.rows.map((row: string[]) => row[0]), ["9007199254740993", "9007199254741212"]);
      assert.equal(mixed.hasMore, true);
      const tail = await read({ ...page, limit: 2, filters, offset: 2, after: mixed.cursor });
      assert.deepEqual(tail.rows.map((row: string[]) => row[0]), ["9007199254741213"]);
      assert.equal(tail.hasMore, false);
      assert.match(tail.editorSql, /WHERE \([\s\S]+ OR [\s\S]+ AND [\s\S]+\)\s+AND "id" > '9007199254741212'/);
      await read({ ...page, filters: [filters[0], { ...filters[1], join: "OR TRUE --" }] }, 400);
      await read({ ...page, filters: [filters[0], { ...filters[1], column: "email" }] }, 400);
      const untrusted = await read({ ...page, filters: [{ column: "region", op: "=", value: "x' OR 1=1 --" }] });
      assert.equal(untrusted.rows.length, 0);
      await read({ ...page, filters: [{ column: "email", op: "=", value: "private-local" }] }, 400);
      await read({ ...page, sort: [{ column: "id", direction: "desc; delete" }] }, 400);
      await read({ ...page, schema: "private", name: "denied" }, 403);
      for (const sql of [
        "UPDATE demo.events SET id=5",
        "SELECT * FROM private.denied",
        "SELECT * FROM demo.events;DELETE FROM demo.events",
      ])
        await read({ kind: "query", sql }, 400);
      const query = await read({ kind: "query", sql: "SELECT * FROM demo.events ORDER BY id", limit: 25 });
      assert(query.hasMore);
      assert.equal(query.rows.length, 25);
      const live = service.getSession(session.session_id, "account/desktop").db;
      const cancel = new AbortController();
      cancel.abort();
      await assert.rejects(live.readPage("SELECT * FROM demo.events", 10, cancel.signal), { code: "QUERY_CANCELLED" });
      assert.equal(live.snapshot().queries.used, 0);
      assert.deepEqual(await service.results.listBySession(session.session_id), []);
      const audit = await readFile(join(app.dataDir, "audit", session.session_id + "_desktop.ndjson"), "utf8");
      assert(!audit.includes("O'Brien") && !audit.includes("private-local") && !audit.includes("1=1"));
      assert(audit.includes("desktop_read"));
      await fetch(base + "/v1/sessions/" + session.session_id, { method: "DELETE", headers });
      await read(page, 404);
    } finally {
      stop(server);
      stop(web);
      await service?.shutdown();
      await socket.stop();
      await db.close();
      await cleanup(app);
    }
  },
);
