import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { build } from "esbuild";
import { guestPlugin } from "./html/guest-build.mjs";

// CodeMirror and the formatter load on demand. Keep both off the analysis startup path.
await build({
  entryPoints: ["desktop/desktop-editor.js", "desktop/desktop-format.js"],
  outdir: "web/presentation/dist",
  bundle: true, format: "esm", target: "es2022", minify: true, legalComments: "eof",
});

await build({
  entryPoints: ["web/presentation/html/worker.js"], outfile: "web/presentation/dist/web-worker.js",
  bundle:true, format:"iife", target:"es2022", loader:{".wasm":"binary"}, plugins:[guestPlugin],
  minify:true, legalComments:"eof",
});

// Offline report generation runs in a bounded child, separate from the HTTP thread.
await build({
  entryPoints: ["web/presentation/report-format.mjs"], outfile: "dist/artifacts/report-format.cjs",
  bundle: true, platform: "node", format: "cjs", target: "node24", minify: true, legalComments: "eof",
});

// A single dedicated, offline worker. Never load the VM or its bytecode into the host page.
await build({
  entryPoints: ["web/presentation/live/interactive-worker.js"],
  outdir: "web/presentation/dist", bundle: true, format: "iife", target: "es2022",
  loader: { ".wasm": "binary", ".txt": "text" }, minify: true, legalComments: "eof",
});

// Compile the pinned upstream Web renderer directly from source. Resolve its
// workspace imports locally and bundle the shared CSS including @imports.
const vendor = "web/presentation/iui/upstream";
const css = await build({
  entryPoints:[vendor + "/web/src/styles.css"], bundle:true, write:false, minify:true, target:"es2022",
});
const notice = await Promise.all(["LICENSE", "NOTICE", "LICENSE-UI-SDK", "LICENSE-Lucide"]
  .map(name => readFile(vendor + "/" + name, "utf8")));
const credits = {js:"/*!\n" + notice.join("\n") + "\n*/"};
await build({
  entryPoints:["web/presentation/html/plots.js"],outfile:"web/presentation/dist/bound-charts.js",
  bundle:true,format:"esm",target:"es2022",minify:true,legalComments:"eof", banner:credits,
});

// Keep all Lucide names available without charging ordinary charts for the
// icon library. Bundle only the SDK entry points admitted by compileIui.
await build({
  entryPoints:[vendor + "/web/src/primitives/icons.generated.ts"], outfile:"web/presentation/dist/iui-icons.js",
  bundle:true, format:"esm", target:"es2022", minify:true, legalComments:"eof", banner:credits,
});
const controls = new Set(["button","checkbox","separator","slider","switch","tabs","toggle"]);
const webProfile = {
  name:"iui-web",
  setup(build) {
    build.onResolve({filter:/^\.\/icons\.generated$/}, () => ({external:true,path:"/presentation/iui-icons.js"}));
    build.onLoad({filter:/[\\/]ui-sdk\.generated\.ts$/}, async ({path}) => {
      const rows = (await readFile(path,"utf8")).split("\n");
      const contents = rows.filter(line => {
        const loader = /^\s*"([^"]+)": \(\) => import\(/.exec(line);
        return !loader || controls.has(loader[1]);
      }).join("\n");
      return {contents,loader:"ts"};
    });
  },
};
await build({
  entryPoints:["web/presentation/iui/renderer.js"], outfile:"web/presentation/dist/iui.js",
  bundle:true, format:"esm", target:"es2022", minify:true, legalComments:"eof",
  alias:{"@open-intelligent-ui/core":resolve(vendor + "/core/src")},
  define:{IUI_STYLES:JSON.stringify(css.outputFiles[0].text)},
  banner:credits, plugins:[webProfile],
});

await build({
  entryPoints: ["web/presentation/index.js"],
  external: ["/presentation/bound-charts.js", "/presentation/iui.js"],
  outdir: "web/presentation/dist",
  bundle: true, format: "esm", target: "es2022",
  minify: true, legalComments: "eof",
});
