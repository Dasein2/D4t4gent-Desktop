import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync,readFileSync,rmSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

const runtime = resolve(process.argv[2] || join(import.meta.dirname, process.platform === "darwin"
  ? ".stage/macos/D4t4gent.app/Contents/Resources/runtime" : ".stage/app/runtime"));
const node = process.env.D4_SMOKE_HOST_NODE === "1" ? process.execPath :
  process.platform === "win32" ? join(runtime,"node.exe") : resolve(runtime,"../../MacOS/node");
// Optional real engines use only the disposable loopback fixtures in windows-desktop.md.
const fixture=process.argv[3];
const ports={mysql:59138,doris:59139,starrocks:59140};
if(fixture && !Object.hasOwn(ports,fixture)) throw Error("Unknown desktop test fixture");
const password=fixture ? process.env.D4_QA_PASSWORD : "fake-profile-password";
if(!password || password.length<12) throw Error("Set a dedicated D4_QA_PASSWORD for local fixtures");
const table=fixture ? "analytics.sales" : "public.samples";
const expected=fixture ? 10 : 1;
const checkGrants=fixture==="doris" || fixture==="starrocks";
const dir=mkdtempSync(join(tmpdir(),"D4 桌面验证 "));
const key=randomBytes(32).toString("hex");
const db=fixture ? null : new PGlite();
const socket=db && new PGLiteSocketServer({db,host:"127.0.0.1",port:0,maxConnections:8});
const modelKey="synthetic-"+randomBytes(12).toString("hex");
let calls=0;
let verifiedRef;
let hold;
const provider=createServer(async (req,res)=>{
  if (req.headers.authorization!=="Bearer "+modelKey) {res.writeHead(401).end();return;}
  // Exercise the real SDK, read-only gateway, evidence store and IUI publisher.
  if(req.method==="POST" && req.url==="/v1/chat/completions") {
    if (hold) await hold.promise;
    let raw="";
    for await (const chunk of req) raw+=chunk;
    const {messages}=JSON.parse(raw);
    const replies=messages.slice(messages.findLastIndex(m=>m.role==="user")+1).filter(m=>m.role==="tool");
    const step=replies.length;
    const result=JSON.stringify(replies).match(/\bres_[a-z0-9]{8,32}\b/)?.[0];
    if(result) verifiedRef=result+"#row=0&col=0";
    const plan=[
      ["query_execute",{sql:"SELECT COUNT(*) AS sample_count FROM "+table,label:"样本统计",
        column_labels:[{field:"sample_count",label:"样本总数"}]}],
    ];
    const command=plan[step];
    const delta=command ? {role:"assistant",tool_calls:[{index:0,id:"call_"+step,type:"function",
      function:{name:command[0],arguments:JSON.stringify(command[1])}}]} :
      {role:"assistant",content:[
        "样本总数为 "+expected+"（"+verifiedRef+"）。",
        "",
        "```d4-iui",
        'data '+result+' ["sample_count"]',
        '<Metric y="sample_count" row={0} title="样本总数"/>',
        "```",
      ].join("\n")};
    res.writeHead(200,{"Content-Type":"text/event-stream"});
    for (const choice of [{delta,finish_reason:null},{delta:{},finish_reason:command?"tool_calls":"stop"}]) {
      res.write("data: "+JSON.stringify({id:"chatcmpl-local",model:"toy-model",choices:[{index:0,...choice}]})+"\n\n");
    }
    res.end("data: [DONE]\n\n");
    return;
  }
  calls++;
  res.setHeader("Content-Type","application/json");
  res.end(JSON.stringify({object:"list",data:[{id:"toy-model",object:"model"}]}));
});
let previous;
async function check(pass) {
  const token=randomBytes(32).toString("hex");
  const env={};
  if (process.platform === "win32") {
    for(const k of ["SystemRoot","WINDIR","TEMP","TMP","USERPROFILE","LOCALAPPDATA","APPDATA","PATHEXT","COMSPEC"])env[k]=process.env[k];
    env.PATH=runtime+";"+env.SystemRoot+"\\System32";
  } else Object.assign(env,{HOME:dir,TMPDIR:dir,PATH:"/usr/bin:/bin:/usr/sbin:/sbin"});
  env.DATA_AGENT_DATA_DIR=dir;
  const t=Date.now();
  const child=spawn(node,["dist/desktop/server.js"],{env,cwd:runtime,windowsHide:true});
  const exited=once(child,"exit");
  const notifications=[];
  const deadline=setTimeout(()=>child.kill(),45000);
  try {
    const ready=new Promise((resolve,reject)=>{
      createInterface({input:child.stdout}).on("line",line=>{
        if(!line.startsWith("D4 "))return;
        const event=JSON.parse(line.slice(3));
        if(event.port) resolve(event.port);
        else if(event.error) reject(new Error("Startup failed"));
        else if(Object.hasOwn(event,"taskFinished")) notifications.push(event);
      });
      child.on("exit",()=>reject(Error("Child exited before ready")));
      child.on("error",reject);
    });
    child.stderr.pipe(process.stderr,{end:false});
    child.stdin.write(JSON.stringify({token,key})+"\n");
    const base="http://127.0.0.1:"+await ready;
    console.log("Pass",pass,"ready in",Date.now()-t,"ms");
    async function api(path,method="GET",body,code=200,headers={}) {
      const res=await fetch(base+path,{method,headers:{Authorization:"Bearer "+token,"content-type":"application/json",...headers},
        body:body===undefined?undefined:JSON.stringify(body)});
      const text=await res.text();
      if(res.status!==code)throw Error(path+" HTTP "+res.status+" "+text.slice(0,240));
      return text && JSON.parse(text);
    }
    assert.equal((await fetch(base+"/v1/profiles")).status,401);
    assert.equal((await fetch(base+"/v1/desktop/mcp")).status,401);
    const mcp = await api("/v1/desktop/mcp");
    assert.equal(mcp.enabled, false);
    assert.equal(mcp.listening, false);
    assert.deepEqual(mcp.clients, []);
    assert.equal((await fetch(base+"/admin")).status,404);
    assert.equal((await fetch(base+"/api/admin/accounts")).status,404);
    assert.equal((await fetch(base+"/v1/auth/status")).status,404);
    assert.equal((await fetch(base+"/v1/profiles",{headers:{origin:"https://example.org",Authorization:"Bearer "+token}})).status,403);
    if(previous)assert.equal((await fetch(base+"/v1/profiles",{headers:{Authorization:"Bearer "+previous}})).status,401);
    previous=token;
    const page=await fetch(base);
    const csp=page.headers.get("content-security-policy");
    assert.match(csp, /worker-src 'self'/);
    assert.match(csp, /frame-src 'self'/);
    assert.doesNotMatch(csp, /unsafe-eval/);
    const html=await page.text();
    const {features}=await api("/healthz");
    assert(features.workspace && features.presentation && features.intelligent_ui && features.ui_events);
    assert.equal((await fetch(base+"/presentation/explore-trend.js")).status,404);
    assert(html.includes("desktop.js") && !html.includes(token));
    assert.equal((await api("/desktop/intro")).empty,pass===1);
    for(const path of ["/desktop.js","/desktop.css","/desktop-workspace.js","/desktop-workspace.css","/desktop-browser.js",
      "/desktop-mcp.js","/desktop-mcp-grants.js","/desktop-mcp-components.js","/desktop-mcp.css",
      "/desktop-controls.js","/desktop-document.js","/desktop-grid.js","/presentation/desktop-editor.js","/presentation/desktop-format.js",
      "/presentation/bound-charts.js","/presentation/iui.js","/presentation/iui-icons.js",
      "/presentation/interactive-worker.js","/presentation/web-worker.js","/answer-surface.js",
      "/workbench.css","/result-order.js","/model-manager.js?load=1","/presentation/index.js","/brand/postgres.svg"]){
      const asset=await fetch(base+path);
      assert.equal(asset.status,200,path);
      if(path.endsWith("-worker.js")) {
        const workerCsp=asset.headers.get("content-security-policy");
        assert.match(workerCsp, /script-src 'wasm-unsafe-eval'/);
        assert.match(workerCsp, /connect-src 'none'/);
      }
      assert.match(asset.headers.get("content-type"),/javascript|css|svg/,path);
      assert((await asset.arrayBuffer()).byteLength > 0);
    }
    await api("/desktop/preferences","PUT",{"data-agent-token":"not-a-display-option"},400);
    await api("/desktop/window/invalid","POST",undefined,404);
    await api("/desktop/window/taskFinished","POST",undefined,404);
    await api("/desktop/window/locations","POST",undefined,204);
    await api("/desktop/window/open-exports","POST",undefined,204);
    await api("/desktop/window/open-exports:other","POST",undefined,404);
    assert((await api("/v1/model/providers")).editable);
    if(pass===1){
      const config={name:"Loopback",api:"openai-completions",baseUrl:"http://127.0.0.1:"+provider.address().port+"/v1",
        authMode:"key",apiKey:modelKey,models:[{id:"toy-model"}]};
      await api("/v1/model/providers/desktop-test","PUT",{...config,selectModel:"toy-model",selectThinkingLevel:"off"});
      const connection={engine:fixture || "postgres",database:fixture ? "analytics" : "postgres",host:"127.0.0.1",
        user:fixture ? "d4_reader" : "postgres",password,port:fixture ? ports[fixture] : Number(socket.getServerConn().split(":").at(-1))};
      await api("/v1/connections/profiles/desktop","PUT",{connection});
      if(checkGrants) {
        for(const user of fixture==="starrocks" ? ["d4_writer","d4_mixed"] : ["d4_writer"]) {
          const denial=await api("/v1/connections/test","POST",{connection:{...connection,user}},403);
          assert.equal(denial.error.code,"READONLY_UNVERIFIED");
          console.log(user,"refused by grant verification");
        }
      }
      await api("/desktop/preferences","PUT",{"data-agent-desktop-intro-v1":"done","data-agent-theme":"dark"},204);
      assert(!readFileSync(join(dir,"connections.json"),"utf8").includes(password));
      assert(!readFileSync(join(dir,"model-provider-secrets.json"),"utf8").includes(modelKey));
    }
    const catalog=await api("/v1/model/providers");
    assert.equal(catalog.active.modelId,"toy-model");
    assert(catalog.active.ready);
    assert.equal((await api("/desktop/preferences"))["data-agent-theme"],"dark");
    const profiles=await api("/api/profiles","GET",undefined,200,{"x-caller-id":"other"});
    assert.equal(profiles.personal.length,1);
    assert.equal(profiles.shared.length,0);
    assert(!JSON.stringify(profiles).includes(password));
    const probe=await api("/v1/connections/test","POST",{profile:"desktop"});
    assert.equal(probe.ok,true);
    assert.equal(probe.engine,fixture || "postgres");
    assert.equal(probe.capabilities.readOnlyProof,checkGrants ? "grants" : "transaction");
    console.log("Database",probe.engine,probe.serverVersion,"read-only",probe.capabilities.readOnlyProof);
    const session=await api("/v1/sessions","POST",{profile:"desktop"},201);
    assert(session.session);
    if(pass===1) {
      const path="/v1/sessions/"+session.session.session_id;
      const [schema,name]=table.split(".");
      const scopes=await api(path+"/catalog/scopes?refresh=true");
      assert(scopes.scopes.includes(schema));
      assert.equal(scopes.table_counts?.[schema],1);
      const listing=await api(path+"/catalog/objects?type=table&schema="+schema);
      assert(listing.objects.some(o=>o.name===name));
      const column=fixture ? "amount" : "id";
      const search=await api(path+"/catalog/objects?schema="+schema+"&search="+column);
      assert(search.objects.some(o=>o.name===name && o.columnMatch?.name===column));
      const detail=await api(path+"/object?schema="+schema+"&name="+name);
      assert(detail.columns.some(c=>c.name===column));
      console.log("Catalog, table counts, column search and schema inspection passed");
      const read=path+"/desktop/read";
      const source={kind:"table",schema,name,limit:50};
      const data=await api(read,"POST",source);
      assert.equal(data.rows.length,expected);
      assert.equal(data.hasMore,false);
      assert(data.columns.some(c=>c.name===column));
      const grouped=await api(read,"POST",{kind:"query",sql:"select count(*) as n from "+table});
      assert.equal(Number(grouped.rows[0][0]),expected);
      assert.equal((await api(path)).session.queries.used,session.session.queries.used);
      for(const sql of ["DELETE FROM "+table,"select 1; select 2","SELECT * FROM no_access.hidden"])
        await api(read,"POST",{kind:"query",sql},400);
      await api(read,"POST",{...source,offset:-1},400);
      await api(read,"POST",{...source,sort:[{column:"missing",direction:"desc"}]},400);
      await api(read,"POST",{...source,filters:[{column,op:"= OR",value:"1"}]},400);
      if (!fixture) {
        const filter=await api(read,"POST",{...source,filters:[{column,op:">",value:"20"}]});
        assert.equal(filter.rows.length,0);
        const exact=await api(read,"POST",{kind:"query",sql:"select 9007199254740993::bigint as id, 0.001230::numeric as price"});
        assert.deepEqual(exact.rows,[["9007199254740993","0.001230"]]);
        const limited=await api(read,"POST",{kind:"query",sql:"select * from generate_series(1, 51)",limit:50});
        assert.equal(limited.rows.length,50); assert(limited.hasMore);
      }
      console.log("Source browser, SQL, independent analysis budget and SQL guard passed");
      const {task,events_url}=await api(path+"/tasks","POST",{goal:"请用只读查询统计 "+table+" 的总行数。"},202);
      const stream=await fetch(base+events_url,{headers:{Authorization:"Bearer "+token},signal:AbortSignal.timeout(20000)});
      assert.equal(stream.status,200);
      assert.match(stream.headers.get("content-type"),/event-stream/);
      let events="";
      for await (const chunk of stream.body.pipeThrough(new TextDecoderStream())) {
        events+=chunk;
        if (events.includes("event: task_finished\n")) break;
      }
      const finished=(await api("/v1/tasks/"+task.id)).task;
      assert.equal(finished.status,"succeeded",JSON.stringify(finished.error));
      assert(verifiedRef && finished.answer.includes(verifiedRef));
      const results=(await api(path+"/results")).results;
      assert.equal(results.length,1);
      assert.equal(results[0].id,verifiedRef.split("#")[0]);
      assert.equal(Number(results[0].preview[0][0]),expected);
      assert.deepEqual(finished.result_sources,[results[0].id]);
      assert(events.includes("event: ui_ready\n"));
      const snapshot=await api("/v1/tasks/"+task.id+"/presentation");
      assert.equal(snapshot.status,"published");
      const {live,tables}=snapshot.messages[0].createSurface.dataModel;
      assert.deepEqual(live.binding,{id:results[0].id,fields:["sample_count"]});
      assert.equal(tables.length,1);
      assert.equal(tables[0].id,results[0].id);
      assert.deepEqual(tables[0].fields,["sample_count"]);
      assert.deepEqual(tables[0].columns,[0]);
      assert.deepEqual(tables[0].rows,results[0].preview);
      assert.equal(live.web.length,1);
      assert.match(live.web[0].iui,/<ResultView\b/);
      assert.equal(live.web[0].figures.length,1);
      const metric=live.web[0].figures[0];
      assert.equal(metric.kind,"metric");
      assert.equal(metric.dataset,0);
      assert.equal(metric.row,0);
      assert.deepEqual(metric.y,["sample_count"]);
      console.log("Desktop SDK, SQL, streaming, bound IUI metric and answer reference passed");
      // Exercise the staged service and formatter, without any development dependencies.
      const index=(await api(path+"/results?summary=true")).results;
      assert.deepEqual(index.map(item=>item.id),[results[0].id]);
      assert.equal(index[0].label,"样本统计");
      assert.equal(index[0].columns[0].displayName,"样本总数");
      const sorted=await api("/v1/results/"+index[0].id+"?sortIndex=0&direction=desc");
      assert.deepEqual(sorted.rowIndices,[0]);
      assert.equal(sorted.columns[0].name,"sample_count");
      assert(!("sql" in index[0]) && !("preview" in index[0]));
      const headers={Authorization:"Bearer "+token};
      const csv=await fetch(base+"/v1/results/"+index[0].id+"/data.csv",{headers});
      assert.equal(csv.status,200);
      assert.equal(csv.headers.get("x-result-truncated"),"none");
      assert.deepEqual((await csv.text()).trim().split(/\r?\n/),["sample_count",String(expected)]);
      const {artifact}=await api(path+"/diagrams","POST",{kind:"timing",task_id:task.id},201);
      const report=await fetch(base+path+"/diagrams/"+artifact.id+"/html",{headers});
      assert.equal(report.status,200);
      assert.match(await report.text(),/<button[^>]+data-sql-toggle/);
      console.log("Desktop result index, CSV contents and packaged offline SQL preview passed");
      // Replaying a completed task must not notify again. A background task with
      // no SSE connection still notifies, while a cancelled queued task does not.
      const replay=await fetch(base+events_url,{headers:{Authorization:"Bearer "+token},signal:AbortSignal.timeout(5000)});
      let history="";
      for await (const chunk of replay.body.pipeThrough(new TextDecoderStream())) {
        history+=chunk;
        if(history.includes("event: task_finished\n"))break;
      }
      assert(history.includes("event: task_finished\n"));
      hold=Promise.withResolvers();
      let background;
      try {
        background=(await api(path+"/tasks","POST",{goal:"再统计一次 "+table+" 的总行数。"},202)).task;
        const queued=(await api(path+"/tasks","POST",{goal:"取消这条排队任务。"},202)).task;
        assert.equal((await api("/v1/tasks/"+queued.id+"/cancel","POST")).task.status,"cancelled");
      } finally { hold.resolve(); hold=undefined; }
      for(let i=0;i<200 && notifications.length<2;i++) await delay(50);
      assert.equal((await api("/v1/tasks/"+background.id)).task.status,"succeeded");
      assert.deepEqual(notifications,[{taskFinished:"succeeded"},{taskFinished:"succeeded"}]);
      console.log("Desktop notifications: one status per completion, no replay, cancellation or task data");
    } else {
      assert.deepEqual(notifications,[]);
    }
    assert.equal((await api("/v1/sessions")).sessions.length>=1,true);
    assert.equal((await api("/v1/model/providers/desktop-test/discover","POST",{
      name:"Loopback",api:"openai-completions",baseUrl:"http://127.0.0.1:"+provider.address().port+"/v1",
      authMode:"key",models:[{id:"toy-model"}]})).models[0].id,"toy-model");
    console.log("Desktop access, profiles, model discovery, preferences, database and session passed");
  } finally {
    child.stdin.end();
    const [code]=await exited;
    clearTimeout(deadline);
    assert.equal(code,0);
  }
}
try {
  provider.listen(0,"127.0.0.1");
  await once(provider,"listening");
  await db?.exec("CREATE TABLE samples(id int); INSERT INTO samples VALUES(1)");
  await socket?.start();
  await check(1);await check(2);
  assert.equal(calls,2);
} finally {
  provider.close();await socket?.stop();await db?.close();
  rmSync(dir,{recursive:true,force:true});
}
