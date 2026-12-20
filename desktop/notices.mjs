import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

// Include notices for bundled frontend modules as well as the native shell.
// Never ship Cargo metadata directly: it includes the builder's local paths.
export function writeNotices(root, runtime, rustTarget) {
  const sources = [];
  const texts = new Map();
  function collect(dir, label, license, url, author) {
    const refs = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !/^(licen[cs]e|copying|notice|copyright)([._-]|$)/i.test(entry.name)) continue;
      const content = readFileSync(join(dir, entry.name), "utf8").trim();
      if (!content) continue;
      if (!texts.has(content)) texts.set(content, texts.size + 1);
      refs.push("#" + texts.get(content));
    }
    sources.push([label, license || "See upstream distribution", url, author, ...refs].filter(Boolean).join("  "));
  }

  const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"));
  for (const [path, dep] of Object.entries(lock.packages)) {
    if (!path) continue;
    const dir = join(root, path);
    if (!existsSync(join(dir, "package.json"))) continue; // optional dependencies for other platforms
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const author = typeof pkg.author === "string" ? pkg.author.split("<")[0].trim() : pkg.author?.name;
    collect(dir, pkg.name + " " + dep.version, dep.license,
      "https://www.npmjs.com/package/" + pkg.name + "/v/" + dep.version, author);
  }

  const host = rustTarget || execFileSync("rustc", ["-vV"], { encoding: "utf8" }).match(/^host: (\S+)/m)?.[1];
  if (!host) throw Error("Rust target missing");
  const metadata = JSON.parse(execFileSync("cargo", [
    "metadata", "--locked", "--format-version", "1", "--filter-platform", host,
    "--manifest-path", join(root, "desktop/src-tauri/Cargo.toml"),
  ], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }));
  for (const pkg of metadata.packages) {
    if (!pkg.source) continue;
    collect(dirname(pkg.manifest_path), pkg.name + " " + pkg.version, pkg.license,
      "https://crates.io/api/v1/crates/" + pkg.name + "/" + pkg.version + "/download",
      pkg.authors.map(author => author.split("<")[0].trim()).filter(Boolean).join(", "));
  }

  const entries = [...texts].map(([text, id]) => "--- #" + id + " ---\n" + text);
  const header = "D4t4gent Desktop dependencies and build tools\nIncludes build-time and optional components. Source links are version specific.";
  writeFileSync(join(runtime, "DEPENDENCIES.txt"), [header, sources.join("\n"), ...entries].join("\n\n") + "\n");
}
