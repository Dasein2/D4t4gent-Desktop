import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { test } from "node:test";
import { AnalysisService } from "../src/agent/service.js";
import { createHttpApp } from "../src/api/http.js";
import { cleanup, testConfig } from "./support.js";

test("console pages and unversioned assets revalidate after deployment without disabling ETags", async () => {
  const config = await testConfig();
  const service = await AnalysisService.create(config);
  const server = createServer(await createHttpApp(service));
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const origin = "http://127.0.0.1:" + (server.address() as { port: number }).port;
    const paths = ["/", "/accounts", "/admin", "/review-recovery.js", "/task-stream.js", "/model-manager.js?load=2",
      "/workbench.css"];
    if (existsSync(new URL("../web/presentation/dist/index.js", import.meta.url))) {
      paths.push("/presentation/index.js", "/presentation/interactive-worker.js");
    }
    for (const path of paths) {
      const response = await fetch(origin + path, { method: "HEAD" });
      assert.equal(response.status, 200, path);
      assert.equal(response.headers.get("cache-control"), "no-cache", path);
      assert.ok(response.headers.get("etag"), path);
    }

    // Model a browser upgrading from a cached module that offered an obsolete retry action.
    const moduleUrl = origin + "/review-recovery.js";
    const updated = await fetch(moduleUrl, { headers: { "If-None-Match": '"old-release"', "Cache-Control": "max-age=0" } });
    assert.equal(updated.status, 200);
    assert.doesNotMatch(await updated.text(), /重新生成图表/);
    const etag = updated.headers.get("etag");
    assert.ok(etag);
    const unchanged = await fetch(moduleUrl, { headers: { "If-None-Match": etag, "Cache-Control": "max-age=0" } });
    assert.equal(unchanged.status, 304);
    assert.equal(unchanged.headers.get("cache-control"), "no-cache");

    const api = await fetch(origin + "/v1/sessions", { headers: { Authorization: "Bearer " + config.apiToken } });
    assert.equal(api.status, 200);
    assert.equal(api.headers.get("cache-control"), "no-store");
    await api.text();
    for (const path of ["/brand/mark.svg", "/favicon.ico"]) {
      const brand = await fetch(origin + path, { method: "HEAD" });
      assert.equal(brand.headers.get("cache-control"), "public, max-age=3600, must-revalidate", path);
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await service.shutdown();
    await cleanup(config);
  }
});
