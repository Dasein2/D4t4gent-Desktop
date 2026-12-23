import assert from "node:assert/strict";
import { it } from "node:test";
import { TaskContextInput } from "../src/agent/task-context.js";
import { liveGuidance, allowsInteractiveAnswer } from "../src/agent/interactive-answer.js";
import { requiresProgram } from "../src/agent/completion.js";

it("accepts a single explicit composer flag with ordinary context",()=>{
  assert.deepEqual(TaskContextInput.parse({visualization:{},target_scope:"sales"}),{visualization:{},target_scope:"sales"});
  assert.equal(TaskContextInput.parse({}).visualization,undefined);
  assert.equal(requiresProgram({goal:"本周收入",context:{visualization:{}}}),true);
});
for(const [field,value] of Object.entries({result_id:"res_12345678",charts:["pie"],kind:"line",allow_query:true,
  plan:{},revision:2,source:"result",program:"<box/>",dashboard:{},components:[],status:"confirmed",simulation:true})) {
  it("rejects client visualization parameter "+field,()=>{
    assert.throws(()=>TaskContextInput.parse({visualization:{[field]:value}}));
    assert.throws(()=>TaskContextInput.parse({[field]:value}));
  });
}
for(const goal of ["柱状图","饼图","看每日趋势","交互式明细表","按门店对比","做收入仪表盘","模拟涨价","组合图","帮我解读数据"]){
  it("keeps model autonomy for "+goal,()=>{
    assert.ok(allowsInteractiveAnswer({goal}));
    const guide=liveGuidance({goal});
    assert.match(guide,/d4-iui/);
    assert.doesNotMatch(guide,/presentation_publish|chart_create|confirmed plan/i);
    assert.equal(guide,liveGuidance({goal:"问题"}));
  });
}
