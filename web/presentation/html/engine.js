import { QuickJS } from "quickjs-wasi";

// Only this dedicated Worker owns a VM. Nothing from the service or the host DOM is callable.
// The DOM implementation and D3 are text assets evaluated inside that VM, just like the script.
export async function startPage(wasm, dom, d3, config, js) {
  let deadline = performance.now()+1400;
  const vm = await QuickJS.create({ wasm, memoryLimit:32*1024*1024, interruptHandler:()=>performance.now()>deadline });
  function execute(source) {
    vm.evalCode(source,"interactive.js").dispose();
  }
  try {
    execute("globalThis.__config=JSON.parse("+JSON.stringify(JSON.stringify(config))+")");
    execute(dom);
    if (/\bd3\b/.test(js)) execute(d3);
    deadline=performance.now()+400;
    if(js) execute('"use strict";\n'+js);
    return {
      step(event) {
        deadline=performance.now()+220;
        execute("__step(JSON.parse("+JSON.stringify(JSON.stringify(event))+"))");
        vm.executePendingJobs();
        const result=vm.evalCode("__snapshot()");
        try {
          if(result.typeof!=="string") throw Error("invalid page");
          const value=result.toString();
          if(value.length>384*1024) throw Error("oversized page");
          return JSON.parse(value);
        } finally {result.dispose();}
      },
      close(){vm.dispose()}
    };
  } catch(error) {
    vm.dispose();
    throw error;
  }
}
