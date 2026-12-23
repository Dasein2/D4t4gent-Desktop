// Recognise SQL fences only. Ordinary prose and its important caveats always stay visible.
const sqlLanguages = new Set(["sql", "mysql", "postgres", "postgresql", "sqlite", "doris", "starrocks", "hive", "spark"]);
export function splitAnswerEvidence(source) {
  const lines = String(source || "").replace(/\r\n?/g, "\n").split("\n");
  const prose = [], sql = [], copy = [];
  for (let i = 0; i < lines.length; i++) {
    const open = /^ {0,3}(`{3,}|~{3,})([^`~]*)$/.exec(lines[i]);
    if (!open) { prose.push(lines[i]); copy.push(lines[i]); continue; }
    const block = [lines[i]], code = [], lang = open[2].trim().toLowerCase().split(/\s+/)[0];
    const close = new RegExp("^ {0,3}" + open[1][0] + "{" + open[1].length + ",}\\s*$");
    for (i++; i < lines.length; i++) {
      block.push(lines[i]);
      if (close.test(lines[i])) break;
      code.push(lines[i]);
    }
    const isSql = sqlLanguages.has(lang) || (!lang && /^\s*(select|with|show|describe|desc|explain)\b/i.test(code.join("\n")));
    // Retired widgets in old transcripts are never rendered or copied.
    if (!["d4t4-view","d4-iui","iui", "d4-ui", "d4-html", "d4t4-ui", "intelligent-ui"].includes(lang)) {
      const content = block.join("\n");
      (isSql ? sql : prose).push(content);
      copy.push(content);
    }
  }
  return { answer: prose.join("\n").trim(), sql, copy: copy.join("\n").trim() };
}

export function partialAnswerLabel(error) {
  if (error?.code === "VIEW_INCOMPLETE" || error?.code === "TABLE_PARTIAL") return "";
  if (error?.code !== "ANALYSIS_REVIEW_REQUIRED") return "未完成的分析 · 以下内容可能不完整";
  const review = error.review;
  if (review?.conflict) return "正文数值与引用的单元格不符";
  if (review?.kind === "no_review") return "草稿 · 缺少最终复核记录";
  if (review?.extra_count) return "草稿 · " + review.extra_count + " 处引用未列入最终复核记录";
  if (review?.missing?.length) return "草稿 · 正文缺少 " + review.missing.length + " 处引用标记";
  return "草稿 · 引用待核对";
}

/** No model HTML is trusted; renderMarkdown must escape its inputs. Original text remains copyable. */
export function renderAnswer(node, source, { renderMarkdown, status = "succeeded", saveSql, error }) {
  node.answerSource = source;
  const parts = splitAnswerEvidence(source);
  node.replaceChildren();
  node.className = "text final";
  const partial = status !== "succeeded" && partialAnswerLabel(error);
  if (partial) {
    const label = document.createElement("p"); label.className = "answer-partial";
    label.textContent = partial; node.append(label);
  }
  if (parts.answer) {
    const prose = document.createElement("div"); prose.className = "answer-prose";
    prose.innerHTML = renderMarkdown(parts.answer);
    // Preserve the opening paragraph marker independently of the answer's typography.
    const lead = prose.querySelector("p");
    if (lead) lead.classList.add("answer-lead");
    node.append(prose);
  }
  const skip = document.createElement("button");
  skip.type = "button";
  skip.className = "skip-compose";
  skip.textContent = "跳到追问";
  skip.onclick = () => document.getElementById("goal").focus();
  node.append(skip);
  if (parts.sql.length) {
    const details = document.createElement("details"); details.className = "answer-sql";
    const summary = document.createElement("summary"); summary.textContent = "查看 SQL 依据";
    const content = document.createElement("div"); content.innerHTML = renderMarkdown(parts.sql.join("\n\n"));
    details.append(summary, content);
    if (saveSql) for (const fence of parts.sql) {
      const lines = fence.split("\n");
      const opening = lines.shift().trimStart().match(/^(`{3,}|~{3,})/)[0];
      if (new RegExp("^ {0,3}" + opening[0] + "{" + opening.length + ",}\\s*$").test(lines.at(-1))) lines.pop();
      const sql = lines.join("\n").trim();
      if (sql) details.append(saveSqlButton(() => saveSql(sql)));
    }
    node.append(details);
  }
  return node;
}

function saveSqlButton(action) {
  const button = document.createElement("button"); button.type = "button"; button.className = "ghost";
  button.textContent = "保存到 SQL 库"; button.onclick = action;
  return button;
}

// Only presentation text is localized. Keep source keys intact for SQL, downloads and evidence.
const hasChinese = text => typeof text === "string" && /\p{Script=Han}/u.test(text);
const commonFields = new Map(Object.entries({
  status: "状态", type: "类型", category: "类别", audit: "审核", nsfw: "敏感内容标记",
  n: "数量", cnt: "数量", count: "数量", row_count: "行数", total: "合计", pct: "百分比",
  percent: "百分比", percentage: "百分比", share: "占比", ratio: "比率", rate: "比率",
  src: "来源", source: "来源", source_table: "来源表", table_name: "表名", field: "字段",
  name: "名称", title: "标题", value: "值", id: "标识", user_id: "用户 ID", user_count: "用户数",
  date: "日期", day: "日期", week: "周", month: "月份", year: "年份", time: "时间",
  created_at: "创建时间", updated_at: "更新时间", add_time: "添加时间", update_time: "更新时间",
  start_time: "开始时间", end_time: "结束时间", first_seen: "首次出现时间", last_seen: "最后出现时间",
  amount: "金额", revenue: "营收", sales: "销售", order_count: "订单数", quantity: "数量",
  region: "地区", country: "国家或地区", city: "城市", channel: "渠道", platform: "平台",
  min: "最小值", max: "最大值", avg: "平均值", sum: "合计", median: "中位数",
}));

export function resultColumnLabel(column, viewFields) {
  const name = String(column.name ?? "");
  const label = [column.displayName, viewFields?.get(name), column.comment].find(hasChinese);
  if (label) return label.trim();
  if (hasChinese(name)) return name;
  const key = name.toLowerCase();
  if (commonFields.has(key)) return commonFields.get(key);
  const match = /^(min|max|avg|sum|count)_(.+)$/i.exec(name);
  if (match) return (commonFields.get(match[2].toLowerCase()) || match[2]) + " " + commonFields.get(match[1].toLowerCase());
  return column.displayName?.trim() || name;
}

// Translate known parts of legacy labels only. Never infer business meanings from values.
function legacyTitle(label) {
  if (!label) return;
  const recent = /^recent (.+) rows$/i.exec(label);
  if (recent) return "近期 " + recent[1] + " 记录";
  const parts = label.toLowerCase().split(/ (?:by|per) /);
  const metric = parts[0].replace(/^(daily|weekly|monthly|yearly) /, "");
  const frequency = { daily: "每日", weekly: "每周", monthly: "每月", yearly: "每年" };
  const period = metric === parts[0] ? "" : frequency[parts[0].split(" ")[0]];
  const subject = /^(data )?(recency|freshness)$/.test(metric) ? "数据时效"
    : commonFields.get(metric.replaceAll(" ", "_"));
  if (!subject || parts.length > 2) return;
  if (parts.length === 1) return period + subject;
  const dimension = parts[1] === "candidate table" ? "候选表" : parts[1] === "table" ? "表"
    : commonFields.get(parts[1].replaceAll(" ", "_"));
  if (dimension) return "各" + dimension + "的" + period + subject;
}

export function resultTitle(result, viewTitle, viewFields) {
  const label = result.label?.trim();
  if (result.upload) return label || result.upload.filename;
  const title = [label, viewTitle, result.business?.metric?.label].find(hasChinese);
  if (title) return title.trim();
  const fields = (result.columns ?? []).slice(0, 3).map(c => resultColumnLabel(c, viewFields));
  const keys = (result.columns ?? []).map(c => String(c.name).toLowerCase());
  if (keys.length === 3 && /^(n|cnt|count|row_count)$/.test(keys[1]) && /^(pct|percent|percentage|share)$/.test(keys[2]))
    return fields[0] + "分布";
  const subject = [label, viewTitle, result.business?.metric?.label].find(value =>
    value && !/^local sql on res_|^res_[a-z0-9]+$/i.test(value));
  const translated = legacyTitle(subject);
  if (translated) return translated;
  if (subject && (!fields.some(hasChinese) || fields.length < 2)) return "查询结果 · " + subject;
  if (fields.length && fields.some(hasChinese)) return fields.join("、");
  return fields.length ? "查询结果 · " + fields.join("、") : "查询结果";
}

/** Use the same display name in the answer, evidence list and command palette. */
export function resultCatalog(results, turns, viewLabels = new Map(), viewFields = new Map()) {
  const byTask = new Map(turns.map(({ id, goal }, index) => [id, "第 " + (index + 1) + " 问 · " + goal.trim().replace(/\s+/g, " ").slice(0, 60)]));
  const groups = new Map(), names = new Map();
  for (const result of results) {
    const group = byTask.get(result.taskId) || "其他查询";
    if (!groups.has(group)) groups.set(group, []);
    const list = groups.get(group);
    const fields = viewFields.get(result.taskId)?.get(result.id);
    const name = resultTitle(result, viewLabels.get(result.taskId)?.get(result.id), fields);
    list.push(result);
    names.set(result.id, { group, name: list.length + " · " + name, fields, uploaded: Boolean(result.upload) });
  }
  return { groups, names };
}

/** Promote existing results only. A completed answer can reuse an older turn's table.
 * Neither a large row count nor being the last SQL statement proves it is final. */
export function organizeResults(results, turns, snapshots = [], viewLabels = new Map()) {
  const pinned = new Map(), mentions = new Map(), tasks = new Map();
  const ranked = new Map();
  for (const snapshot of snapshots) {
    const names = pinned.get(snapshot.result_id) ?? [];
    names.push(snapshot.name);
    pinned.set(snapshot.result_id, names);
  }
  for (const m of results) {
    if (!m.taskId || m.error || m.upload) continue;
    const list = tasks.get(m.taskId) ?? [];
    list.push(m);
    tasks.set(m.taskId, list);
  }
  turns.forEach((turn, index) => {
    if (turn.status !== "succeeded") return;
    const mark = (id, reason) => {
      mentions.set(id, reason);
      ranked.set(id, index + 1);
    };
    const ids = new Set(String(turn.answer ?? "").match(/\bres_[a-z0-9]{8,40}\b/g));
    for (const id of viewLabels.get(turn.id)?.keys() ?? []) ids.add(id);
    for (const id of ids) mark(id, "回答引用");
    // Older answers can have approved evidence without displaying cell IDs.
    if (!ids.size && turn.analysis_review?.status === "supported") {
      for (const ref of turn.analysis_review.refs ?? []) {
        const id = ref.split("#")[0];
        if (!id.startsWith("res_")) continue;
        ids.add(id);
        mark(id, "已核对依据");
      }
    }
    if (!ids.size) {
      const rows = tasks.get(turn.id);
      if (rows?.length === 1) mark(rows[0].id, "本问唯一结果");
    }
  });
  const final = [], intermediate = [], uploads = [];
  for (const result of results) {
    if (result.upload) uploads.push(result);
    else if (!result.error && (pinned.has(result.id) || mentions.has(result.id))) final.push(result);
    else intermediate.push(result);
  }
  final.reverse().sort((a,b) => (ranked.get(b.id) ?? 0) - (ranked.get(a.id) ?? 0));
  return { final, intermediate, uploads, mentions, ranked, pinned };
}

export function labelEvidence(root, names) {
  for (const row of root.querySelectorAll(".evidence-result[data-result-id]")) {
    const entry = names.get(row.dataset.resultId);
    if (!entry) continue;
    const caption = row.querySelector(".evidence-result-name");
    caption.textContent = entry.name;
    caption.title = entry.group + " · " + entry.name;
    // A later turn may cite a table imported by an earlier turn.
    if (entry.uploaded) row.querySelector(".save-result-sql")?.remove();
    for (const button of row.querySelectorAll("button")) {
      button.setAttribute("aria-label", button.textContent + " · " + entry.name);
    }
  }
}

export function attachResultEvidence(host, resultIds, openResult, { glossaryHits, saveResult, plan, review, files, download, attachments } = {}) {
  if (files?.length && download && !host.querySelector(".calculation-files")) {
    const group = document.createElement("div"); group.className = "calculation-files evidence-results";
    for (const file of files) {
      const button = document.createElement("button"); button.type = "button"; button.className = "evidence-action";
      const label = (file.synthetic ? "下载模拟结果 · " : "下载计算结果 · ") + file.filename;
      button.textContent = label;
      button.onclick = async () => {
        button.disabled = true;
        try { await download(file); button.textContent = label; }
        catch { button.textContent = "下载失败，请检查会话授权后重试 · " + file.filename; }
        finally { button.disabled = false; }
      };
      group.append(button);
    }
    host.append(group);
  }
  if ((!resultIds?.length && !glossaryHits?.length && !plan) || host.querySelector(".task-result-evidence")) return;
  const details = document.createElement("details"); details.className = "task-result-evidence";
  const summary = document.createElement("summary");
  summary.textContent = plan ? "查看分析口径与依据" : "查看数据依据 · " + new Set(resultIds ?? []).size + " 份结果";
  details.append(summary);
  if (plan) {
    const scope = document.createElement("p");
    scope.textContent = plan.scope_status === "ready"
      ? [plan.metric, plan.population, plan.window, plan.baseline && "基线 " + plan.baseline, plan.grain].filter(Boolean).join(" · ")
      : "统计口径待确认。";
    details.append(scope);
  }
  for (const limitation of review?.limitations ?? []) {
    const line = document.createElement("p");
    line.textContent = "结论限制 · " + limitation;
    details.append(line);
  }
  if (resultIds?.length) {
    const note = document.createElement("p"); note.textContent = "可查看已保存的数据和来源详情，包括上传文件或实际执行的 SQL。";
    details.append(note);
  }
  for (const hit of glossaryHits ?? []) {
    const line = document.createElement("p"); line.className = "glossary-hit";
    line.textContent = `命中术语：${hit.matched} → ${hit.definition}${hit.expression ? " · " + hit.expression : ""}`;
    details.append(line);
  }
  const list = document.createElement("div"); list.className = "evidence-results";
  const uploaded = new Set(attachments?.flatMap(file => file.results ?? []));
  [...new Set(resultIds ?? [])].forEach((id, index) => {
    const row = document.createElement("div"); row.className = "evidence-result";
    row.setAttribute("data-result-id", id);
    const name = document.createElement("span"); name.className = "evidence-result-name"; name.textContent = "结果 " + (index + 1); name.title = id;
    const open = document.createElement("button"); open.type = "button"; open.className = "evidence-action"; open.textContent = "查看数据";
    open.setAttribute("aria-label", "查看结果 " + (index + 1) + " 的数据"); open.onclick = () => openResult(id);
    row.append(name, open);
    if (saveResult && !uploaded.has(id)) {
      const save = saveSqlButton(() => saveResult(id)); save.className = "evidence-action save-result-sql";
      save.setAttribute("aria-label", "保存结果 " + (index + 1) + " 的 SQL 到 SQL 库"); row.append(save);
    }
    list.append(row);
  });
  if (list.children.length) details.append(list);
  host.append(details);
}
