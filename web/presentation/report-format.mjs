import { readFileSync } from "node:fs";
import { format } from "sql-formatter";

// Render only the authorized SQL already present in the report. The parent
// limits process lifetime and output. Never execute or replace saved SQL.
const { outputs } = JSON.parse(readFileSync("source.json", "utf8"));
const formatted = outputs.map(({ sql, shortened }) => {
  if (!sql || shortened) return null;
  const dialects = sql.includes("::") ? ["postgresql", "mysql"] : ["mysql", "postgresql"];
  for (const language of dialects) {
    try {
      const text = format(sql, { language, tabWidth: 2, linesBetweenQueries: 1 });
      return text.length <= 65536 ? text : null;
    } catch { /* A vendor-specific statement may require the other dialect. */ }
  }
  return null;
});
process.stdout.write(JSON.stringify(formatted));
