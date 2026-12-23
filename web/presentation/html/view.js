import { createPage } from "./frame.js";
import { validScalar } from "../../../src/presentation/live/protocol.ts";

// Replay the isolated script portion of a saved HTML block only. Saved figures
// go through the same IUI component as every other bound chart and table.
export function legacyPage(wrap, answer, block, index) {
  const {live,tables} = answer.current;
  const part = document.createElement("section");
  part.className = "web-tool";
  const hint = document.createElement("div");
  hint.className = "web-label";
  hint.textContent = block.pending ? "正在生成…" : tables.length ?
    (block.js ? "交互推演 · 推演结果仅供参考" : "补充说明") : "交互演示";
  part.append(hint);
  wrap.append(part);
  return createPage(part,block,answer.inputs,tables,{
    title:"交互内容 " + (index + 1), readonly:answer.readonly,
    current:() => ({inputs:answer.inputs,selected:answer.inputs.selected,defaults:live.states}),
    sync(values,changed) {
      let updated = false;
      for (const key of Object.values(block.inputs)) {
        const v = values?.[key];
        if (validScalar(v) && typeof v === typeof live.states[key] && v !== answer.inputs[key]) {
          answer.inputs[key] = v;
          updated = true;
        }
      }
      if (changed && updated) { answer.touched = true; answer.schedule(); }
    },
    error() {
      hint.textContent = "此段交互未能运行，正文和已核对的数据仍然可用。";
      if (answer.readonly) return;
      const retry = document.createElement("button");
      retry.type = "button";
      retry.textContent = "重新载入";
      retry.onclick = () => answer.enqueue({...answer.current,reset:true});
      part.append(retry);
    },
  });
}
