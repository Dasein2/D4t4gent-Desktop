import type { TaskRecord } from "./runtime.js";

type Request = Pick<TaskRecord, "goal" | "original_goal" | "clarifications" | "context">;

/** No metric, filter or date may be discarded when deciding to reuse the previous answer. */
export function tableOnly(goal: string) {
  const text = goal.replace(/\s+/gu, "").replace(/[。！!，,？?.]+$/u, "");
  return /^(?:请|麻烦)?(?:帮我|给我|我要|我想要)?(?:继续|再|重新)?(?:给我|改用|改成|换成|换用|改为|换为|生成|做成|做|用|输出|展示)?(?:一?[张个份])?(?:普通|交互式?)?表格?(?:形式|展示|呈现|输出)?(?:一下|吧)?$/u.test(text);
}

export function tableRequest(task: Request) {
  if (task.context?.recovery === "verify") return;
  const text = [task.original_goal ?? task.goal, ...(task.clarifications ?? []).map(q => q.answer?.text)].join("\n")
    .replace(/```[\s\S]*?(?:```|$)|`[^`]*`/g, "").trim();
  if (/为什么|(?:如何|怎么)(?:使用|创建|制作|生成|导出|画)|解释一下|支持.{0,12}吗|what is|how (?:to|do I)/i.test(text)) return;
  if (/(?:不要|不想要|不用|无需|不需要|别)(?:以|用|给我|生成|输出|展示|做成)?(?:任何|普通|交互式?)?表格?|no tables?/i.test(text)) return;
  if (/(?:数据库|数据)表(?:结构|名|字段)|\b(?:create|alter|drop)\s+table\b/i.test(text)) return;
  if (/交互式?表格|\binteractive table\b/i.test(text)) return "interactive";
  if (tableOnly(text) || /表格(?:形式|展示|输出|呈现)|\b(?:as a|in a|give me a|show a|markdown) table\b/i.test(text)) return "plain";
  if (/(?:给我|我要|需要|做成|整理成|汇总成|列成|转成|输出|生成|展示|返回|改成|换成|做|创建|用|以|按|提供).{0,32}(?:表格|(?:明细|统计|汇总|对比|报)表(?!名|结构|字段))/.test(text)) return "plain";
  if (/(?:给我|我要|整理成|汇总成|列成|转成|做成|改成|换成|输出|生成|展示|做)(?:一?[张个份])?表(?=[，。！,!?？\s]|$)/.test(text)) return "plain";
}

/** Match a table with a body that the workbench Markdown renderer will actually display. */
export function hasMarkdownTable(answer: string) {
  const lines = answer.split("\n").map(line => line.trim());
  let fence = "";
  for (let i = 0; i + 2 < lines.length; i++) {
    const line = lines[i]!;
    if (fence) {
      if (line.startsWith(fence)) fence = "";
      continue;
    }
    const marker = /^(`{3,}|~{3,})/.exec(line);
    if (marker) { fence = marker[1]!; continue; }
    if (line.startsWith("|") && /[^|\s]/.test(line) && /^\|?[\s:-]*-[\s:|-]*$/.test(lines[i + 1]!) &&
        lines[i + 2]!.startsWith("|") && /[^|\s]/.test(lines[i + 2]!)) return true;
  }
  return false;
}
