import { cpSync,copyFileSync,existsSync,mkdirSync,readFileSync,rmSync,writeFileSync,lstatSync,readdirSync } from "node:fs";
import { join, relative,resolve,dirname,basename } from "node:path";
import { fileURLToPath } from "node:url";
import { writeNotices } from "./notices.mjs";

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
mkdirSync(runtime,{recursive:true});
copyFileSync(join(root,"package.json"),join(runtime,"package.json"));
for (const name of ["LICENSE", "THIRD_PARTY_NOTICES.md"]) copyFileSync(join(root,name),join(runtime,name));
writeNotices(root, runtime);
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
for (const folder of ["web","dist","skills","vendor","node_modules"]) {
  const src = folder==="node_modules" ? deps : join(root,folder);
  cpSync(src,join(runtime,folder),{ recursive:true, filter(file) {
    const name=relative(src,file).replaceAll("\\","/");
    if (/(^|\/)(\.env(?:\..*)?|\.git|\.bin|\.secrets|\.cache|\.npmrc|.*\.log)$/.test(name) || /\.(?:map|[cm]?ts|tsx)$/.test(name)) return false;
    if (folder==="node_modules" && (/\/(?:tests?|__tests__|fixtures|examples|benchmarks|coverage|docs)(\/|$)/.test(name) ||
        /\/native\/(?:linux|darwin|win32\/prebuilds\/win32-arm64)(?:\/|$)/.test(name))) return false;
    if(folder==="web" && (/^(?:accounts\.html|admin-console\.|presentation\/(?!dist($|\/)))/.test(name))) return false;
    if(folder==="dist" && /^(account-cli|server)\.js$/.test(name)) return false;
    if (lstatSync(file).isSymbolicLink()) throw Error("Unexpected symlink in "+folder+"/"+name);
    return true;
  }});
}
let bytes=0,count=0;
for(const file of readdirSync(dest,{recursive:true})){
  const st=lstatSync(join(dest,file));
  if (!st.isFile()) continue;
  if (/^(\.env\b|auth\.json$|accounts\.db$|connections\.json$|models\.json$|.*\.dpapi$|model-(key|provider-secrets)\.json$)/i.test(basename(file))) throw Error("Private data in staging: "+file);
  count++;bytes+=st.size;
}
writeFileSync(join(build,"size.nsh"),"!define APPKB "+ Math.ceil(bytes/1024)+"\n");
console.log("Staged "+count+" files, "+Math.ceil(bytes/1048576)+" MiB");
