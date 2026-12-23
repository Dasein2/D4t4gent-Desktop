import { build } from "esbuild";
import { fileURLToPath } from "node:url";
const directory = fileURLToPath(new URL(".",import.meta.url));

// Embed library source as strings. Do not let a guest library acquire the Worker's globals.
export async function guestLibrary(name) {
  const options = name === "dom" ? {entryPoints:[directory+"dom-guest.js"]}
    : {stdin:{contents:'import * as d3 from "d3"; globalThis.d3=d3',resolveDir:directory}};
  const result = await build({...options,write:false,format:"iife",target:"es2022",bundle:true,minify:true,legalComments:"eof"});
  return result.outputFiles[0].text;
}
export const guestPlugin = {
  name:"isolated-dom",
  setup(builder) {
    builder.onResolve({filter:/^guest:/},args=>({path:args.path.slice(6),namespace:"guest"}));
    builder.onLoad({filter:/.*/,namespace:"guest"},async args=>({contents:await guestLibrary(args.path),loader:"text"}));
  }
};
