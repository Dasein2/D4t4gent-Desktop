// Optional DOM-only regression test. Use a separate jsdom install, never distribute it.
// Loads only the packaged markup and modules, with a synthetic model and no system UI.
const {JSDOM,VirtualConsole}=require(require.resolve("jsdom",{paths:[process.env.D4_DOM_TEST_ROOT || __dirname+"/.stage/ui"]}));
const {readFileSync}=require("node:fs");
const assert=require("node:assert/strict");
const path=require("node:path");
const root=path.resolve(process.argv[2] || (process.platform === "darwin"
  ? "desktop/.stage/macos/D4t4gent.app/Contents/Resources/runtime/web" : "desktop/.stage/app/runtime/web"));
const read=f=>readFileSync(path.join(root,f),"utf8");
async function checkLocations(install,mac=false){
  const shell=f=>readFileSync(path.join(__dirname,"shell",f),"utf8");
  const dom=new JSDOM(shell("setup.html"),{url:mac?"tauri://localhost/setup.html":"http://tauri.localhost/setup.html",runScripts:"outside-only",pretendToBeVisual:true});
  const w=dom.window,doc=w.document,$=id=>doc.getElementById(id);
  const next=()=>new Promise(resolve=>setTimeout(resolve,0));
  const defaults=mac ? {data:"/Users/test/Library/Application Support/D4t4gent/data",cache:"/Users/test/Library/Caches/D4t4gent",exports:"/Users/test/Downloads"} : {data:"D:\\Data",cache:"D:\\Cache",exports:"D:\\Exports"};
  const program=mac?"/Applications/D4t4gent.app":"D:\\App",calls=[];
  let selection=null,fail=false;
  w.__TAURI_INTERNALS__={invoke:async (command,args)=>{
    calls.push({command,args});
    if(command==="location_info")return {platform:mac?"macos":"windows",install,program,defaultProgram:program,defaults,selected:defaults,active:defaults,version:"test"};
    if(command==="browse_location")return selection;
    if(command==="save_locations"&&fail)throw "请选择空文件夹";
  }};
  w.eval(shell("setup.js"));
  await next();
  assert.equal($("program").readOnly,!install);
  assert.equal($("version").textContent,(mac?"macOS":"Windows x64")+" · test");
  assert.equal(doc.querySelector('[data-browse="program"]').hidden,!install);
  assert.equal(doc.querySelectorAll("[data-browse]:not([hidden])").length,install?4:3);
  const browse=doc.querySelector('[data-browse="data"]');
  await browse.onclick();
  assert.equal($("data").value,defaults.data);
  selection=mac?"/Users/test/分析 记录":"E:\\分析 记录";
  await browse.onclick();
  assert.equal($("data").value,selection);
  assert.match($("detail").textContent,/原数据保留/);
  $("reset").click();
  assert.equal($("data").value,defaults.data);
  $("exports").value=mac?"/Users/test/报表 /输出/":"E:/报表/";
  fail=true;
  $("accept").click();await next();
  assert.equal($("detail").className,"error");
  assert.equal($("accept").disabled,false);
  fail=false;
  $("accept").click();$("accept").click();await next();
  const saves=calls.filter(c=>c.command==="save_locations");
  assert.equal(saves.length,2);
  assert.equal(saves[1].args.storage.exports,mac?"/Users/test/报表 /输出":"E:\\报表");
  assert.equal(saves[1].args.storage.data,defaults.data);
  assert.equal(saves[1].args.target,program);
  assert.equal($("accept").disabled,true);
  if(install){
    assert.equal($("line").hidden,false);
    assert.equal($("close").disabled,true);
    w.installFailed();
    assert.equal($("detail").className,"error");
  }else assert.match($("detail").textContent,/退出应用/);
  doc.dispatchEvent(new w.KeyboardEvent("keydown",{key:"Escape"}));
  assert.equal(calls.at(-1).command,"cancel_locations");
  dom.window.close();
}
(async()=>{
await checkLocations(true);
await checkLocations(false);
await checkLocations(false,true);
console.log("PASS installer and storage controls, browse/cancel, reset, error recovery, submit guard, Escape");
const dom=new JSDOM(read("index.html"),{url:"http://127.0.0.1:19915/",runScripts:"outside-only",virtualConsole:new VirtualConsole()});
const w=dom.window,doc=w.document,$=id=>doc.getElementById(id);
const calls=[];
let layout;
w.ResizeObserver=class {
  constructor(callback){this.callback=callback}
  observe(el){if(el===$("modelPopover"))layout=this.callback}
};
w.__d4Launch="test-only";
w.__d4Version=require("../package.json").version;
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
assert($("dMenuList").textContent.includes(require("../package.json").version));
// Reproduce a wrapped reasoning chip on the left and a model chip near the right rail.
$("chat").getBoundingClientRect=()=>({left:220,right:640,top:52,width:420});
for(const [id,left,width,offset] of [["thinkingPopover",242,232,-12],["modelPopover",456,330,-156]]){
  const menu=$(id);
  menu.hidden=false;
  menu.style.position="absolute";
  menu.getBoundingClientRect=()=>({width});
  menu.parentElement.getBoundingClientRect=()=>({left,right:left+124,top:410});
  layout();
  assert.equal(menu.style.getPropertyValue("--menu-left"),offset+"px");
  assert.equal(menu.style.getPropertyValue("--menu-height"),"338px");
  assert.equal(menu.style.getPropertyValue("--menu-width"),"400px");
  menu.hidden=true;
}
console.log("PASS model and reasoning menus stay inside both sides of the chat pane");
$("dClose").click();assert(calls.includes("/desktop/window/hide"));
$("dMenu").click();assert(!$("dMenuList").hidden);
$("dLocations").click();assert(calls.includes("/desktop/window/locations"));assert($("dMenuList").hidden);
$("dMenu").click();
await $("dQuit").onclick();assert(calls.includes("/desktop/window/quit"));
console.log("PASS desktop wizard validation, local model discovery, selection, back/next, 4 engines, completion, tray and quit requests");
dom.window.close();
})().catch(e=>{console.error(e);process.exitCode=1})
