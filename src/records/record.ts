// 五种记录共用的结构：请求由若干段组成，每段是指向原文件某一行的条目，正文用到时再读。
import type { Kind, Note, RequestRow, Section } from "../messages.ts";
import type { Span } from "../lines.ts";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json | undefined };
export type Fields = { [key: string]: Json | undefined };

export const object = (value: Json | undefined): Fields => value && typeof value === "object" && !Array.isArray(value) ? value : {};
export const array = (value: Json | undefined): Json[] => Array.isArray(value) ? value : [];
export const string = (value: Json | undefined) => typeof value === "string" && value ? value : undefined;
export const number = (value: Json | undefined) => typeof value === "number" && Number.isFinite(value) ? value : undefined;
export const time = (value: Json | undefined) => {
  const at = typeof value === "string" ? Date.parse(value) : number(value);
  return Number.isNaN(at) ? undefined : at;
};

export type Path = (string | number)[];
export interface Ref extends Span { file: string; path: Path }
export interface Item { kind: Kind; name?: string; preview: string; size: number; ref?: Ref }

export interface Part { items: Item[]; notes: Note[] }
/** 同一条历史被很多请求共用，只在查看时拼出来。 */
export interface Entry {
  row: RequestRow;
  output: Item[];
  /** 上次请求之后发生了上下文压缩。 */
  compacted?: boolean;
  parts(): Record<Section, Part>;
}

export function turn(key: string, content: Json | undefined) {
  const blocks = typeof content === "string" ? [content] : array(content).map(block => string(object(block).text));
  for (const text of blocks) {
    if (!text) continue;
    // Tenon 会在正文前附带上下文，也会把委派任务整个包起来。系统事件没有用户标题。
    const title = text.trim()
      .replace(/<tenon-event kind="(task|message|topic)">\n[^\n]*\n([\s\S]*?)<\/tenon-event>/gu, "$2")
      .replace(/<(tenon-event|environment_context|system-reminder|user_instructions)\b[^>]*>[\s\S]*?<\/\1>/gu, "").trim();
    if (title) return { key, title: brief(title).slice(0, 80) };
  }
  return { key };
}

export type Where = (...path: Path) => Ref;

export interface Reader {
  readonly entries: Entry[];
  line(row: Fields, where: Where): void;
}

/** 供阅读的正文。没有可读文字的结构按 JSON 显示。 */
export function textOf(value: Json | undefined): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.length && value.every(block => typeof block === "string" || string(object(block).text) !== undefined)) {
    return value.map(textOf).join("\n\n");
  }
  const text = Array.isArray(value) ? undefined : object(value).text;
  return typeof text === "string" ? text : JSON.stringify(value, null, 2) ?? "";
}

const PREVIEW = 160;

/** 单独复制一份，避免截出的短字符串一直占着整行内容。 */
const detach = (text: string) => Buffer.from(text).toString();
export const brief = (text: string) => detach(text.slice(0, PREVIEW * 2).replace(/\s+/g, " ").trim().slice(0, PREVIEW));

export function item(kind: Kind, value: Json | undefined, ref: Ref, name?: string): Item {
  const text = textOf(value);
  return { kind, ...(name && { name: detach(name) }), preview: brief(text), size: text.length, ref };
}

export function image(ref: Ref): Item {
  return { kind: "image", preview: "", size: 0, ref };
}

export const missing: Item = { kind: "missing", preview: "", size: 0 };
export const part = (items: Item[], ...notes: Note[]): Part => ({ items, notes });
export const orAbsent = (items: Item[], ...notes: Note[]) => items.length ? part(items, ...notes) : part([], "absent");

/** 整行，用于“原始记录”。 */
export const raw = (row: Fields, where: Where): Item => ({ ...item("raw", row, where()), name: string(row.type) });
