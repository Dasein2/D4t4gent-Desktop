import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { nodeVersion, slices, verifyUniversal } from "./macos-bundle.mjs";
import { verifyStage } from "./stage-runtime.mjs";

const app = resolve(process.argv[2] ?? join(import.meta.dirname, ".stage/macos/D4t4gent.app"));
const contents = join(app, "Contents"), bin = join(contents, "MacOS");
const runtime = join(contents, "Resources/runtime");
const pkg = JSON.parse(readFileSync(join(runtime, "package.json"), "utf8"));
const plist = readFileSync(join(contents, "Info.plist"), "utf8");
assert.ok(plist.includes("<string>app.d4t4gent.desktop</string>"));
assert.ok(plist.includes("<key>CFBundleShortVersionString</key><string>" + pkg.version + "</string>"));
assert.ok(!plist.includes("NSAllowsArbitraryLoads") && plist.includes("127.0.0.1"));
assert.ok(existsSync(join(contents, "_CodeSignature/CodeResources")));
assert.ok(readFileSync(join(contents, "Resources/D4t4gent.icns")).subarray(0, 4).equals(Buffer.from("icns")));
verifyStage(app);
for (const name of ["node", "D4t4gent"]) verifyUniversal(readFileSync(join(bin, name)));
for (const name of ["dist/desktop/server.js", "dist/desktop/mcp/bridge.js", "web/desktop.js",
  "web/answer-evidence.js", "web/presentation/dist/desktop-editor.js", "web/presentation/dist/desktop-format.js",
  "dist/artifacts/report-format.cjs", "skills/manifest.json", "NODE-LICENSE.txt", "LICENSE", "DEPENDENCIES.txt"])
  assert.ok(existsSync(join(runtime, name)), name);
for (const { arch, cpu } of slices) {
  const path = join(runtime, "node_modules/@earendil-works/pi-tui/native/darwin/prebuilds", "darwin-" + arch, "darwin-platform.node");
  assert.equal(readFileSync(path).readUInt32LE(4), cpu, path);
}
for (const file of readdirSync(runtime, { recursive: true })) {
  assert.doesNotMatch(file.replaceAll("\\", "/"),
    /(?:^web\/(?:accounts\.html|admin-console\.)|^dist\/(?:server|account-cli)\.js|\/native\/(?:win32|linux)\/|\.(?:exe|dll|dpapi|p12|pfx)$)/i);
}
console.log("PASS macOS universal shell, engine, platform modules, resources and private-file exclusions");
const run = (file, ...args) => execFileSync(file, args, { stdio: "inherit" });
if (process.platform === "darwin") {
  if (process.env.D4_SMOKE_HOST_NODE) throw Error("Native checks must use the packaged Node binary");
  run("plutil", "-lint", join(contents, "Info.plist"));
  run("codesign", "--verify", "--deep", "--strict", "--all-architectures", "--verbose=2", app);
  assert.equal(execFileSync(join(bin, "node"), ["--version"], { encoding: "utf8" }).trim(), nodeVersion);
} else {
  if (process.env.D4_SMOKE_HOST_NODE !== "1") throw Error("Use macOS to validate the native bundle");
  console.log("Non-Mac verification: using host Node for the packaged JavaScript only. Native execution and codesign checks skipped.");
}
run(process.execPath, join(import.meta.dirname, "smoke.mjs"), runtime);
