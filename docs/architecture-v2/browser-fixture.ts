/** Run with node --import tsx docs/architecture-v2/browser-fixture.ts --canvases
 * Visit http://127.0.0.1:8793/demo for the real console with PGlite and a scripted provider.
 * Try 渠道收入饼图, 每日收入趋势, 复利原理, 退款演练 or 只给文字结论. The adjacent port exposes /state.
 */
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { AnalysisService, callerKey } from "../../src/agent/service.js";
import { createHttpApp } from "../../src/api/http.js";
import { ConnectionConfig } from "../../src/db/types.js";
import { testConfig, until } from "../../tests/support.js";
import { demoSteps, demoQuestion } from "./intelligent-fixture.js";

const intelligent = true;
const PORT = Number(process.env.D4_FIXTURE_PORT || 8793), CONTROL = PORT + 1;
const recovery = process.argv.includes("--recovery");
const app = await testConfig();
app.analysisWorkspace = app.presentation = app.uiEvents = true;
app.intelligentUI = intelligent;
if (intelligent) app.budgets.maxResultRows = 1_000; // include both the complete event stream and 720-cell independent chart
app.persistentCanvases = process.argv.includes("--canvases");
app.compactTools = recovery || process.argv.includes("--lean");
if (process.argv.includes("--lean")) app.coreTools = app.leanTools = true;
app.budgets.taskTimeoutMs = 180_000;
app.budgets.queryTimeoutMs = 10_000;
app.sessionTtlMs = 30 * 60_000;
if (intelligent) app.sessionTtlMs = 24 * 60 * 60_000;
const owner = callerKey(app.apiToken);
const db = await PGlite.create();
const socket = new PGLiteSocketServer({ db, host: "127.0.0.1", port: 0, maxConnections: 8 });
await socket.start();
await db.exec(`CREATE TABLE sales(region text, amount numeric, orders int, day date, target text);
  INSERT INTO sales VALUES ('华东',123.4500,2,'2026-12-01','门店'),('华南',98.1200,4,'2026-12-02','线上');
  CREATE TABLE stores(region text, store text, amount numeric);
  INSERT INTO stores VALUES ('华东','A',60.00),('华南','B',40.00);`);

// Seed actual market × channel records so either breakdown reconciles to the same query total.
const markets = ["美国", "日本", "德国", "英国"];
const channels = ["自然", "广告", "推荐"];
const groups = [{ label: "市场", fields: markets }, { label: "渠道", fields: channels }];
const usDaily = [
  4820, 5155, 5640, 5090, 5520, 5325, 4850,
  4680, 4960, 5390, 5795, 6010, 5270, 5380,
  5830, 5620, 6010, 6620, 6930, 6120, 5850,
  5580, 5890, 5530, 5750, 6050, 5660, 5920,
  6340, 7240, 6910, 8090, 9140, 8570, 9950,
];
const records = usDaily.flatMap((us, day) => {
  const lift = Math.max(0, day - 27);
  const amounts = [us, 2350 + day * 97 % 280 + lift * 115, 1760 + day * 83 % 210 + lift * 63, 1480 + day * 43 % 120 - lift * 29];
  return amounts.flatMap((total, m) => {
    const organic = Math.round(total * (48 + (day + m) % 5 - lift) / 100);
    const ads = Math.round(total * (30 + (day + m) % 3 + lift) / 100);
    return [organic, ads, total - organic - ads].map((amount, c) =>
      `(DATE '2026-11-11' + ${day}, '${markets[m]}', '${channels[c]}', ${amount})`);
  });
});
await db.exec(`CREATE TABLE revenue(day date, market text, channel text, amount numeric);
  INSERT INTO revenue VALUES ${records.join(",")};`);
const top = intelligent ? String((await db.query<{sales:string}>("SELECT sum(amount) AS sales FROM revenue WHERE channel='自然'")).rows[0]?.sales) : "";
const breakdown = (column: string, fields: string[]) => fields.map(field =>
  `sum(CASE WHEN ${column} = '${field}' THEN amount ELSE 0 END) AS "${field}"`).join(", ");
const daily = `SELECT day::text AS day, sum(amount) AS income,
  ${breakdown("market", markets)}, ${breakdown("channel", channels)} FROM revenue GROUP BY day ORDER BY day`;
let modelCalls=0, queryCalls=0;
const model = createServer(async (req, res) => {
  modelCalls++;
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  const messages = body.messages ?? [];
  const lastUser = messages.map((message: { role?: string }) => message.role).lastIndexOf("user");
  const goal = JSON.stringify(messages[lastUser]?.content ?? "");
  const content = messages[lastUser]?.content;
  const text = typeof content === "string" ? content : content?.find((part: { type: string }) => part.type === "text")?.text ?? "";
  const tools = messages.slice(lastUser + 1).filter((message: { role?: string }) => message.role === "tool")
    .map(({ content }: { content: string | { text?: string }[] }) => typeof content === "string" ? content :
      Array.isArray(content) ? content.map(part => part.text ?? "").join("\n") : "");
  const step = tools.length;
  if (process.argv.includes("--model-error") && goal.includes("故障演练") && !goal.includes("Continue unfinished") && step) {
    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { message: "fixture rejected request", type: "invalid_request_error" } }));
    return;
  }
  const ids = [...new Set([...tools.join("\n").matchAll(/\bres_[a-z0-9]{8,32}\b/g)].map(match => match[0]))];
  const call = demoSteps(text,ids.at(-1),daily,top)[step] ?? {content:"未能完成这次合成数据演示。"};
  const tool = "name" in call ? call : undefined;
  if (tool?.name==="query_execute") queryCalls++;
  const delta = tool ? { role: "assistant", tool_calls: [{ index: 0, id: "call_" + step, type: "function", function: { name: tool.name, arguments: JSON.stringify(tool.args) } }] }
    : { role: "assistant", content: "content" in call ? call.content : "" };
  res.writeHead(200, { "content-type": "text/event-stream" });
  const parts = intelligent && delta.content?.includes("d4-iui") ? delta.content.match(/[\s\S]{1,58}/g)?.map(content=>({content})) : undefined;
  for (const choice of [...(parts ?? [delta]).map(delta=>({index:0,delta,finish_reason:null})), { index: 0, delta: {}, finish_reason: tool ? "tool_calls" : "stop" }]) {
    if (parts) await new Promise(resolve=>setTimeout(resolve,160));
    res.write("data: " + JSON.stringify({ id: "fixture", model: "ui-test", choices: [choice] }) + "\n\n");
  }
  res.end("data: [DONE]\n\n");
});
model.listen(0, "127.0.0.1");
await once(model, "listening");
app.model = { provider: "ui-test", modelId: "ui-test", api: "openai-completions", apiKey: "test-fixture", thinkingLevel: "off",
  baseUrl: "http://127.0.0.1:" + (model.address() as { port: number }).port + "/v1" };
const service = await AnalysisService.create(app);
const session = await service.createSession(ConnectionConfig.parse({ engine: "postgres", host: "127.0.0.1", port: Number(socket.getServerConn().split(":").at(-1)),
  database: "postgres", user: "postgres", password: "test", environment: "non_production" }), owner);
if (recovery) {
  for (const goal of ["有哪些数据？", "按地区怎么汇总？", "能看订单数吗？", "有哪些日期？", "可以继续看门店明细吗？"]) {
    const prior = session.submit(goal);
    await until(() => Boolean(prior.finished_at), 15_000);
  }
}
const task = session.submit(process.argv.includes("--trend") ? "最近 35 天的收入趋势如何？" : demoQuestion);
await until(() => Boolean(task.finished_at), 60_000);
const handler = await createHttpApp(service);
// Fixture only. Always enter the isolated local session and make the scripted provider explicit.
const demo = intelligent && (await readFile(new URL("../../web/index.html",import.meta.url),"utf8"))
  .replace("<head>",`<head><script>sessionStorage.setItem("data-agent-token","test-token")</script>`)
  .replace("</body>",`<script>
  addEventListener("DOMContentLoaded", () => {
    const start=document.getElementById("welcomeOpenHistory");
    const observer=new MutationObserver(()=>{if(!start.hidden){ observer.disconnect();start.click(); }});
    if (start.hidden) observer.observe(start,{attributes:true,attributeFilter:["hidden"]}); else start.click();
    document.title="D4t4gent · 本地交互演示";
  });
  </script></body>`);
const server = createServer((req,res)=>{
  if (demo && req.url === "/demo") {
    res.writeHead(200,{"content-type":"text/html; charset=utf-8","cache-control":"no-store"});
    res.end(demo);
    return;
  }
  return handler(req,res);
});
server.listen(PORT, "127.0.0.1");
await once(server, "listening");
const control = createServer((req, res) => {
  if (req.url === "/state") {
    res.end(JSON.stringify({ session: session.id, task: task.id, status: task.status, modelCalls,queryCalls, tasks: session.listTasks().map(item => ({ id: item.id, status: item.status, surface: item.surface_id, goal: item.goal })) }));
  } else res.statusCode = 404, res.end("{}");
});
control.listen(CONTROL, "127.0.0.1");
await once(control, "listening");
if (intelligent) console.log(`演示环境 · 合成数据与脚本模型 http://127.0.0.1:${PORT}/demo`,task.error ?? "");
console.log(JSON.stringify({ base: `http://127.0.0.1:${PORT}`, control: `http://127.0.0.1:${CONTROL}`, token: app.apiToken, session: session.id, task: task.id, status: task.status, surface: task.surface_id }));
