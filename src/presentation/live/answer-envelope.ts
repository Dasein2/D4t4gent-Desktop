import type { ViewIssue } from "../../agent/task-errors.js";
import { AppError } from "../../errors.js";
import { WEB_RESULT_LIMIT } from "./protocol.js";

export const SOURCE_LIMIT = 12_288;
export const WEB_LIMIT = 96 * 1024;
export interface WebSource { source: string; at: number; closed: boolean; iui?: boolean }

/** Used for both envelope recovery and compilation. Recognition grants no access.
 * The compiler still requires a reviewed ID and the binder checks the actual fields. */
export function readHeader(source: string) {
  const header = /^data\s+(?:(res_[a-z0-9]{8,32})\s+)?(\[[^\n]*\])(?:\s*;)?[ \t]*(?:\r?\n|$)/i.exec(source);
  if (!header) return;
  const invalid = () => new AppError("INVALID_INPUT", "Invalid data declaration", { view_issue: "header" });
  let fields: unknown;
  try { fields = JSON.parse(header[2]!); } catch { throw invalid(); }
  if (!Array.isArray(fields) || !fields.length || fields.length > 12 || new Set(fields).size !== fields.length ||
      !fields.every(f => typeof f === "string" && f.length && f.length <= 256 && !/[\u0000-\u001f\u007f]/.test(f))) throw invalid();
  let rest = source.slice(header[0].length).trim();
  // A standalone preview never supplies values. Only authorized result rows are bound.
  const echo = /^(\[\s*\[[^\n]*\]\s*\])[ \t]*;?[ \t]*\r?\n/.exec(rest);
  if (echo) {
    let rows: unknown;
    try { rows = JSON.parse(echo[1]!); } catch { throw invalid(); }
    if (!Array.isArray(rows) || !rows.every(row => Array.isArray(row) && row.length === fields.length &&
        row.every(v => v === null || ["string","boolean","number"].includes(typeof v)))) throw invalid();
    rest = rest.slice(echo[0].length).trim();
  }
  return { id: header[1], fields: fields as string[], rest };
}

/** Canonical declaration lines in dataset order. No JSX, echo rows or inferred IDs. */
export function liveHeaderLines(source: string): string[] {
  const lines: string[] = [];
  if (Buffer.byteLength(source) > SOURCE_LIMIT) return lines;
  try {
    source = source.trim();
    for (;;) {
      const header = readHeader(source);
      if (!header) return /^data\b/i.test(source) ? [] : lines;
      if (lines.length === WEB_RESULT_LIMIT) return [];
      lines.push("data " + (header.id ? header.id + " " : "") + JSON.stringify(header.fields));
      source = header.rest;
    }
  } catch { return []; }
}

const names = ["d4-iui", "iui", "d4-ui", "d4t4-ui", "intelligent-ui", "d4-html", "d4-ui html"];
const protocol = /^[ \t]*(?:\[\[findings\]\]|(?:~{3,}|\x60{3,})[ \t]*(?:d4-iui|iui|d4-html|d4-ui|d4t4-ui|intelligent-ui)\b[^\n]*)/im;
const declaration = /^[ \t]*data[ \t]+(?:res_|\[)/im;

/** Stop before the first potential protocol line, including a split opening marker.
 * A held prefix does not prevent previews from parsing the complete stream buffer. */
export function livePrefixLength(text: string) {
  const head = Math.min(protocol.exec(text)?.index ?? text.length, declaration.exec(text)?.index ?? text.length);
  if (head < text.length) return head;
  const start = text.lastIndexOf("\n") + 1;
  const line = text.slice(start).trimStart().toLowerCase();
  const possible = /^(?:\x60+|~+)(.*)/.exec(line);
  if (possible && names.some(lang => lang.startsWith(possible[1]!.trim()))) return start;
  if (line && ("[[findings]]".startsWith(line) || "data".startsWith(line) || /^data[ \t]+(?:r|re|res)?$/.test(line))) return start;
  return text.length;
}

interface LiveAnswer {
  prose: string;
  web?: WebSource[];
  prefix?: string;
  source?: string;
  closed?: boolean;
  issue?: ViewIssue;
}

/** Capture only explicitly marked top-level widgets. Code examples remain ordinary Markdown.
 * Every offset refers to the stripped text. No hidden markup ever enters citation matching. */
function splitWeb(lines: string[]): LiveAnswer | undefined {
  const blocks: WebSource[] = [];
  let prose = "", marker = "", active = false, iui = false, mixed = false, bad = false;
  let chunk: string[] = [];
  const flush = () => {
    const text = chunk.join("\n").trim();
    if (text) prose += (prose ? "\n\n" : "") + text;
    chunk = [];
  };
  for (const line of lines) {
    const part = /^[ \t]*(\x60{3,}|~{3,})[ \t]*(.*)$/.exec(line);
    if (marker) {
      const closed = part?.[1]!.startsWith(marker) && !part[2]!.trim();
      if (!active) chunk.push(line);
      else if (!closed) chunk.push(line);
      else {
        blocks.push({ ...(iui && { iui: true }), at: prose.length, source: chunk.join("\n").trim(), closed: true });
        chunk = [];
      }
      if (closed) { marker = ""; active = false; }
      continue;
    }
    if (part) {
      marker = part[1]!;
      const lang = part[2]!.trim().toLowerCase();
      if (/^(?:d4-iui\b|iui\b|d4-html\b|d4-ui\s+html\b)/.test(lang)) {
        flush();
        iui = lang === "d4-iui" || lang === "iui";
        bad ||= !/^(?:d4-iui|iui|d4-html|d4-ui\s+html)$/.test(lang);
        active = true;
        continue;
      }
      if (names.includes(lang)) mixed = true;
    }
    chunk.push(line);
  }
  if (active) blocks.push({ ...(iui && { iui: true }), at: prose.length, source: chunk.join("\n").trim(), closed: false });
  else flush();
  if (!blocks.length) return;
  if (mixed || blocks.some(b => !!b.iui !== !!blocks[0]?.iui) || declaration.test(prose)) return { prose: splitLegacy(prose).prose, issue: "header_conflict" };
  if (blocks.length > 6 || Buffer.byteLength(textOf(blocks)) > WEB_LIMIT) return { prose, issue: "complexity" };
  if (bad) return { prose, issue: "header" };
  const first = blocks[0]!;
  return { prose, prefix: prose.slice(0, first.at), web: blocks, source: first.source,
    closed: blocks.every(b => b.closed && b.source) };
}

function textOf(blocks: WebSource[]) {
  return blocks.map(block => block.source).join("\n");
}

/** A provider sometimes omits the fence altogether. Never publish raw JSX or
 * count refs inside it. Preserve any explanation following the final tag. */
function hideUnfencedProgram(lines: string[], start: number) {
  const first = lines.findIndex((line, i) => i >= start && line.trim());
  if (first < 0 || !/^\s*(?:(?:const|let|var|function)\s|(?:return\s*\(?\s*)?<\w)/.test(lines[first]!)) return;
  const last = lines.findLastIndex(line => /^(?:<\/?[a-zA-Z]|\/>)/.test(line.trimStart()) && />(?:\s*\))?;?$/.test(line.trimEnd()));
  if (last >= first) lines.splice(first, last - first + 1);
}

/** Read top-level protocol lines only. An ordinary Markdown fence is opaque.
 * In particular, never count an echoed data declaration as a prose citation. */
export function splitLiveAnswer(text: string): LiveAnswer {
  if (/^[ \t]*(?:\x60{3,}|~{3,})[ \t]*(?:d4-iui\b|iui\b|d4-html\b|d4-ui\s+html\b)/im.test(text)) {
    const web = splitWeb(text.split(/\r?\n/));
    if (web) return web;
  }
  return splitLegacy(text);
}

function splitLegacy(text: string): LiveAnswer {
  const hasProtocol = protocol.test(text);
  if (!hasProtocol && !declaration.test(text)) return { prose: text };
  const lines = text.split(/\r?\n/);
  const before: string[] = [], after: string[] = [], body: string[] = [];
  const leading: string[] = [], trailing: string[] = [];
  let marker = "", live = false, programs = 0, separated = false, tailText = false, afterHeader = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const prose = programs ? after : before;
    const fence = /^[ \t]{0,3}(\x60{3,}|~{3,})[ \t]*(.*)$/.exec(line);
    if (marker) {
      if (!live) prose.push(line);
      if (fence && fence[1]!.startsWith(marker) && !fence[2]!.trim()) {
        marker = "";
        live = false;
      } else if (live && programs === 1) body.push(line);
      continue;
    }
    if (fence) {
      marker = fence[1]!;
      live = names.includes(fence[2]!.trim().toLowerCase());
      if (live) { programs++; continue; }
    }
    const sameLine = /^\[\[findings\]\][ \t]+(data[ \t]+.*)$/i.exec(line.trim());
    let raw = sameLine?.[1] ?? line.trim();
    if (/^data[ \t]+res_[a-z0-9]+$/i.test(raw)) {
      let next = i + 1;
      while (next < lines.length && !lines[next]!.trim()) next++;
      if (/^\s*\[\s*(?:["'].*)?\][ \t]*;?[ \t]*$/.test(lines[next] ?? "")) {
        raw += "\n" + lines[next]!.trim();
        i = next;
      }
    }
    if (/^data[ \t]+res_[a-z0-9]+(?:\s+\[(?:.*\][ \t]*;?|[^\]]*))?$/is.test(raw) ||
        (hasProtocol && /^data[ \t]+\[\s*".*\][ \t]*;?$/i.test(raw))) {
      if (sameLine) prose.push("[[findings]]");
      if (tailText) separated = true;
      if (!programs) afterHeader = before.length;
      (programs ? trailing : leading).push(raw);
      continue;
    }
    if (programs && raw) tailText = true;
    if (!programs && leading.length && raw) separated = true;
    prose.push(line);
  }
  if (!programs && !leading.length) return { prose: text };
  if (!programs) hideUnfencedProgram(before, afterHeader);
  const prefix = before.join("\n").trim();
  const prose = [prefix, after.join("\n").trim()].filter(Boolean).join("\n\n");
  if (programs > 1) return { prose, issue: "header_conflict" };
  let source = body.join("\n").trim();
  for (const outside of [leading, trailing]) {
    if (!outside.length) continue;
    const raw = outside.join("\n");
    const external = liveHeaderLines(raw);
    if (external.length !== outside.length) return { prose, issue: "header", source: raw, closed: false };
    // Retain an incomplete declaration for source locking in a repair turn.
    // It is never eligible for publication without a complete fenced program.
    if (!programs) return { prose, issue: "missing", source: raw, closed: false };
    const internal = liveHeaderLines(source);
    if (internal.length) {
      if (external.join("\n") !== internal.join("\n")) return { prose, issue: "header_conflict" };
    } else {
      // Never splice into a partial or conflicting declaration, reorder datasets
      // or infer fields. Only move a contiguous group adjacent to the program.
      if (separated || /^data\b/i.test(source)) return { prose, issue: "header_conflict" };
      source = raw + "\n" + source;
    }
  }
  return { prose, prefix, source, closed: !live };
}
