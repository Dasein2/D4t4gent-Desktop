import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { lstat, readFile, symlink, unlink, writeFile } from "node:fs/promises";
import { endpoint, listenEndpoint, socketPath } from "../src/desktop/mcp/ipc.js";
import { appIcon, infoPlist, verifyUniversal } from "../desktop/macos-bundle.mjs";

test("macOS uses a short per-user Unix address independent of TMPDIR", () => {
  const channel = randomUUID();
  const result = socketPath(channel, 501, true);
  assert.equal(result, "/private/tmp/d4t4gent-501/" + channel + ".sock");
  assert.notEqual(result, socketPath(channel, 502, true));
  assert.ok(Buffer.byteLength(socketPath(channel, 4294967295, true)) < 104);
  assert.throws(() => socketPath("../" + channel, 501, true));
  assert.throws(() => socketPath(channel, -1, true));
  assert.throws(() => endpoint("/".repeat(36)));
  if (process.platform === "win32") assert.equal(endpoint(channel), "\\\\.\\pipe\\D4t4gent-mcp-" + channel);
});

test("Unix MCP refuses links, existing files and a live listener", { skip: process.platform === "win32" }, async () => {
  const channel = randomUUID();
  const path = await listenEndpoint(channel);
  const dir = await lstat(dirname(path));
  assert.equal(dir.uid, process.getuid!());
  assert.equal(dir.mode & 0o077, 0);
  await writeFile(path, "preserve", { flag: "wx" });
  try {
    await assert.rejects(listenEndpoint(channel), /Unsafe IPC entry/);
    assert.equal(await readFile(path, "utf8"), "preserve");
  } finally {
    await unlink(path);
  }
  await symlink("unavailable", path);
  try {
    await assert.rejects(listenEndpoint(channel), /Unsafe IPC entry/);
    assert.equal((await lstat(path)).isSymbolicLink(), true);
  } finally {
    await unlink(path);
  }
  const server = createServer(sock => sock.destroy());
  server.listen(path);
  await once(server, "listening");
  try {
    await assert.rejects(listenEndpoint(channel), /IPC in use/);
    assert.equal((await lstat(path)).isSocket(), true);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
  // A process that exits without closing its server leaves a socket behind.
  execFileSync(process.execPath, ["-e", "require('node:net').createServer().listen(process.argv[1], () => process.exit(0))", path]);
  assert.equal((await lstat(path)).isSocket(), true);
  assert.equal(await listenEndpoint(channel), path);
  await assert.rejects(lstat(path), { code: "ENOENT" });
});

test("macOS bundle keeps the version, loopback-only exception and original icon", async () => {
  const pkg = JSON.parse(await readFile("package.json", "utf8"));
  const config = JSON.parse(await readFile("desktop/src-tauri/tauri.conf.json", "utf8"));
  const plist = infoPlist(config, pkg.version);
  assert.throws(() => infoPlist(config, "0.0.0"));
  assert.match(plist, /<key>127\.0\.0\.1<\/key>/);
  assert.doesNotMatch(plist, /NSAllowsArbitraryLoads|NSAllowsLocalNetworking|NSIncludesSubdomains/);
  assert.match(plist, /<key>LSMinimumSystemVersion<\/key><string>14\.0<\/string>/);
  assert.match(plist, /<key>NSLocalNetworkUsageDescription<\/key>/);
  const icon = appIcon(join("web", "brand"));
  assert.equal(icon.toString("ascii", 0, 4), "icns");
  assert.equal(icon.readUInt32BE(4), icon.length);
  assert.ok(icon.includes(await readFile("web/brand/icon-512.png")));
  assert.throws(() => verifyUniversal(Buffer.alloc(32)), /universal/);
  const invalid = Buffer.alloc(48);
  invalid.writeUInt32BE(0xcafebabe, 0);
  invalid.writeUInt32BE(2, 4);
  assert.throws(() => verifyUniversal(invalid), /Invalid/);
});
