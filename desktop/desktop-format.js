import { format } from "sql-formatter";
// Load the formatter in a short-lived worker so a complex paste never blocks the grid.
self.onmessage = ({ data }) => {
  try {
    self.postMessage({
      text: format(data.sql, {
        language: data.postgres ? "postgresql" : "mysql",
        keywordCase: "upper",
        tabWidth: 2,
        linesBetweenQueries: 1,
      }),
    });
  } catch {
    self.postMessage({ error: "无法格式化该方言或不完整的语句，已保留原文。" });
  }
};
