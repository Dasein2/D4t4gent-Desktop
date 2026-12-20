import { copyFileSync,existsSync,readFileSync,rmSync,writeFileSync,lstatSync,readdirSync } from "node:fs";
import { join,resolve,dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { stageRuntime, verifyStage } from "./stage-runtime.mjs";

const desktop = dirname(fileURLToPath(import.meta.url));
const root = dirname(desktop);
const build = join(desktop,".stage");
const dest = join(build,"app");
const runtime = join(dest,"runtime");
const deps = join(build,"deps","node_modules");
const target = resolve(process.env.CARGO_TARGET_DIR || join(desktop,"src-tauri","target"),"release");
const tools = process.env.D4_BUILD_TOOLS || join(build,"tools");
if (process.platform !== "win32" || process.arch !== "x64" || !process.version.startsWith("v24.")) throw Error("Windows x64 and Node 24 required");
if (!existsSync(join(deps,"@earendil-works/pi-coding-agent/package.json"))) throw Error("Install locked production dependencies first");
if (existsSync(dest)) {
  if (lstatSync(dest).isSymbolicLink() || !existsSync(join(dest,"runtime","package.json"))) throw Error("Unexpected staging folder");
  rmSync(dest,{recursive:true,force:true});
}
stageRuntime(root, runtime, deps, "win32");
copyFileSync(process.execPath,join(runtime,"node.exe"));
copyFileSync(join(tools,"NODE-LICENSE.txt"),join(runtime,"NODE-LICENSE.txt"));
copyFileSync(join(target,"D4t4gent.exe"),join(dest,"D4t4gent.exe"));
// GNU WebView2 builds load Microsoft's redistributable loader dynamically.
const cargo = process.env.CARGO_HOME || join(process.env.USERPROFILE,".cargo");
const registry = join(cargo,"registry","src");
const version=readFileSync(join(desktop,"src-tauri/Cargo.lock"),"utf8").match(/name = "webview2-com-sys"\r?\nversion = "([^"]+)"/)[1];
const loader=readdirSync(registry).map(dir=>join(registry,dir,"webview2-com-sys-"+version,"x64","WebView2Loader.dll")).find(p=>existsSync(p));
if (!loader) throw Error("Missing WebView2 loader for locked runtime");
copyFileSync(loader,join(dest,"WebView2Loader.dll"));
const bytes = verifyStage(dest);
writeFileSync(join(build,"size.nsh"),"!define APPKB "+ Math.ceil(bytes/1024)+"\n");
