// Run after npm run build. Uses the configured provider (billable). All SQL runs
// against a new in-memory instance. The model store is copied without accounts,
// connection profiles, business documents, prior sessions or production results.
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { loadConfig } from "../dist/config.js";
import { AnalysisService } from "../dist/agent/service.js";
import { ConnectionConfig } from "../dist/db/types.js";

const dir = await mkdtemp(join(tmpdir(), "d4-heatmap-"));
const cases = [
  ["heat", "查 public.click_events 中 2026-12-15 至 2026-12-21 的 event_type=133 点击。按 add_date 和 sid（人物）统计点击次数 click_cnt，排除 sid 为空的记录，画热力图。横轴日期升序，纵轴人物按一周总点击量降序。指出点击最多的人物及日期。"],
  ["redraw", "重新画图"],
];
const owner = "heatmap-evaluation";
let db, socket, service;
try {
  const source = process.env.DATA_AGENT_DATA_DIR;
  if (source) for (const f of ["model-settings.json", "model-key.json", "model-providers.json", "model-provider-secrets.json"]) {
    await copyFile(join(source,f), join(dir,f)).catch(e => { if (e.code !== "ENOENT") throw e; });
  }
  if (process.env.D4_EVAL_PROVIDER && process.env.D4_EVAL_MODEL) {
    // Change only the temporary evaluator's selection, using an existing
    // provider configured on the machine. No live settings are updated.
    const file = join(dir,"model-settings.json");
    const settings = JSON.parse(await readFile(file,"utf8"));
    settings.overrides = { provider:process.env.D4_EVAL_PROVIDER, modelId:process.env.D4_EVAL_MODEL };
    await writeFile(file,JSON.stringify(settings));
  }
  process.env.DATA_AGENT_DATA_DIR = dir;
  const app = loadConfig();
  // There is no HTTP listener for the service. This process owns its session.
  Object.assign(app, {requireAuth:false, pythonSandbox:undefined, sessionTtlMs:300_000});
  Object.assign(app.budgets,{taskTimeoutMs:150000,queryTimeoutMs:12000});
  db = await PGlite.create();
  await db.exec(`
    CREATE TABLE click_events(add_date date, sid text, event_type integer);
    INSERT INTO click_events
    SELECT DATE '2026-12-15' + d, '角色' || lpad(p::text,2,'0'), 133
    FROM generate_series(1,34) p CROSS JOIN generate_series(0,6) d
    CROSS JOIN LATERAL generate_series(1, CASE WHEN p=7 AND d=4 THEN 1190 ELSE (p*31 + d*17) % 139 + p*2 + 1 END) n;
    INSERT INTO click_events SELECT DATE '2026-12-19', NULL, 133 FROM generate_series(1,13);
    INSERT INTO click_events SELECT DATE '2026-12-19', '角色04', 132 FROM generate_series(1,1300);
    INSERT INTO click_events SELECT DATE '2026-12-22', '角色06', 133 FROM generate_series(1,1500);
  `);
  const expected = new Map(), totals = new Map();
  for (let p=1;p<=34;p++) for (let d=0;d<7;d++) {
    const name = "角色"+String(p).padStart(2,"0");
    const count = p===7 && d===4 ? 1190 : (p*31+d*17)%139 + p*2+1;
    expected.set("2026-12-"+(15+d)+"/"+name,count);
    totals.set(name,(totals.get(name)??0)+count);
  }
  socket = new PGLiteSocketServer({db, host:"127.0.0.1",port:0,maxConnections:10});
  await socket.start();
  service = await AnalysisService.create(app);
  console.log(JSON.stringify({provider:app.model.provider,model:app.model.modelId,fixture:"isolated click_events",cells:expected.size}));
  const session = await service.createSession(ConnectionConfig.parse({engine:"postgres",host:"127.0.0.1",
    port:Number(socket.getServerConn().split(":").at(-1)),database:"postgres",user:"postgres",password:"test",environment:"non_production"}),owner);
  for (const [name,goal] of cases) {
    const task = session.submit(goal), notices = [];
    session.watch(task.id,e=>{if(e.type==="notice") notices.push(e.data.code)});
    const until=Date.now()+165000;
    while(!task.finished_at && task.status!=="waiting_for_user" && Date.now()<until) await sleep(200);
    const snapshot = task.surface_id ? await service.readPresentation(task.id,owner) : undefined;
    const model=snapshot?.messages[0]?.createSurface?.dataModel;
    const figures=model?.live?.web?.flatMap(b=>b.figures)??[];
    const plot=figures.find(f=>f.kind==="heatmap");
    const table=plot && model.tables[plot.dataset];
    const matched=new Set(), people=new Set(), days=new Set();
    if (table) {
      const [x,y,z]=[plot.x,...plot.y].map(f=>table.fields.indexOf(f));
      for (const row of table.rows) {
        const day = String(row[x]).slice(0,10), person = String(row[y]);
        const key = day+"/"+person;
        days.add(day); people.add(person);
        if (Number(row[z])===expected.get(key)) matched.add(key);
      }
    }
    const sorted = [...people].every((p,i,list)=>!i || totals.get(list[i-1])>=totals.get(p))
      && [...days].every((d,i,list)=>!i || list[i-1]<d);
    const passed = task.status==="succeeded" && matched.size===expected.size && table?.rows.length===expected.size && sorted
      && !notices.includes("VIEW_REPAIR") && (name!=="redraw" || (task.turns===0 && task.queries_used===0));
    console.log(JSON.stringify({name,passed,status:task.status,code:task.error?.code,issue:task.error?.view_issue,
      notices,turns:task.turns,queries:task.queries_used,ms:task.execution_ms,figures:figures.map(f=>f.kind),
      cells:table?.rows.length,matched:matched.size,days:days.size,people:people.size,sorted,repair:notices.includes("VIEW_REPAIR")}));
    if (!passed) {
      process.exitCode = 1;
      const reason = String(task.error?.message ?? "").match(/\b[45]\d\d\b|unsupported|timed? ?out|unavailable|quota|invalid api key|insufficient|rate limit|not found|forbidden|connection error|unauthorized|no available channel|无可用渠道|余额不足|欠费/ig);
      if (reason) console.log(JSON.stringify({modelFailure:reason.slice(0,4)}));
    }
    if (passed && process.env.D4_EVAL_SAMPLES==="1") {
      await mkdir("samples",{recursive:true,mode:0o700});
      await writeFile(join("samples",name+".json"),JSON.stringify(snapshot),{mode:0o600});
    }
    if (task.status!=="succeeded") break;
  }
} finally {
  await service?.shutdown();
  await socket?.stop().catch(()=>undefined);
  await db?.close();
  await rm(dir,{recursive:true,force:true});
}
