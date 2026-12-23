import { createInterface } from "node:readline";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { DesktopMcp } from "./mcp/host.js";
import { loadConfig } from "../config.js";
import type { AnalysisService } from "../agent/service.js";
import { createDesktopApp } from "./http.js";

// Rust starts this process with an allowlisted environment and a private stdin pipe.
// Never pass either key in argv, an HTTP URL, a resource or the inherited environment.
const lines = createInterface({ input: process.stdin });
const send = (data: object) => process.stdout.write("D4 " + JSON.stringify(data) + "\n");

async function main() {
  const input = lines[Symbol.asyncIterator]();
  const first = await input.next();
  if (first.done) return;
  const { key, token } = JSON.parse(first.value);
  if (![key, token].every(v => typeof v === "string" && /^[a-f0-9]{64}$/.test(v))) throw new Error("Missing keys");
  const dataDir = process.env.DATA_AGENT_DATA_DIR;
  if (!dataDir) throw new Error("Missing user directory");
  Object.assign(process.env, {
    NODE_ENV: "production", DATA_AGENT_HOST: "127.0.0.1", DATA_AGENT_API_TOKEN: token,
    DATA_AGENT_REQUIRE_AUTH: "0", DATA_AGENT_PI_IMPORT: "0", DATA_AGENT_ALLOW_MODEL_EDIT: "1",
    DATA_AGENT_ALLOW_PRIVATE_NETWORK: "1", DATA_AGENT_V2_EXECUTE_CODE: "0",
    DATA_AGENT_INTELLIGENT_UI: "1", DATA_AGENT_V2_WORKSPACE: "1", DATA_AGENT_V2_PRESENTATION: "1", DATA_AGENT_V2_SKILLS: "1",
    DATA_AGENT_V2_UI_EVENTS: "1", DATA_AGENT_V2_CANVASES: "1", DATA_AGENT_V2_COMPACT_TOOLS: "1",
  });
  const config = loadConfig({ desktop: true });
  delete process.env.DATA_AGENT_API_TOKEN;
  config.profileSecretKey = key;
  let service: AnalysisService | undefined;
  let mcp: DesktopMcp | undefined;
  const startEngine = async () => {
    const [{ AnalysisService }, {createHttpApp}] = await Promise.all([import("../agent/service.js"), import("../api/http.js")]);
    service = await AnalysisService.create(config);
    try {
      const { DesktopMcp } = await import("./mcp/host.js");
      mcp = new DesktopMcp(service, () => { send({ mcpPending: true }); });
      await mcp.resume();
    } catch {
      // Corrupt access state must fail closed without preventing the normal workbench from opening.
      mcp?.shutdown();
      mcp = undefined;
    }
    return createHttpApp(service, {
      desktop: true, mcp,
      onTaskFinished(status) {
        if (status === "succeeded" || status === "failed" || status === "incomplete") {
          send({ taskFinished: status });
        }
      },
    });
  };
  let engine: ReturnType<typeof startEngine> | undefined;
  const app = await createDesktopApp(config, action => send({ action }), () => engine ??= startEngine());
  if (existsSync(join(dataDir, "mcp", "access.v1"))) {
    engine ??= startEngine();
    void engine.catch(() => undefined);
  }
  const server = createServer(app);
  server.listen(0, "127.0.0.1", () => {
    const addr = server.address();
    if (addr && typeof addr !== "string") send({ port: addr.port });
  });
  await input.next();
  server.close();
  server.closeAllConnections();
  mcp?.shutdown();
  await service?.shutdown();
  process.exit(0);
}
main().catch(() => { send({ error: "startup" }); process.exit(1); });
