import type { TaskRecord } from "./runtime.js";
import type { ResultMeta } from "../results/store.js";
import { allowsInteractiveAnswer } from "./interactive-answer.js";
import { hasMarkdownTable, tableOnly, tableRequest } from "./table-request.js";
import type { LiveProgram } from "../presentation/live/protocol.js";

export const localTools = new Set(["result_transform", "result_compute", "execute_code"]);

export interface Deliveries {
  local: string[];
  input?: string;
  failed?: string;
  worker_reason?: string;
  queryFailed?: string;

}

// Use successful execution receipts and surviving session metadata, never model claims.
export function missingDelivery(task: TaskRecord, results: ResultMeta[], staged: LiveProgram | undefined, answer: string, goal = task.goal) {
  if (task.context?.recovery === "verify") return;
  const d = task.deliveries;
  const local = !/(?:不要|无需|不需要)本地计算/.test(goal) && /本地(?:进行|重新|执行)?(?:计算|汇总|求和|统计)|(?:训练|拟合|建立)(?:回归)?模型|回归建模|训练模型|用(?:已有|已存|已保存)结果计算|\bcompute locally\b/i.test(goal);
  const save = !/(?:不要|不需要|无需)保存/.test(goal) && /(?:计算|汇总).{0,12}保存|保存(?:计算结果|合计|汇总结果|结果)|save (?:the )?(?:result|sum)/i.test(goal);
  const saved = results.filter(m => !m.error && !m.upload && task.results.includes(m.id));
  const outputs = saved.filter(m => d?.local.includes(m.id));
  const required = local || d?.local.length ? outputs : saved.filter(m => m.taskId === task.id);
  if (d?.failed || ((local || save) && !required.length))
    return { code: "COMPUTATION_INCOMPLETE", message: d?.failed ?? "未找到本轮要求的已保存结果。" };
  if (task.context?.recovery === "recalculate" && !saved.some(m => m.taskId === task.id))
    return { code: "COMPUTATION_INCOMPLETE", message: "没有生成本轮要求的重算结果。" };
  if (d?.queryFailed && !saved.length)
    return { code: "QUERY_INCOMPLETE", message: d.queryFailed };
  if (staged?.web?.some(block => block.missingTables))
    return { code: "TABLE_PARTIAL", message: "有表格未能绑定到可用的查询结果。" };
  if (needsTable(task, answer) && !hasTable(staged))
    return { code: "VIEW_INCOMPLETE", message: "未生成可用的表格。" };
  if (!staged && requiresProgram(task) && !acceptsMarkdown(task, answer) && !acceptsMarkdownTable(task, answer))
    return { code: "VIEW_INCOMPLETE", message: "模型未生成可用的 Intelligent UI 视图，已保留正文和可用依据。" };
}

export function hasTable(live?: LiveProgram) {
  return live?.legacyTable || live?.web?.some(block => block.figures.some(f => f.kind === "table"));
}

function acceptsMarkdown(task: TaskRecord, answer: string) {
  return tableRequest(task) === "plain" && !requestedFigures(task).chart && !task.context?.visualization && task.analysis_plan?.delivery !== "chart"
    && hasMarkdownTable(answer);
}

export function needsTable(task: TaskRecord, answer: string) {
  return !!tableRequest(task) && !acceptsMarkdown(task, answer);
}

// A complete, presentation-only request. Extra words (a date, metric, filter,
// grouping, etc.) must go through the normal analysis path even when a chart is required.
export function isVisualChange(goal: string) {
  if (goal.length > 100) return false;
  if (tableOnly(goal)) return true;
  const text = goal.trim().replace(/[。！!，,？?.]+$/u, "");
  if (/^(?:please\s+)?(?:continue (?:the )?visuali[sz]ation|(?:switch|change)(?: it)? to (?:a )?(?:line|bar|pie|area|scatter) chart)$/i.test(text)) return true;
  const subject = text.replace(/\s+/gu, "")
    .replace(/(?:一下|吧)$/u, "")
    .replace(/^(?:请|麻烦)?(?:帮我|给我)?(?:继续|再|重新)?(?:改用|改成|换用|换成|改为|换为|生成|做成|画成|画(?!图$)|做|用)?(?:一?[个张种])?/u, "");
  return /^(?:可视化(?:分析)?|画图|绘图|图表|交互式图表|(?:普通|交互式?)?表格|仪表盘|看板|(?:饼|扇形|条形|柱状?|柱形|折线|曲线|环形|面积|热力|桑基|散点|箱线|雷达|漏斗|瀑布|直方)图)$/u.test(subject);
}

type Request = Pick<TaskRecord, "goal" | "context" | "analysis_plan" | "original_goal" | "clarifications">;

function description(task: Request) {
  return [task.original_goal ?? task.goal, ...(task.clarifications ?? []).map(q => q.answer?.text)].join("\n")
    .replace(/`{3}[\s\S]*?(?:`{3}|$)|`[^`]*`/g, "");
}

const charts = [
  ["line", /(?:折线|曲线|趋势)图|\bline chart\b/i],
  ["bar", /(?:柱状?|柱形|条形)图|\b(?:bar|column) chart\b/i],
  ["area", /面积图|\barea chart\b/i],
  ["pie", /(?:饼|扇形)图|\bpie chart\b/i],
  ["donut", /环形图|\bdonut chart\b/i],
  ["scatter", /散点图|\bscatter plot\b/i],
  ["heatmap", /热[力度]图|\bheat[ -]?map\b/i],
  ["funnel", /漏斗图|\bfunnel chart\b/i],
  ["other", /(?:桑基|箱线|雷达|瀑布|直方)图/],
] as const;

// A question about a chart is not a request for one. Keep separate clauses so
// "为什么下降，请画折线图" does not lose its second, actionable part.
export function requestedFigures(task: Request) {
  const source = description(task);
  const text = source.replace(/(?:不要|不需要|无需|不用|别)(?:画|生成|给我|用|展示)?(?:饼|扇形|柱状?|柱形|条形|折线|曲线|趋势|面积|环形|散点|热力|漏斗)图/g, "")
    .split(/[，。,；;？！?!\n]|(?:并且|同时|并)(?=请|帮|给|画|绘制|生成|用|展示|做)/)
    .filter(part => !/(?:如何|怎么)(?:使用|创建|制作|生成|保存|导出|绘制|画)|解释一下|支持.{0,12}吗|what is|how (?:to|do I)/i.test(part)
      && (!/为什么/.test(part) || /(?:请|帮我|给我|画|绘制|生成)/.test(part)))
    .join(" ");
  const noTable = /(?:不要|不需要|无需|不用|别)(?:任何|生成|给我|用|展示)?(?:普通|交互式?)?表格?|\bno tables?\b/i.test(source);
  const table = !noTable && /(?:^|给我?|我要|整理成|生成|创建|提供|附(?:上|带)?|展示|输出|返回|换成|改成|做成|并|和|及|用|与|\s)(?:一?[张个份])?(?:普通|交互式?)?表格|表格(?:形式|展示|呈现)|\b(?:as a|in a|show a|interactive|markdown|and a) table\b/i.test(text);
  const named = charts.filter(([, pattern]) => pattern.test(text));
  const chart = named.length > 1 ? "other" : named[0]?.[0] ??
    (/(?:绘制|画)(?:一?[张个幅])?图|(?:做|生成|展示|需要|给我|创建|换成|改成).{0,35}图表|^图表$|\b(?:draw|plot|show) (?:a )?chart\b/i.test(text) ? "any" : undefined);
  return { chart, table, noTable };
}

export function acceptsMarkdownTable(task: Request, answer: string) {
  const { table, chart } = requestedFigures(task);
  if (!table || chart || task.context?.visualization || task.analysis_plan?.delivery === "chart" ||
      /交互|interactive/i.test(description(task))) return false;
  const plain = answer.replace(/(?:`{3}|~{3})[\s\S]*?(?:`{3}|~{3}|$)/g, "");
  return /^\s*\|[^\n]+\|[ \t]*\r?\n[ \t]*\|[ :|-]*-[ :|-]*\|[ \t]*\r?\n[ \t]*\|[^\n]*[^\s|][^\n]*\|/m.test(plain);
}

export function requiresProgram(task: Request) {
  if (!allowsInteractiveAnswer(task)) return false;
  if (task.context?.visualization || task.analysis_plan?.delivery === "chart") return true;
  const { chart, table } = requestedFigures(task);
  if (chart || table || tableRequest(task)) return true;
  const text = description(task);
  if (/为什么|如何(?:使用|创建|制作|保存|画)|怎么(?:使用|创建|制作|保存|画)|解释一下|支持.{0,12}吗|what is|how (?:to|do I)/i.test(text)) return false;
  if (isVisualChange(text) || /^(?:请|帮我)?继续(?:可视化|画图|绘图)/.test(text.trim())) return true;
  return /仪表[板盘]|联动看板|交互(?:式)?(?:视图|图表|表格|分析|看板)|可交互|(?:做|画|绘制|生成|创建|给我|制作|需要|展示|想要|搭建|增加).{0,40}(?:画布|看板|图表|可视化)|\b(?:dashboard|interactive (?:view|chart|table|canvas))\b/i.test(text);
}
