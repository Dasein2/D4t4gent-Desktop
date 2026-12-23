import assert from "node:assert/strict";
import { it } from "node:test";
import { readFileSync } from "node:fs";
const source=(name:string)=>readFileSync("web/"+name,"utf8");
const html=source("index.html");
it("keeps exactly one one-turn visualization toggle in the composer",()=>{
  assert.equal(html.match(/>可视化<\/button>/g)?.length,1);
  assert.match(html,/id="btnVisualPlan" aria-pressed="false"/);
  assert.doesNotMatch(html,/confirmVisualPlan|visual-plan\.js|answer-views\.js|charts\.js|可视化此结果|重新生成图表/);
  assert.match(source("composer-context.js"),/visualization: \{\}/);
});
for(const file of ["explore.js","workbench.js","business-report.js","answer-evidence.js","review-recovery.js","answer-surface.js","canvases.js"]){
  it("has no chart trigger in "+file,()=>{
    assert.doesNotMatch(source(file),/可视化|图表工作台|图表类型|调整图表|重新生成图表|visualizeResult|figure-fit|ensureEcharts|chart_create|presentation_publish|d4-time-plot|renderArtifactInto/);
  });
}
it("does not remount historical widgets through a command, report or canvas",()=>{
  assert.doesNotMatch(source("workbench.js"),/chart-dashboard|buildChartCard|diagram-actions|diagrams\.generate\(\{ kind, target/);
  assert.doesNotMatch(source("canvases.js"),/scenarioAmount|applyStyle|action:\s*["'](?:style|scenario|restyle)/);
  assert.match(source("presentation/index.js"),/!dataModel\?\.live/);
});
