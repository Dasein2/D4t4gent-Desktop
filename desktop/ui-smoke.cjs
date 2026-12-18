// Optional DOM-only regression test. Use a separate jsdom install, never distribute it.
// Loads only the packaged markup and modules, with a synthetic model and no system UI.
const {JSDOM,VirtualConsole}=require(require.resolve("jsdom",{paths:[process.env.D4_DOM_TEST_ROOT || __dirname+"/.stage/ui"]}));
const {readFileSync}=require("node:fs");
const assert=require("node:assert/strict");
const path=require("node:path");
const root=path.resolve(process.argv[2] || "desktop/.stage/app/runtime/web");
const read=f=>readFileSync(path.join(root,f),"utf8");
(async()=>{
const dom=new JSDOM(read("index.html"),{url:"http://127.0.0.1:19915/",runScripts:"outside-only",virtualConsole:new VirtualConsole()});
const w=dom.window,doc=w.document,$=id=>doc.getElementById(id);
const calls=[];
w.__d4Launch="test-only";
w.fetch=async(p,o)=>{calls.push(p);return {ok:true,json:async()=>({})}};
w.eval(read("desktop.js"));
assert.equal(w.d4Desktop.providerLabel("desktop-d00d0000",[],{provider:"desktop-d00d0000",base_url:"http://localhost:11434/v1"}),"本地模型");
assert.equal(w.d4Desktop.providerLabel("desktop-d00d0000",[{id:"desktop-d00d0000",name:"我的渠道"}]),"我的渠道");
assert.equal(w.d4Desktop.providerLabel("desktop-d00d0000",[]),"");
global.document=doc;
global.window=w;
global.Option=w.Option;
global.Event=w.Event;
const {mountConnectionUI}=await import(require("node:url").pathToFileURL(path.join(root,"connection-ui.js")));
const editor=mountConnectionUI({
  root:$("connectionRoot"),
  fields:{
    ...Object.fromEntries(["engine","host","port","database","user","password","environment","sslMode","sslExtra"].map(id=>[id,$(id)])),
    name:$("profileName"),group:$("profileGroup"),resume:$("resumeProfileField"),
    storage:$("storageOptions"),legacy:$("legacyTokenFields"),query:$("queryOptions"),
    sslName:$("sslServerName"),sslCa:$("sslCa"),addHop:$("addHop"),
    workspace:$("advancedConnection"),weak:$("weakReadOnlyWrap"),ssh:$("sshOptions"),off:"",
  },report:()=>{}
});
const ctx={state:{profiles:[]},api:async(p,o)=>{
if (p==="/desktop/intro")return {empty:true,api_options:[{id:"openai-completions",label:"Chat"}]};
if (p.endsWith("/discover")) return {models:[{id:"model-test"}]};
if (o.method==="PUT"){assert.equal(o.body.authMode,"none");assert.equal(o.body.selectModel,"model-test");return {active:{ready:true,modelId:"model-test"}}}
throw Error(p);},loadModel:async()=>{},openConnectionEditor:()=>editor.show(-1)};
await w.d4Desktop.start(ctx);
assert($("dForm"));assert.equal(w.__d4Launch,undefined);
await $("dNext").onclick();assert.match($("dStatus").textContent,/地址/);
$("dLocal").click();assert.equal($("dUrl").value,"http://127.0.0.1:11434/v1");
assert.equal($("dKeyRow").hidden,true);
await $("dDiscover").onclick();$("dOptions").firstChild.click();assert.equal($("dModel").value,"model-test");
await $("dNext").onclick();assert.equal($("dEngines").childElementCount,4);
for (const [i,engine] of ["mysql","postgres","doris","starrocks"].entries()) {
  $("dEngines").children[i].click();
  assert.equal($("engine").value,engine);
  assert.equal($("personal-page-0").hidden,false);
  $("connectionDialog").dispatchEvent(new w.Event("close"));
}
$("dBack").click();assert.match($("dHeading").textContent,/已设置/);
$("dNext").click();await $("dNext").onclick();
assert.equal($("dSetup"),null);
assert.equal(w.localStorage.getItem("data-agent-desktop-intro-v1"),"done");
$("dClose").click();assert(calls.includes("/desktop/window/hide"));
$("dMenu").click();assert(!$("dMenuList").hidden);
await $("dQuit").onclick();assert(calls.includes("/desktop/window/quit"));
console.log("PASS desktop wizard validation, local model discovery, selection, back/next, 4 engines, completion, tray and quit requests");
dom.window.close();
})().catch(e=>{console.error(e);process.exitCode=1})
