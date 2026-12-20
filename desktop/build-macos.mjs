import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { appIcon, infoPlist, nodeVersion, slices, verifyUniversal } from "./macos-bundle.mjs";
import { stageRuntime, verifyStage } from "./stage-runtime.mjs";

const desktop = import.meta.dirname;
const root = dirname(desktop);
const stage = join(desktop, ".stage", "macos");
const bundle = join(stage, "D4t4gent.app");
const contents = join(bundle, "Contents");
const bin = join(contents, "MacOS");
const resources = join(contents, "Resources");
const runtime = join(resources, "runtime");
const deps = join(stage, "deps");
const release = join(desktop, "release");
const config = JSON.parse(readFileSync(join(desktop, "src-tauri/tauri.conf.json"), "utf8"));
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const plist = infoPlist(config, version);
const native = process.platform === "darwin";
const stageOnly = process.argv.includes("--stage-only");
if (!native && !stageOnly) throw Error("Building and verifying the signed package requires macOS");
if (!process.version.startsWith("v24.") || !process.env.npm_execpath) throw Error("Use Node 24 and npm run desktop:build:mac");
const run = (file, ...args) => execFileSync(file, args, { cwd: root, stdio: "inherit" });
const npm = (...args) => run(process.execPath, process.env.npm_execpath, ...args);
const sha = file => createHash("sha256").update(readFileSync(file)).digest("hex");

function directory(path) {
  mkdirSync(path, { recursive: true });
  if (!lstatSync(path).isDirectory()) throw Error("Expected a real build directory: " + path);
}
for (const dir of [join(desktop, ".stage"), stage, deps, join(stage, "downloads")]) directory(dir);
if (existsSync(bundle)) {
  if (!lstatSync(bundle).isDirectory() || !existsSync(join(contents, "Info.plist")) ||
      !readFileSync(join(contents, "Info.plist"), "utf8").includes("<string>" + config.identifier + "</string>"))
    throw Error("Refusing to replace an unrecognized staged application");
  rmSync(bundle, { recursive: true });
}

// The binaries and license are extracted from the same pinned, verified release.
// No Homebrew path, system Node or user npm installation is needed by the app.
function nodeDistribution({ arch, digest }) {
  const name = "node-" + nodeVersion + "-darwin-" + arch;
  const tar = name + ".tar.gz";
  const cache = join(stage, "downloads");
  const archive = join(cache, tar);
  if (!existsSync(archive))
    run("curl", "--fail", "--location", "--proto", "=https", "--retry", "2", "--output", archive,
      "https://nodejs.org/dist/" + nodeVersion + "/" + tar);
  if (!lstatSync(archive).isFile() || sha(archive) !== digest) throw Error("Invalid Node archive: " + tar);
  run("tar", "-xzf", archive, "-C", cache, name + "/bin/node", name + "/LICENSE");
  return join(cache, name);
}

function universal(name, files) {
  const output = join(bin, name);
  if (native) run("lipo", "-create", ...files, "-output", output);
  else run("rcodesign", "macho-universal-create", "--output", output, ...files);
  chmodSync(output, 0o755);
  verifyUniversal(readFileSync(output), false);
}

process.env.MACOSX_DEPLOYMENT_TARGET = config.bundle.macOS.minimumSystemVersion;
if (native && !process.env.CARGO_ENCODED_RUSTFLAGS && !process.env.RUSTFLAGS) {
  const home = homedir();
  process.env.CARGO_ENCODED_RUSTFLAGS = [
    "--remap-path-prefix=" + home + "=/build/user",
    "--remap-path-prefix=" + (process.env.CARGO_HOME || join(home, ".cargo")) + "=/build/cargo",
    "--remap-path-prefix=" + root + "=/build/src",
  ].join("\x1f");
}
npm("run", "build");
const targetDir = resolve(process.env.CARGO_TARGET_DIR || join(desktop, "src-tauri/target"));
for (const { target } of slices)
  run("cargo", "build", "--locked", "--release", "--manifest-path", "desktop/src-tauri/Cargo.toml", "--target", target);
for (const file of ["package.json", "package-lock.json"]) copyFileSync(join(root, file), join(deps, file));
npm("ci", "--prefix", deps, "--omit=dev", "--os=darwin", "--ignore-scripts", "--no-audit", "--no-fund", "--prefer-offline");
const distributions = slices.map(nodeDistribution);
directory(bin);
directory(resources);
writeFileSync(join(contents, "Info.plist"), plist);
writeFileSync(join(resources, "D4t4gent.icns"), appIcon(join(root, "web/brand")));
universal("D4t4gent", slices.map(s => join(targetDir, s.target, "release/D4t4gent")));
universal("node", distributions.map(dir => join(dir, "bin/node")));
stageRuntime(root, runtime, join(deps, "node_modules"), "darwin");
copyFileSync(join(distributions[0], "LICENSE"), join(runtime, "NODE-LICENSE.txt"));
verifyStage(bundle);
if (stageOnly) {
  console.log("Unsigned staging bundle only:", bundle);
  process.exit(0);
}

// Never upload a build or use a developer identity implicitly.
run("plutil", "-lint", join(contents, "Info.plist"));
run("codesign", "--verify", "--strict", "--all-architectures", join(bin, "node"));
for (const { arch } of slices) {
  const addon = join(runtime, "node_modules/@earendil-works/pi-tui/native/darwin/prebuilds", "darwin-" + arch, "darwin-platform.node");
  run("codesign", "--force", "--sign", "-", "--timestamp=none", addon);
}
run("codesign", "--force", "--sign", "-", "--timestamp=none", bundle);
run(process.execPath, "desktop/macos-smoke.mjs", bundle);
directory(release);
const artifact = join(release, "D4t4gent-" + version + "-macos-universal");
const zip = artifact + ".zip", dmg = artifact + ".dmg";
run("ditto", "-c", "-k", "--keepParent", "--sequesterRsrc", bundle, zip);
const imageRoot = mkdtempSync(join(stage, "image-"));
try {
  run("ditto", bundle, join(imageRoot, basename(bundle)));
  symlinkSync("/Applications", join(imageRoot, "Applications"));
  run("hdiutil", "create", "-ov", "-format", "UDZO", "-volname", "D4t4gent " + version, "-srcfolder", imageRoot, dmg);
} finally {
  rmSync(imageRoot, { recursive: true });
}
run("hdiutil", "verify", dmg);
for (const file of [zip, dmg]) {
  const line = sha(file) + "  " + basename(file);
  writeFileSync(file + ".sha256", line + "\n");
  console.log(line);
}
