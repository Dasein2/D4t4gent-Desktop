import { cpSync, copyFileSync, lstatSync, mkdirSync, readdirSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { writeNotices } from "./notices.mjs";

// The same allowlist applies to both packages. Native Pi modules must match
// the destination platform even when the build runs on another OS.
export function stageRuntime(root, runtime, deps, platform) {
  if (!["win32", "darwin"].includes(platform)) throw Error("Unsupported desktop platform");
  mkdirSync(runtime, { recursive: true });
  for (const name of ["package.json", "LICENSE", "THIRD_PARTY_NOTICES.md"])
    copyFileSync(join(root, name), join(runtime, name));
  writeNotices(root, runtime, platform === "darwin" ? "aarch64-apple-darwin" : undefined);
  for (const folder of ["web", "dist", "skills", "vendor", "node_modules"]) {
    const src = folder === "node_modules" ? deps : join(root, folder);
    cpSync(src, join(runtime, folder), {
      recursive: true,
      filter(file) {
        const name = relative(src, file).replaceAll("\\", "/");
        if (/(^|\/)(\.env(?:\..*)?|\.git|\.bin|\.secrets|\.cache|\.npmrc|\.DS_Store|.*\.log)$/.test(name) ||
            /\.(?:map|[cm]?ts|tsx)$/.test(name)) return false;
        if (folder === "node_modules") {
          if (/\/(?:tests?|__tests__|fixtures|examples|benchmarks|coverage|docs)(\/|$)/.test(name)) return false;
          // ssh2 also ships a Windows-only Pageant helper in its cross-platform npm tarball.
          if (platform === "darwin" && /\.(?:exe|dll)$/i.test(name)) return false;
          const native = name.match(/\/native\/(linux|darwin|win32)(?:\/|$)/);
          if (native && native[1] !== platform) return false;
          if (platform === "win32" && /\/native\/win32\/prebuilds\/win32-arm64(?:\/|$)/.test(name)) return false;
        }
        if (folder === "web" && /^(?:accounts\.html|admin-console\.|presentation\/(?!dist($|\/)))/.test(name)) return false;
        if (folder === "web" && name.startsWith("presentation/dist/") &&
            !/^presentation\/dist\/(?:index|desktop-editor|desktop-format|interactive-worker|web-worker|iui|iui-icons|bound-charts)\.js$/.test(name)) return false;
        if (folder === "dist" && /^(account-cli|server)\.js$/.test(name)) return false;
        if (lstatSync(file).isSymbolicLink()) throw Error("Unexpected symlink in " + folder + "/" + name);
        return true;
      },
    });
  }
}

export function verifyStage(dest) {
  let bytes = 0, count = 0;
  for (const file of readdirSync(dest, { recursive: true })) {
    const st = lstatSync(join(dest, file));
    if (st.isSymbolicLink()) throw Error("Unexpected symlink: " + file);
    if (!st.isFile()) continue;
    if (/^(\.env\b|auth\.json$|accounts\.db$|connections\.json$|models\.json$|.*\.dpapi$|model-(key|provider-secrets)\.json$|locations\.json$|access\.v1$|activity\.v1$)/i.test(basename(file)))
      throw Error("Private data in staging: " + file);
    count++;
    bytes += st.size;
  }
  console.log("Staged " + count + " files, " + Math.ceil(bytes / 1048576) + " MiB");
  return bytes;
}
