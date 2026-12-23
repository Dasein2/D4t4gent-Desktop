import bytes from "quickjs-wasi/quickjs.wasm";
import { startPage } from "./engine.js";
import dom from "guest:dom";
import d3 from "guest:d3";

const wasm=WebAssembly.compile(bytes);
let page;
self.onmessage=async ({data})=>{
  try {
    if (data.kind==="start") {
      page?.close();
      page=await startPage(await wasm,dom,d3,data.config,data.js);
    }
    self.postMessage(page.step(data.kind==="start" ? {kind:"ready"} : data));
  } catch {
    self.postMessage({failed:true});
    self.close();
  }
};
