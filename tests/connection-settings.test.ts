import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ConnectionConfig, sameConnectionTarget } from "../src/db/types.js";
import { ProfileStore } from "../src/db/profiles-store.js";
import { validateScopeSelection } from "../src/db/scopes.js";
import { createEngine } from "../src/db/engines/index.js";
import { guardSql } from "../src/db/guard.js";
import { parseDatabaseUrl, publicDatabaseUrl } from "../web/connection-ui.js";
import { cleanup, testConfig } from "./support.js";

const base = ConnectionConfig.parse({
  host: "db.test", port: 5432, engine: "postgres", user: "reader", password: "hidden-password", database: "app",
});

test("URL import handles encoded credentials, IPv6, JDBC and MySQL-compatible engines", () => {
  const config = parseDatabaseUrl("jdbc:postgresql://a%40b:p%3A%2B%2F@[::1]/%E6%8A%A5%E8%A1%A8?sslmode=verify-full");
  assert.deepEqual(config, { engine: "postgres", user: "a@b", password: "p:+/", database: "报表",
    host: "::1", port: 5432, sslMode: "verify-full" });
  const address = publicDatabaseUrl(config);
  assert.equal(address, "postgresql://a%40b@[::1]:5432/%E6%8A%A5%E8%A1%A8?sslmode=verify-full");
  assert.equal(parseDatabaseUrl(address).password, "");
  for (const engine of ["doris", "starrocks"]) {
    const choice = parseDatabaseUrl("mysql://example.test/app?user=analyst&password=secret", engine);
    assert.equal(choice.engine, engine);
    assert.equal(choice.port, 9030);
    assert.doesNotMatch(publicDatabaseUrl(choice), /secret|password/);
  }
});

test("URL errors and generated previews do not echo passwords or silently ignore settings", () => {
  for (const url of ["secret", "mysql://a:secret@h:0", "mysql://a:secret@h/%zz", "mysql://a:secret@h/#x",
    "http://a:secret@h", "mysql://h?password=secret&sslmode=bad", "postgres://h?password=secret&options=unsafe",
    "mysql://h?ssl=true&ssl=false&password=secret"])
    assert.throws(() => parseDatabaseUrl(url), (e: Error) => !e.message.includes("secret"));
  for (const host of ["a:secret@host", "host/path", "host:1234"])
    assert.equal(publicDatabaseUrl({ ...base, host, sslMode: "" }), "");
});

test("saved credentials are bound to the engine, endpoint, TLS and tunnel, not to a display color", () => {
  const saved = { ...base, ssl: { mode: "verify-full" as const, cert: "abc", key: "key" } };
  const recolored: ConnectionConfig = { ...saved, color: "green" };
  assert.ok(sameConnectionTarget(saved, recolored));
  for (const patch of [{ host: "elsewhere" }, { engine: "mysql" }, { user: "other" }, { port: 5000 },
    { ssl: null }, { ssl: { ...saved.ssl, cert: "other" } }, { proxy: { host: "other", port: 80 } },
    { ssh: { hops: [{ host: "jump", port: 22, username: "user", auth: { method: "password" } }] } }])
    assert.equal(sameConnectionTarget(saved, { ...saved, ...patch } as typeof saved), false);
});

test("legacy and account profiles encrypt mTLS keys and never return them in edit or duplicate data", async () => {
  const app = await testConfig();
  try {
    const file = join(app.dataDir, "profiles.json");
    const profiles = new ProfileStore(file, "test-key");
    const connection = ConnectionConfig.parse({ ...base, ssl: { mode: "verify-full", cert: "public", key: "hidden-key" },
      color: "blue", analysisScopes: ["z", "a", "a"], connectTimeoutMs: 9000, tcpKeepAlive: false });
    for (const owner of ["alice", "account/example"]) {
      const saved = profiles.save(owner, "报表 只读", connection, true);
      assert.doesNotMatch(JSON.stringify(saved), /hidden-/);
      assert.deepEqual(saved.config.analysisScopes, ["a", "z"]);
      assert.equal(ConnectionConfig.parse(profiles.reveal(owner, saved.name)).ssl?.key, "hidden-key");
      assert.doesNotMatch(JSON.stringify(profiles.list(owner)), /hidden-/);
    }
    assert.doesNotMatch(await readFile(file, "utf8"), /hidden-/);
    const noSecret = profiles.save("alice", "无密码", connection, false);
    assert.doesNotMatch(JSON.stringify(profiles.reveal("alice", noSecret.name)), /hidden-/);
    assert.throws(() => profiles.save("alice", "../报表", connection, true));
  } finally { await cleanup(app); }
});

test("renaming profiles preserves credentials through restarts, pin updates and name reuse", async () => {
  const app = await testConfig();
  try {
    const file = join(app.dataDir, "profiles.json");
    const profiles = new ProfileStore(file, "test-key");
    const connection = ConnectionConfig.parse({ ...base, ssh: { hops: [{
      host: "jump", username: "reader", auth: { method: "password", password: "hidden-ssh" },
    }] } });
    for (const owner of ["legacy", "account/example"]) {
      const { id } = profiles.save(owner, "旧名称", connection, true, "原分组");
      const ciphertext = async () => JSON.parse(await readFile(file, "utf8")).profiles.find((p: { id: string }) => p.id === id).secret;
      const original = await ciphertext();
      profiles.updateMetadata(owner, "旧名称", { edit: { id, name: "新名称" } });
      profiles.updateMetadata(owner, "新名称", { edit: { id, name: "中文名称" }, group: "归档" });
      if (owner === "legacy") assert.equal(await ciphertext(), original);
      else assert.notEqual(await ciphertext(), original);
      assert.equal(profiles.get(owner, "旧名称"), undefined);
      const reopened = new ProfileStore(file, "test-key");
      assert.equal(reopened.getById(owner, id)?.name, "中文名称");
      assert.equal(reopened.getById(owner, id)?.group, "归档");
      assert.deepEqual(reopened.reveal(owner, "中文名称"), connection);
      profiles.updateMetadata(owner, "中文名称", { edit: { id, name: "旧名称" } });
      assert.deepEqual(new ProfileStore(file, "test-key").reveal(owner, "旧名称"), connection);
      profiles.updateMetadata(owner, "旧名称", { edit: { id, name: "中文名称" } });
      const replacement = profiles.save(owner, "旧名称", base, true);
      assert.notEqual(replacement.id, id);
      assert.throws(() => profiles.save(owner, "旧名称", base, true, undefined, { id, name: "重用" }), { code: "ASSET_CHANGED" });
      profiles.pinHostKey(owner, "中文名称", 0, "pin");
      assert.equal(new ProfileStore(file, "test-key").connectionById(owner, id)?.ssh?.hops[0]?.hostFingerprint, "pin");
    }
    assert.doesNotMatch(await readFile(file, "utf8"), /hidden-/);
  } finally { await cleanup(app); }
});

test("only an authenticated rename preserves a desktop grant across restarts", async () => {
  const app = await testConfig();
  try {
    const file = join(app.dataDir, "profiles.json"), owner = "account/desktop";
    const profiles = new ProfileStore(file, "test-key");
    const { id } = profiles.save(owner, "原名", base, true);
    const revision = profiles.connectionRevision(owner, id);
    assert.ok(revision);
    profiles.updateMetadata(owner, "原名", { edit: { id, name: "改名" } });
    profiles.updateMetadata(owner, "改名", { edit: { id, name: "再改名" } });
    const reopened = new ProfileStore(file, "test-key");
    assert.equal(reopened.connectionRevision(owner, id), revision);
    const renamed = JSON.parse(await readFile(file, "utf8")).profiles[0];
    const receipt = renamed.sealedRevision;
    assert.ok(receipt);
    // Previous releases can read the name-bound secret and may overwrite it on save.
    delete renamed.sealedRevision;
    await writeFile(file, JSON.stringify({ version: 1, profiles: [renamed] }));
    assert.deepEqual(new ProfileStore(file, "test-key").reveal(owner, "再改名"), base);
    reopened.save(owner, "再改名", { ...base, password: "changed" }, true);
    const updated = JSON.parse(await readFile(file, "utf8"));
    assert.equal(updated.profiles[0].sealedRevision, undefined);
    // Simulate an old writer retaining the metadata when updating the pinned SSH key.
    updated.profiles[0].sealedRevision = receipt;
    await writeFile(file, JSON.stringify(updated));
    assert.notEqual(new ProfileStore(file, "test-key").connectionRevision(owner, id), revision);
  } finally { await cleanup(app); }
});

test("scope selection refuses missing names and independent workspace writes, and keeps old profiles compatible", () => {
  assert.equal(base.environment, "production");
  assert.throws(() => ConnectionConfig.parse({ ...base, ssl: { mode: "require", cert: "-----BEGIN RSA PRIVATE KEY-----" } }));
  validateScopeSelection(base, []);
  assert.throws(() => ConnectionConfig.parse({ ...base, analysisScopes: [] }));
  assert.throws(() => validateScopeSelection({ ...base, analysisScopes: ["private"] }, ["public"]));
  assert.throws(() => validateScopeSelection({ ...base, analysisScopes: ["a"], productionScopes: ["b"] }, ["a", "b"]));
  assert.throws(() => validateScopeSelection({ ...base, workspace: { name: "ws" }, productionScopes: ["a"] }, ["a"]));
  validateScopeSelection({ ...base, analysisScopes: ["a", "b"], productionScopes: ["b"] }, ["a", "b"]);
  assert.ok(guardSql("SELECT * FROM extra.orders", { engine: "postgres", allowedScopes: ["sales"] }).ok);
});

for (const engine of ["postgres", "mysql", "doris", "starrocks"] as const) {
  test(engine + " limits physical relations, nested SELECTs and saved SQL to the explicitly selected scopes", () => {
    const options = { engine, allowedScopes: ["sales"], restricted: true };
    for (const sql of ["select 1", "select * from sales.orders", "with a as (select * from sales.orders) select * from a",
      "select count(*) from (select * from sales.orders) as a"])
      assert.ok(guardSql(sql, options).ok, sql);
    for (const sql of ["SELECT * FROM orders", "select * from other.users",
      "select * from sales.orders join other.users on 1=1", "select * from sales.orders union all select * from other.users",
      "with a as (select * from other.users) select * from a", "select * from sales.orders where exists (select * from other.users)",
      "select other.test(1) from sales.orders", "show tables", "select * from sales.orders /*! UNION SELECT * FROM other.users */",
      "select * from (", "select * from SALES.orders"]) {
      assert.equal(guardSql(sql, options).ok, false, sql);
      assert.equal(guardSql(sql, { ...options, savedQuery: true }).ok, false, sql);
    }
  });
}

test("TLS and proxy configuration cannot skip the transport policy", async () => {
  const connect = (patch: Partial<ConnectionConfig>) => createEngine({ ...base, host: "192.0.2.1", ...patch },
    { applicationName: "test", allowPrivateNetwork: false }).connect();
  await assert.rejects(() => connect({ engine: "mysql", ssl: { mode: "verify-full" } }), /DNS/);
  await assert.rejects(() => connect({ ssl: { mode: "require", cert: "missing-key" } }), /私钥/);
  await assert.rejects(() => connect({ proxy: { host: "127.0.0.1", port: 80 } }), { code: "CONNECTION_TARGET_BLOCKED" });
  await assert.rejects(() => connect({ host: "127.0.0.1", proxy: { host: "192.0.2.1", port: 3128 } }), { code: "CONNECTION_TARGET_BLOCKED" });
});
