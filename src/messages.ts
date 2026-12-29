// 网页和插件进程之间的消息。网页只用请求 ID、段落和序号指明要看什么，不传路径。

import type { PluginRequestLink } from "@tenonade/protocol";

export type Harness = "claude" | "codex" | "pi" | "agy" | "grok";
export const SECTIONS = ["params", "system", "tools", "history", "output", "raw"] as const;
export type Section = (typeof SECTIONS)[number];

/** missing 表示记录里提到了这一条，但没有保存原文。 */
export type Kind = "params" | "system" | "tool" | "user" | "assistant" | "thinking" | "call" | "result" | "context" | "image" | "raw" | "missing";

/**
 * absent：记录里没有这一段。inferred：按对话记录的先后列出，实际发送的可能不同。
 * placeholders：部分位置发送时换成了占位标记。otherModel：系统提示是为另一个模型保存的。
 * encrypted：思考只有加密内容。noReply：没有记到回复。turnTotal：token 是整轮合计。
 * range：记录只说明了用到哪些消息，没有逐条列出。
 */
export type Note = "absent" | "inferred" | "placeholders" | "otherModel" | "encrypted" | "noReply" | "turnTotal" | "range";

export type TurnSource = "taskDone" | "taskFailed" | "receipt" | "approval" | "event";

export interface RequestRow {
  key: string;
  harness: Harness;
  at?: number;
  model?: string;
  ms?: number;
  firstTokenMs?: number;
  /** source 表示不是用户说的话，而是后台任务或委派结束后自动继续的一轮。 */
  turn?: { key: string; title?: string; source?: TurnSource };
  /** 有调用时给去重后的工具名、第一项的说明和调用次数，否则给回复开头。 */
  action?: { tools: string[]; label?: string; count?: number } | { reply: string };
  cacheMiss?: true;
  /** 耗时由前后两条记录的时间推算。 */
  approximate?: true;
  /** 不含缓存。 */
  input?: number;
  cacheRead?: number;
  cacheWrite?: number;
  output?: number;
  /** harness 只给出了这几次请求的合计。 */
  calls?: number;
  subagent?: true;
  /** 不是正常对话的请求，例如压缩上下文。 */
  compact?: true;
  state: "done" | "failed" | "open";
}

/** 每秒输出 token 数。传单行时可看子 Agent 自己的速度，传一组时只算主线。 */
export function speed(value: RequestRow | readonly RequestRow[]): number | undefined {
  const single = "key" in value;
  let tokens = 0;
  let elapsed = 0;
  for (const row of single ? [value] : value) {
    if ((!single && row.subagent) || row.approximate || (row.calls ?? 1) > 1 ||
        row.ms === undefined || row.firstTokenMs === undefined || !row.output) continue;
    const generation = row.ms - row.firstTokenMs;
    if (generation < 500) continue;
    tokens += row.output;
    elapsed += generation;
  }
  return elapsed ? tokens * 1000 / elapsed : undefined;
}

export type Change = "changed" | "unchanged" | "unknown";
export type Changes = Record<"system" | "tools" | "params", Change>;
/** from 是 history 中上一次回复之后第一条内容的绝对下标。沿用该段的 notes、分页和正文接口。 */
export type Added = { status: "added"; from: number } | { status: "first" | "compacted" | "mismatch" };
/** 新增内容从 history 的哪里开始，第一次请求发出的都是新的。无法比较时返回 undefined。 */
export const addedFrom = (added: Added) => added.status === "added" ? added.from : added.status === "first" ? 0 : undefined;

export interface ItemRow {
  kind: Kind;
  name?: string;
  /** 调用在做什么，结果沿用它那次调用的。 */
  label?: string;
  preview: string;
  /** 字符数。 */
  size: number;
}

export interface SectionPage {
  name: Section;
  notes: Note[];
  total: number;
  from: number;
  items: ItemRow[];
}

export interface SourceRow {
  harness: Harness;
  /** 空表示没有找到记录文件。 */
  files: { name: string; size: number; lines: number; bad: number; from?: number; to?: number; subagent?: true }[];
}

export type ToProcess =
  | { type: "list"; limit: number }
  | { type: "locate"; id: number; target: PluginRequestLink }
  /** brief 只要回复和新增的历史，手机用。 */
  | { type: "detail"; id: number; key: string; brief?: true }
  | { type: "items"; id: number; key: string; section: Section; from: number }
  | { type: "text"; id: number; key: string; section: Section; index: number; from: number }
  | { type: "search"; id: number; key: string; query: string }
  | { type: "lines"; id: number; source: number; file: number; from: number }
  | { type: "line"; id: number; source: number; file: number; line: number; from: number };

export interface Match { section: Section; index: number; item: ItemRow; snippet: string }

export type Reply =
  | { type: "located"; id: number; key: string | null }
  | { type: "detail"; id: number; row: RequestRow; sections: SectionPage[]; added: Added; changes: Changes }
  | { type: "items"; id: number; page: SectionPage }
  | { type: "text"; id: number; text: string; total: number }
  | { type: "found"; id: number; matches: Match[]; more: boolean }
  | { type: "lines"; id: number; items: ItemRow[]; from: number; total: number }
  | { type: "failed"; id: number };

export type ToPage =
  | { type: "remote" }
  | { type: "reading" }
  /** 从旧到新，只含最近的 limit 条。more 表示还有下一帧，合并后再展示。remoteRuns 是在别的电脑上运行的段数。 */
  | { type: "list"; rows: RequestRow[]; more?: true; total: number; sources: SourceRow[]; remoteRuns: number }
  | Reply;
