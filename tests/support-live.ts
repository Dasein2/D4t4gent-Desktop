import { readFile } from "node:fs/promises";
import type { LiveProgram } from "../src/presentation/live/protocol.js";
import { runGuest } from "../web/presentation/live/engine.js";
export const id = "res_12345678901234567890";
export const review = {status:"supported" as const,refs:[id+"#row=0&col=1"],limitations:[]};
export const table={id,fields:["region","amount"],columns:[0,1],rows:[["华东","123.4500"],["华南","98.1200"]]};
let wasm:Promise<WebAssembly.Module> | undefined;
export async function evalUI(live:LiveProgram,tables:unknown[]=[],event?:unknown,stored=live.states) {
  wasm ??= readFile(new URL(import.meta.resolve("quickjs-wasi/quickjs.wasm"))).then(bytes=>WebAssembly.compile(bytes));
  const template=await readFile("web/presentation/live/guest.txt","utf8");
  return runGuest(await wasm,template,{live,tables,stored,event});
}
