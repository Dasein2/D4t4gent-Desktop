import { orderedIndices } from "../../web/result-order.js";
import { TtlCache } from "../analysis/cache.js";
import { DEFAULT_ANALYSIS, type AnalysisOptions } from "../analysis/options.js";
import { AppError } from "../errors.js";
import type { ResultMeta, ResultStore } from "./store.js";

export type ResultSort = { index: number; direction: "asc" | "desc" };

export function resultSortLimit(options: AnalysisOptions) {
  return {
    maxRows: Math.min(options.maxLocalRows, DEFAULT_ANALYSIS.maxLocalRows),
    maxBytes: Math.min(options.maxLocalBytes, DEFAULT_ANALYSIS.maxLocalBytes),
  };
}

// Only immutable row positions are cached (at most 16 × 100k uint32s). Authorization,
// masking and the configured local limits are checked again for every page.
const orders = new TtlCache(120_000, 16);
let active = 0;

export async function savedOrder(store: ResultStore, meta: ResultMeta, sort: ResultSort, limits: ReturnType<typeof resultSortLimit>) {
  const column = meta.columns[sort.index];
  if (!column || !Number.isInteger(sort.index) || !["asc", "desc"].includes(sort.direction))
    throw new AppError("INVALID_INPUT", "请选择有效的排序列和方向。");
  if (meta.privacy?.masked_columns.includes(column.name))
    throw new AppError("INVALID_INPUT", "无法按已脱敏的字段排序。");
  if (meta.rowCount > limits.maxRows || meta.bytes > limits.maxBytes)
    throw new AppError("RESULT_ROW_LIMIT", "已保存的数据超过整份结果排序上限，请使用当前页排序或缩小查询范围。", limits);
  const key = JSON.stringify([store.directory, meta.sessionId, meta.id, meta.createdAt, sort.index, sort.direction]);
  return orders.get(key, async () => {
    if (active >= 2) throw new AppError("TASK_QUEUE_FULL", "正在排序的结果较多，请稍后重试。");
    active++;
    try {
      const values: unknown[] = [];
      for await (const row of store.iterateRows(meta.id)) {
        if (values.length >= meta.rowCount) throw new AppError("RESULT_FAILED", "结果行数已变化，请重新加载。");
        values.push(row[sort.index]);
      }
      if (values.length !== meta.rowCount) throw new AppError("RESULT_FAILED", "结果行数已变化，请重新加载。");
      return orderedIndices(values, sort.direction);
    } finally {
      active--;
    }
  });
}
