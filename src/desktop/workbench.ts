import type { Express, Request } from "express";
import { z } from "zod";
import type { AnalysisService } from "../agent/service.js";
import { analysisOptions } from "../analysis/options.js";
import type { AppConfig } from "../config.js";
import { quoteAnsi, quoteBacktick } from "../db/engines/base.js";
import type { ObjectDescription } from "../db/types.js";
import { AppError } from "../errors.js";

const identifier = z
  .string()
  .min(1)
  .max(512)
  .refine((value) => !value.includes("\0"));
export const tableFilter = z
  .object({
    column: identifier,
    join: z.enum(["AND", "OR"]).optional(),
    op: z.enum(["=", "<>", "<", ">", "<=", ">=", "contains", "starts", "null", "notNull"]),
    value: z.string().max(4096).default(""),
  })
  .strict();
const table = z
  .object({
    kind: z.literal("table"),
    schema: identifier,
    name: identifier,
    filters: z.array(tableFilter).max(12).default([]),
    sort: z
      .array(z.object({ column: identifier, direction: z.enum(["asc", "desc"]) }).strict())
      .max(6)
      .default([]),
    offset: z.number().int().min(0).max(100_000_000).default(0),
    limit: z.number().int().min(1).max(500).default(100),
    after: z
      .string()
      .regex(/^-?\d{1,64}$/)
      .optional(),
    refresh: z.boolean().default(false),
  })
  .strict();
const request = z.discriminatedUnion("kind", [
  table,
  z
    .object({
      kind: z.literal("query"),
      sql: z.string().trim().min(1).max(100_000),
      limit: z.number().int().min(1).max(2000).default(500),
    })
    .strict(),
]);

// The same literal must have one interpretation with or without MySQL NO_BACKSLASH_ESCAPES.
// Pattern wildcards are escaped separately. Never interpolate user-provided identifiers or operators.
function literal(value: string) {
  if (/[\\\u0000]/.test(value))
    throw new AppError("INVALID_INPUT", "筛选值含反斜杠或空字符，请在 SQL 编辑器中使用当前数据库的转义语法。");
  return "'" + value.replaceAll("'", "''") + "'";
}

export function tableStatement(input: z.infer<typeof table>, info: ObjectDescription, ansi: boolean, hidden: Set<string>) {
  const quote = ansi ? quoteAnsi : quoteBacktick;
  const byName = new Map(info.columns.map((c) => [c.name, c]));
  const allowed = (name: string) => byName.has(name) && !hidden.has(name.toLowerCase());
  const column = (name: string) => {
    if (!allowed(name)) throw new AppError("INVALID_INPUT", "所选字段不存在或已脱敏，请刷新表结构。");
    return quote(name);
  };
  const conditions = input.filters.map((f) => {
    const left = column(f.column);
    if (f.op === "null" || f.op === "notNull") return left + (f.op === "null" ? " IS NULL" : " IS NOT NULL");
    if (f.op === "contains" || f.op === "starts") {
      const pattern = (f.op === "contains" ? "%" : "") + f.value.replace(/[!_%]/g, "!$&") + "%";
      return (ansi ? "CAST(" + left + " AS TEXT)" : left) + " LIKE " + literal(pattern) + " ESCAPE '!'";
    }
    return left + " " + f.op + " " + literal(f.value);
  });
  // Each connector belongs to the following row. Keep SQL precedence (AND before OR).
  let where = conditions
    .map((sql, i) => (i === 0 ? "" : input.filters[i]?.join === "OR" ? "\n   OR " : "\n  AND ") + sql)
    .join("");
  const keys = info.primaryKey.filter(allowed);
  const stable = keys.length > 0 && keys.length === info.primaryKey.length;
  const order = [...input.sort];
  if (stable)
    for (const name of keys)
      if (!order.some((item) => item.column === name)) order.push({ column: name, direction: "asc" });
  const sort = order.map((s) => column(s.column) + (s.direction === "asc" ? " ASC" : " DESC"));
  // Seek only on an exact, single integer key. Other orders and direct jumps use OFFSET.
  const seek =
    stable &&
    order.length === 1 &&
    /^(?:tinyint|smallint|mediumint|bigint|int(?:eger|2|4|8)?)(?:\b|\()/i.test(byName.get(keys[0]!)!.type)
      ? keys[0]
      : undefined;
  if (input.after !== undefined) {
    if (!seek || !input.offset) throw new AppError("INVALID_INPUT", "分页位置已失效，请刷新表格。");
    // Seek must constrain every branch of an OR, including the first.
    const cursor = column(seek) + (order[0]!.direction === "asc" ? " > " : " < ") + literal(input.after);
    where = where ? "(" + where + ")\n  AND " + cursor : cursor;
  }
  const base =
    "SELECT * FROM " +
    quote(info.object.schema) +
    "." +
    quote(info.object.name) +
    (where ? "\nWHERE " + where : "") +
    (sort.length ? "\nORDER BY " + sort.join(", ") : "");
  const offset = input.offset && input.after === undefined ? " OFFSET " + input.offset : "";
  return {
    sql: base + "\nLIMIT " + (input.limit + 1) + offset,
    editorSql: base + "\nLIMIT " + input.limit + offset,
    stable,
    seek,
  };
}

export function installWorkbench(
  app: Express,
  service: AnalysisService,
  config: AppConfig,
  ownerOf: (req: Request) => string,
) {
  const hidden = new Set(analysisOptions(config).masking.map((r) => r.column.toLowerCase()));
  app.post("/v1/sessions/:id/desktop/read", async (req, res) => {
    const owner = ownerOf(req);
    const session = service.getSession(req.params.id, owner);
    const input = request.parse(req.body);
    const abort = new AbortController();
    const stop = () => abort.abort();
    res.once("close", stop);
    try {
      const db = session.db;
      const info = input.kind === "table" ? await db.describe(input.schema, input.name, input.refresh) : undefined;
      if (res.destroyed) return;
      const source =
        input.kind === "table" ? tableStatement(input, info!, db.engineProfile.quote === '"', hidden) : undefined;
      const sql = input.kind === "query" ? input.sql : source!.sql;
      const page = await db.readPage(sql, input.limit + (source ? 1 : 0), abort.signal);
      if (res.destroyed) return;
      if (service.getSession(req.params.id, owner) !== session)
        throw new AppError("SESSION_CLOSED", "查询期间连接已更换，请在当前会话重新执行。");
      const hasMore = page.rows.length > input.limit || page.truncated !== "none";
      if (page.rows.length > input.limit) page.rows.pop();
      const keyIndex = page.columns.findIndex((c) => c.name === source?.seek);
      const last = keyIndex >= 0 ? page.rows.at(-1)?.[keyIndex] : null;
      const cursor = last != null && /^-?\d{1,64}$/.test(String(last)) ? String(last) : undefined;
      res.json({
        ...page,
        hasMore,
        cursor,
        sql,
        editorSql: source?.editorSql,
        stable: source?.stable,
        info: info && {
          ...info,
          columns: info.columns.map((c) =>
            hidden.has(c.name.toLowerCase()) ? { ...c, masked: true, default: undefined } : c,
          ),
        },
      });
    } finally {
      res.off("close", stop);
    }
  });
}
