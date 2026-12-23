import { decimal } from "./trend-model.js";

const grandTotal = /^(?:grand[ _-]?total|total|合计|总计|汇总|全部合计|总合计)$/i;
const subtotal = /^(?:sub[ _-]?total|小计)$|(?:\s|[-_])(?:sub[ _-]?total|小计|合计|汇总)$|小计$/i;

export function isTotalLabel(v: unknown) {
  return typeof v === "string" && (grandTotal.test(v.trim()) || subtotal.test(v.trim()));
}

export function exactAmount(value: unknown) {
  let d: ReturnType<typeof decimal>;
  try { d = decimal(value); }
  catch { throw Error("需要非空的精确数值，最多保留 18 位小数。"); }
  return d.digits * 10n ** BigInt(18 - d.places);
}

export function preciseText(amount: bigint) {
  const abs = (amount < 0n ? -amount : amount).toString().padStart(19, "0");
  return (amount < 0n ? "-" : "") + abs.slice(0, -18) + ("." + abs.slice(-18)).replace(/0+$/, "").replace(/\.$/, "");
}

/** Never infer a total from magnitude. Only a single explicitly labeled trailing total
 * can be removed, and only if every plotted measure reconciles at stored precision. */
export function detailCount(rows: readonly (readonly unknown[])[], category: number, measures: readonly number[]) {
  const first = rows.findIndex(row => row.some(isTotalLabel));
  if (first === -1) return rows.length;
  const last = rows[first]!;
  if (!first || first !== rows.length - 1 || !grandTotal.test(String(last[category]).trim())
      || last.some((v,i) => i !== category && isTotalLabel(v))
      || !measures.length || new Set(rows.slice(0, first).map(r => r[category])).size !== first)
    throw Error("存在小计、隐藏的汇总维度或混合粒度。请仅保留同一粒度的明细行。");
  for (const col of measures) {
    const diff = exactAmount(last[col]) - rows.slice(0, first).reduce((sum, r) => sum + exactAmount(r[col]), 0n);
    if (diff !== 0n)
      throw Error("末行合计与明细之和相差 " + preciseText(diff < 0n ? -diff : diff) + "，请检查重复行、缺失分类和精度。");
  }
  return first;
}

export class DuplicateCategory extends Error {}

/** Structural check shared by saved charts and field recommendations. A successful check
 * cannot prove that the categories are disjoint: the metric definition still matters. */
export function composition(rows: readonly (readonly unknown[])[], category: number, measure: number) {
  if (category === measure || category < 0 || measure < 0) throw Error("请选择不同的分类和数值字段。");
  const count = detailCount(rows, category, [measure]);
  if (count > 20) throw Error("饼图和环形图最多展示 20 类。请先明确合并其余类别，或改用排名图。");
  const labels = new Set<string>();
  let total = 0n;
  for (let i = 0; i < count; i++) {
    const row = rows[i]!;
    const label = String(row[category] ?? "").trim();
    if (!label) throw Error("请先为缺失分类指定名称。");
    if (labels.has(label)) throw new DuplicateCategory("请按唯一类别汇总，重复类别无法计算构成。");
    labels.add(label);
    const value = exactAmount(row[measure]);
    if (value < 0n) throw Error("饼图和环形图不能包含负值，可改用条形图。");
    total += value;
  }
  if (total === 0n) throw Error("分母为零，无法计算占比。");
  return { count, total };
}
