import bytes from "quickjs-wasi/quickjs.wasm";
import guest from "./guest.txt";
import { runGuest } from "./engine.js";

// No imports, credentials, URLs or native callbacks are provided to guest code.
const wasm = WebAssembly.compile(bytes);
self.onmessage = async ({ data }) => {
  try {
    const { tree, state } = await runGuest(await wasm, guest, data);
    self.postMessage({ id: data.id, tree, state });
  } catch {
    // Do not send guest exceptions or bound values to the console or telemetry.
    self.postMessage({ id: data.id, failed: true });
  }
};
