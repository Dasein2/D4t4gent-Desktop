import { build } from "esbuild";

// CodeMirror and the formatter load on demand. Keep both off the analysis startup path.
await build({
  entryPoints: ["desktop/desktop-editor.js", "desktop/desktop-format.js"],
  outdir: "web/presentation/dist",
  bundle: true, format: "esm", target: "es2022", minify: true, legalComments: "eof",
});

await build({
  entryPoints: ["web/presentation/index.js", "web/presentation/explore-trend.js"],
  outdir: "web/presentation/dist",
  bundle: true, splitting: true, format: "esm", target: "es2022",
  minify: true, legalComments: "eof", chunkNames: "part-[hash]",
});
