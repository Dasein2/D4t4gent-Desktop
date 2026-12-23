import { explainReview, type ReviewProblem } from "./review-recovery.js";
import { isAppError } from "../errors.js";

/** User-facing classification of why an analysis task ended without a clean answer. */
export type TaskErrorCategory = "evidence" | "scope" | "budget" | "model" | "source" | "interrupted" | "internal";

const viewIssues = {
  missing: "模型没有返回完整的交互程序。",
  result_id: "模型省略了结果编号，无法从已保存的数据中唯一确定绘图来源。",
  header: "图表的数据声明缺失或字段列表格式有误。",
  header_conflict: "模型给出了相互冲突的数据声明或多个图表程序，无法确定应使用哪一份。",
  unreviewed: "找不到图表指定的查询结果，请确认数据来源。",
  fields: "图表字段与已保存的结果不匹配，或缺少绘图需要的列。",
  state: "交互控件的名称或初始值不符合要求。",
  unsupported: "图表使用了不支持的组件、属性或操作。",
  complexity: "图表程序超过了大小或复杂度限制。",
  syntax: "模型返回的交互程序存在语法错误。",
  program: "模型返回的交互程序未通过格式校验。",
  binding: "图表的字段、数据范围或访问权限未通过核验。",
} as const;
export type ViewIssue = keyof typeof viewIssues;

/** Both user-facing diagnostics and provider feedback are closed vocabularies.
 * Parser messages can contain source text, field names and result identifiers. */
export function classifyViewError(error: unknown): ViewIssue {
  if (error instanceof SyntaxError) return "syntax";
  if (isAppError(error)) {
    if (error.details?.reason === "missing_result_id") return "result_id";
    if (error.details?.reason === "invalid_fields") return "fields";
    const issue = error.details?.view_issue;
    if (typeof issue === "string" && Object.hasOwn(viewIssues, issue)) return issue as ViewIssue;
  }
  return "program";
}

const repairHints: Record<ViewIssue, string> = {
  missing: "Return one complete d4-iui fenced block with a closing fence.",
  result_id: "Include the exact saved result ID before each JSON field list.",
  header: "Start the program inside the fence with one data declaration per reviewed result used. List unique exact fields as a JSON array.",
  header_conflict: "Use a d4-iui block. Put each data declaration exactly once inside it, in dataset order.",
  unreviewed: "Use an available result ID.",
  fields: "Use exact unique column names for each result and include at least one reviewed column in its projection.",
  state: "Use unique, short state names and finite scalar initial values.",
  unsupported: "Drop optional markup and styling. Return only plain Chart, Metric or DataTable tags. For heatmap use x, y, value for the two dimensions and one numeric field. Omit scripts, URLs, handlers and custom attributes.",
  complexity: "Simplify the program. Reduce nesting, repeated elements and code size.",
  syntax: "Correct the IUI expressions. Close each component and fence.",
  program: "Write a compact d4-iui fragment with only supported components.",
  binding: "Use exact fields from each reviewed result, including the plotted columns. Only use complete detail rows.",
};

export function viewRepairHint(issue: ViewIssue) {
  return repairHints[issue];
}

export interface TaskErrorInfo {
  code: string;
  /** Technical message, kept for the details panel and support. */
  message: string;
  review?: ReviewProblem;
  view_issue?: ViewIssue;
  category?: TaskErrorCategory;
  title?: string;
  hint?: string;
  retryable?: boolean;
}

type Entry = { category: TaskErrorCategory; title: string; hint: string; retryable: boolean };

const entry = (category: TaskErrorCategory, title: string, hint: string, retryable = true): Entry => ({ category, title, hint, retryable });

const TABLE: Record<string, Entry> = {
  COMPUTATION_INCOMPLETE: entry("evidence", "计算未完成", "缺少成功保存的计算结果。回答中的推算尚未核实，请基于已存数据重试计算。"),
  COMPUTATION_UNCITED: entry("evidence", "已保存结果，回答缺少对应依据", "请查看结果表或继续核对引用。"),
  VIEW_INCOMPLETE: entry("evidence", "图表未生成", "已保留正文和可用依据。可在聊天框说明要用哪份结果和哪些字段。"),
  TABLE_PARTIAL: entry("evidence", "部分表格未生成", "已保留可以确认来源的表格。请指定缺失表格对应的查询结果或字段。"),
  QUERY_INCOMPLETE: entry("source", "未取得查询结果", "请检查字段、筛选条件和数据范围。"),
  ANALYSIS_REVIEW_REQUIRED: entry("evidence", "答案里的数值引用没有通过核对", "这份答案尚未通过证据核对。请先查看原始依据，缺少必要数据时再按原口径重算。"),
  ANALYSIS_SCOPE_REQUIRED: entry("scope", "统计口径还没有确认", "这个问题有多种合理口径。请先回答追问，或在问题里写明口径后重试。"),
  CLARIFICATION_LIMIT_REACHED: entry("budget", "追问次数已用完", "请在新问题中补充还需要确认的口径。"),
  TASK_TIMEOUT: entry("budget", "分析超时", "分析超过了时间上限。可以缩小时间范围，或先看汇总再看明细。"),
  QUERY_TIMEOUT: entry("source", "源库查询超时", "查询在源库上执行太久。请缩小时间范围，或加上分区、时间过滤条件。"),
  QUERY_COST_EXCEEDED: entry("source", "查询成本过高", "预估扫描量超过上限。请缩小范围后重试。"),
  SESSION_UNAVAILABLE: entry("source", "数据库连接已失效", "请重新连接数据库后再提问。已保存的结果仍可查看。"),
  ASSET_ACCESS_REVOKED: entry("source", "共享资产已不可用", "请联系管理员确认资产状态和授权。已保存的结果仍可查看。", false),
  ASSET_CHANGED: entry("source", "共享资产配置已更新", "请恢复会话以使用最新连接配置。已保存的结果仍可查看。"),
  CONNECTION_FAILED: entry("source", "无法连接数据库", "请检查连接配置和网络后重试。"),
  MODEL_ERROR: entry("model", "模型服务返回错误", "模型接口暂时不可用或拒绝了请求。稍后重试，或在输入框下方换一个模型。"),
  MODEL_OUTPUT_TRUNCATED: entry("model", "回答被截断", "模型输出达到长度上限。请缩小问题范围，或换一个输出更长的模型。"),
  MODEL_NOT_CONFIGURED: entry("model", "尚未配置模型", "请先在模型管理里配置并选择一个可用模型。", false),
  TASK_INCOMPLETE: entry("model", "没有生成完整答案", "模型在给出最终答案前就停止了。已保留执行过程，可以直接重试。"),
  TASK_INTERRUPTED: entry("interrupted", "分析被中断", "执行过程被打断。可以重新发起分析。"),
  TASK_CANCELLED: entry("interrupted", "分析已取消", "你取消了这次分析。", false),
  SERVICE_RESTARTED: entry("interrupted", "服务重启，分析已结束", "服务重启时这次分析还没有完成，不会自动重放。可以在历史中查看已有内容并重新发起。"),
  CLARIFICATION_EXPIRED: entry("interrupted", "追问已过期", "等待回答超时，这次分析已结束。可以重新发起分析。"),
  SESSION_CLOSED: entry("interrupted", "会话已关闭", "会话关闭时这次分析还没有完成。", false),
  SESSION_EXPIRED: entry("interrupted", "会话已过期", "请新建会话后重新提问。", false),
};

const FALLBACK = entry("internal", "分析过程出现内部错误", "这不是你的操作问题。已保留执行过程，可以重试；如果反复出现，请把任务编号反馈给管理员。");

const PREFIXES: Array<[RegExp, Entry]> = [
  [/^SQL_/, entry("source", "SQL 没有通过检查", "生成的 SQL 被只读规则拦截，或存在语法、字段问题。可以换个说法重新提问，或指明要用的表和字段。")],
  [/^(RESULT|DATASET|WORKSPACE)_/, entry("source", "已保存的结果不可用", "引用的结果或数据集已过期或不存在。请重新发起查询。")],
  [/^(CHART|ARTIFACT|DIAGRAM)_/, entry("internal", "图表生成失败", "数据已经取得，只是图表没有画出来。可以改用表格查看，或换一种图表类型再试。")],
  [/^(SESSION|CONNECTION|SSH|RECONNECT)_/, entry("source", "数据库连接异常", "请检查连接后重试，必要时重新连接数据库。")],
];

/** Attach the category, a plain-language title and a next step to a raw task error. */
export function describeTaskError(error: TaskErrorInfo): TaskErrorInfo {
  if (error.code === "VIEW_INCOMPLETE" && error.view_issue && Object.hasOwn(viewIssues, error.view_issue)) {
    const reason = viewIssues[error.view_issue];
    const suggestion = error.view_issue === "result_id"
      ? "请在聊天框指明要使用的结果和字段。"
      : "已保留正文和可用依据。";
    return { ...error, ...TABLE.VIEW_INCOMPLETE!, hint: reason + suggestion, message: reason };
  }
  if (error.code === "MODEL_ERROR" && /\b400\b|bad request/i.test(error.message))
    return { code: error.code, message: error.message, ...entry("model", "模型拒绝了请求（400）", "可能与工具参数格式或上下文限制有关。可切换模型继续，已有结果仍可查看。") };
  const exact = Object.hasOwn(TABLE, error.code) ? TABLE[error.code] : undefined;
  const known = exact ?? PREFIXES.find(([pattern]) => pattern.test(error.code))?.[1] ?? FALLBACK;
  const review = error.code === "ANALYSIS_REVIEW_REQUIRED" && error.review;
  return { code: error.code, message: error.message, ...known, ...(review && { review, ...explainReview(review) }) };
}
