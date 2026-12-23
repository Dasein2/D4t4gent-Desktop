import assert from "node:assert/strict";
import { it } from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

function fixture(){
  const source=readFileSync("web/presentation/live/answer.js","utf8");
  const workers: Worker[]=[];
  const timers=new Map<Function,number>();
  class Worker{
    stopped=false;
    onmessage!: Function;
    onerror!: Function;
    constructor(url:string){
      assert.equal(url,"/presentation/interactive-worker.js");
      workers.push(this);
    }
    postMessage(){}
    terminate(){this.stopped=true;}
  }
  const guest=runInNewContext(source.slice(source.indexOf("class Guest"),source.indexOf("export class LiveAnswer"))+"\nnew Guest()",{
    Worker,setTimeout(fn:Function,ms:number){timers.set(fn,ms);return fn;},clearTimeout(fn:Function){timers.delete(fn);},
  });
  return {workers,timers,guest};
}
it("reuses the isolated worker while active, then terminates on idle and restarts cold",async()=>{
  const {guest,workers,timers}=fixture();
  for(let i=0;i<2;i++){
    const job=guest.run({});
    assert.equal(workers.length,1);
    workers[0]!.onmessage({data:{n:i}});
    assert.equal((await job).n,i);
  }
  assert.equal(timers.size,1);
  const [fn,ms]=[...timers][0]!;
  assert.equal(ms,15000);
  fn();
  assert.equal(workers[0]!.stopped,true);
  const next=guest.run({});
  assert.equal(workers.length,2);
  guest.stop();
  await assert.rejects(next,/unavailable/);
});
it("cancels a wedged program without affecting another answer",async()=>{
  const one=fixture(),two=fixture();
  const a=one.guest.run({}),b=two.guest.run({});
  [...one.timers.keys()][0]!();
  await assert.rejects(a);
  assert.equal(one.workers[0]!.stopped,true);
  two.workers[0]!.onmessage({data:{ok:true}});
  assert.equal((await b).ok,true);
  two.guest.stop();
});
