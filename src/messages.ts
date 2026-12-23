// 网页和插件进程之间的消息。网页只用请求 ID、段落和序号指明要看什么，不传路径。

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

export interface RequestRow {
  key: string;
  harness: Harness;
  at?: number;
  model?: string;
  ms?: number;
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

export interface ItemRow {
  kind: Kind;
  name?: string;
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
  files: { name: string; size: number; lines: number; bad: number }[];
}

export type ToProcess =
  | { type: "list"; limit: number }
  | { type: "detail"; id: number; key: string }
  | { type: "items"; id: number; key: string; section: Section; from: number }
  | { type: "text"; id: number; key: string; section: Section; index: number; from: number }
  | { type: "search"; id: number; key: string; query: string }
  | { type: "lines"; id: number; source: number; file: number; from: number }
  | { type: "line"; id: number; source: number; file: number; line: number; from: number };

export interface Match { section: Section; index: number; item: ItemRow; snippet: string }

export type Reply =
  | { type: "detail"; id: number; row: RequestRow; sections: SectionPage[] }
  | { type: "items"; id: number; page: SectionPage }
  | { type: "text"; id: number; text: string; total: number }
  | { type: "found"; id: number; matches: Match[]; more: boolean }
  | { type: "lines"; id: number; items: ItemRow[]; from: number; total: number }
  | { type: "failed"; id: number };

export type ToPage =
  | { type: "remote" }
  | { type: "reading" }
  /** 从旧到新，只含最近的 limit 条。remoteRuns 是在别的电脑上运行的段数。 */
  | { type: "list"; rows: RequestRow[]; total: number; sources: SourceRow[]; remoteRuns: number }
  | Reply;
