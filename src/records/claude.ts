// Claude Code：~/.claude/projects/<目录>/<会话>.jsonl，子 agent 在 <会话>/subagents/ 下。
// 新版逐次记下请求清单：api-request 从上一次请求保留前 keep 条，再接上 tail 列出的消息。
// 消息用摘要指明，正文在 api-request-blob 里。能从对话行还原的不重复保存，需按同样的方法算摘要去对应。
import { hash } from "node:crypto";
import type { Kind, RequestRow } from "../messages.ts";
import {
  array, image, item, missing, number, object, orAbsent, part, raw, string, time,
  type Entry, type Fields, type Item, type Json, type Reader, type Where,
} from "./record.ts";

interface Shape { system: Item[]; tools: Item[] }
interface Sent { shape?: Shape; base?: Sent; keep: number; tail: Item[][]; cut: boolean; params: Item }
interface Answer { items: Item[]; lines: Item[]; encrypted: boolean }

function sorted(value: Json | undefined): Json | undefined {
  if (Array.isArray(value)) return value.map(entry => sorted(entry) ?? null);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])]));
}
const digest = (role: string, content: Json[]) => hash("sha256", JSON.stringify(sorted({ role, content })));

const blocks = (content: Json | undefined): Json[] => typeof content === "string" ? [{ type: "text", text: content }] : array(content);

export class ClaudeReader implements Reader {
  readonly entries: Entry[] = [];
  private readonly shapes = new Map<string, Shape>();
  private readonly messages = new Map<string, Item[]>();
  private readonly requests = new Map<string, Sent & { answer: Answer; row: RequestRow }>();
  private readonly answers = new Map<string, { answer: Answer; row: RequestRow }>();
  private readonly toolNames = new Map<string, string>();
  /** 上次请求之后的对话行，用来还原没有另存正文的消息。 */
  private spoken = new Map<string, { content: Json[]; items: Item[] }>();
  private heard: { content: Json[]; items: Item[] }[] = [];
  private listening = false;
  /** 旧版没有请求清单，只能按对话先后列出。压缩后重新开始。 */
  private log: Item[] = [];
  private last?: RequestRow;
  private compact?: { row: RequestRow; history: Item[]; answer: Answer; params: Item };
  private readonly subagent: boolean;

  constructor(subagent: boolean) {
    this.subagent = subagent;
  }

  private block(role: string, block: Json, where: Where, path: (string | number)[]): Item {
    const fields = object(block);
    const at = (...rest: (string | number)[]) => where(...path, ...rest);
    switch (fields.type) {
      case "text": {
        const kind: Kind = role === "assistant" ? "assistant" : role === "user" ? "user" : "context";
        return item(kind, fields.text, at("text"));
      }
      case "thinking": return item("thinking", fields.thinking, at("thinking"));
      case "tool_use": {
        const name = string(fields.name);
        const id = string(fields.id);
        if (id && name) this.toolNames.set(id, name);
        return item("call", fields.input, at("input"), name);
      }
      case "tool_result": return item("result", fields.content ?? "", at("content"), this.toolNames.get(string(fields.tool_use_id) ?? ""));
      case "image": return image(at());
      default: return item("context", block, at(), string(object(fields.tool).name) ?? string(fields.type));
    }
  }

  private items(role: string, content: Json | undefined, where: Where, ...path: (string | number)[]) {
    if (typeof content === "string") return [item(role === "assistant" ? "assistant" : role === "user" ? "user" : "context", content, where(...path))];
    return array(content).map((block, index) => this.block(role, block, where, [...path, index]));
  }

  private resolve(tail: string[]) {
    const wanted = new Set(tail.filter(key => !this.messages.has(key)));
    const found = (role: string, content: Json[], items: Item[]) => {
      const key = digest(role, content);
      if (wanted.delete(key)) this.messages.set(key, items);
    };
    if (wanted.size) for (const { content, items } of this.spoken.values()) found("assistant", content, items);
    for (const { content, items } of this.heard) {
      // 后面可能又接了不属于这条消息的行，从最长的开始试。
      for (let end = content.length; end > 0 && wanted.size; end--) found("user", content.slice(0, end), items.slice(0, end));
    }
    this.spoken = new Map();
    this.heard = [];
    this.listening = false;
    return tail.map(key => this.messages.get(key) ?? [missing]);
  }

  line(row: Fields, where: Where) {
    switch (row.type) {
      case "api-request-shape": {
        const shape = object(row.shape);
        const tools = array(shape.tools);
        this.shapes.set(string(row.shapeHash)!, {
          system: array(shape.system).map((block, index) => item("system", block, where("shape", "system", index))),
          tools: tools.map((tool, index) => item("tool", tool, where("shape", "tools", index), string(object(tool).name))),
        });
        break;
      }
      case "api-request-blob": {
        const { role, content } = object(row.message);
        this.messages.set(string(row.hash)!, this.items(string(role) ?? "", content, where, "message", "content"));
        break;
      }
      case "api-request": this.request(row, where); break;
      case "assistant": this.assistant(row, where); break;
      case "user": this.user(row, where); break;
      case "attachment": this.attachment(row, where); break;
      case "system":
        if (row.subtype === "compact_boundary") this.log = [];
        else if (row.subtype === "api_error" && this.last?.state === "open") this.last.state = "failed";
    }
  }

  private open(row: Partial<RequestRow> & { key: string }): RequestRow {
    // 后面又发了新的请求，前一次就不会再有回复。
    if (this.last?.state === "open") this.last.state = "failed";
    return this.last = { harness: "claude", state: "open", ...(this.subagent && { subagent: true as const }), ...row };
  }

  private request(row: Fields, where: Where) {
    const id = string(row.id)!;
    const params = object(row.params);
    const line = raw(row, where);
    const shape = this.shapes.get(string(row.shapeHash) ?? "");
    const base = this.requests.get(string(row.base) ?? "");
    const tail = this.resolve(array(row.tail).map(String));
    let keep = number(row.keep) ?? 0;
    if (keep && !base) {
      // 前一次请求不在这个文件里，只知道沿用了几条。
      tail.unshift(...Array.from({ length: keep }, () => [missing]));
      keep = 0;
    }
    const sent = {
      shape, base, keep, tail, cut: !!number(object(row.cut).cuts),
      params: item("params", row.params, where("params")), answer: { items: [], lines: [line], encrypted: false } as Answer,
      row: this.open({ key: id, at: time(row.timestamp), model: string(params.model) }),
    };
    this.requests.set(id, sent);
    this.entries.push({ row: sent.row, parts: () => ({
      params: part([sent.params]),
      system: orAbsent(shape?.system ?? []),
      tools: orAbsent(shape?.tools ?? []),
      history: part(history(sent), ...(sent.cut ? ["placeholders" as const] : [])),
      output: output(sent.answer),
      raw: part(sent.answer.lines),
    }) });
  }

  private assistant(row: Fields, where: Where) {
    const message = object(row.message);
    const id = string(message.id) ?? string(row.uuid)!;
    const content = array(message.content);
    const items = this.items("assistant", content, where, "message", "content");
    // Claude Code 自己写的提示，不是模型回复。
    if (message.model === "<synthetic>") return;
    this.listening = false;
    const spoken = this.spoken.get(id) ?? { content: [], items: [] };
    this.spoken.set(id, spoken);
    spoken.content.push(...content);
    spoken.items.push(...items);

    let current = this.answers.get(id);
    if (!current) {
      const sent = this.requests.get(string(row.requestRef) ?? "") ?? (this.requests.size && !row.requestRef ? [...this.requests.values()].at(-1) : undefined);
      if (sent) current = { answer: sent.answer, row: sent.row };
      else {
        const before = this.log;
        const end = before.length;
        const answer: Answer = { items: [], lines: [], encrypted: false };
        const request = this.open({ key: id, at: time(row.timestamp) });
        current = { answer, row: request };
        this.entries.push({ row: request, parts: () => ({
          params: part([], "absent"), system: part([], "absent"), tools: part([], "absent"),
          history: part(before.slice(0, end), "inferred"), output: output(answer), raw: part(answer.lines),
        }) });
      }
      this.answers.set(id, current);
    }
    const { answer, row: request } = current;
    answer.items.push(...items);
    answer.lines.push(raw(row, where));
    answer.encrypted ||= content.some(block => object(block).type === "thinking" && !object(block).thinking || object(block).type === "redacted_thinking");
    this.log.push(...items);
    request.state = "done";
    request.model = string(message.model) ?? request.model;
    const end = time(row.timestamp);
    if (this.requests.size && end && request.at) request.ms = end - request.at;
    this.usage(request, object(message.usage));
  }

  private usage(row: RequestRow, usage: Fields) {
    if (number(usage.input_tokens) === undefined) return;
    row.input = number(usage.input_tokens);
    row.cacheRead = number(usage.cache_read_input_tokens);
    row.cacheWrite = number(usage.cache_creation_input_tokens);
    // 同一次回复分几行写，前面几行的输出量还没有数完。
    row.output = Math.max(row.output ?? 0, number(usage.output_tokens) ?? 0);
  }

  private user(row: Fields, where: Where) {
    const { content } = object(row.message);
    const items = this.items("user", content, where, "message", "content");
    if (!this.listening) this.heard.push({ content: [], items: [] });
    this.listening = true;
    const heard = this.heard.at(-1)!;
    heard.content.push(...blocks(content));
    heard.items.push(...items);
    this.log.push(...items);
    this.compact?.history.push(...items);
  }

  /** 压缩上下文等内部请求单独记在 model-calls 下，只写明用到的消息范围。 */
  private attachment(row: Fields, where: Where) {
    const attachment = object(row.attachment);
    if (attachment.type !== "model_call") return;
    const { sent, came } = attachment;
    if (sent) {
      const answer: Answer = { items: [], lines: [raw(row, where)], encrypted: false };
      const current = this.compact = {
        row: this.open({ key: string(row.uuid)!, at: time(row.timestamp), model: string(object(sent).model), compact: true }),
        history: [] as Item[], answer, params: item("params", sent, where("attachment", "sent")),
      };
      this.entries.push({ row: current.row, parts: () => ({
        params: part([current.params]), system: part([], "absent"), tools: part([], "absent"),
        history: part(current.history, "range"), output: part([], "absent"), raw: part(answer.lines),
      }) });
    } else if (came && this.compact) {
      const { row: request, answer } = this.compact;
      const { isAnswered, usage } = object(came);
      answer.lines.push(raw(row, where));
      request.state = isAnswered === false ? "failed" : "done";
      const end = time(row.timestamp);
      if (end && request.at) request.ms = end - request.at;
      this.usage(request, object(usage));
      this.compact = undefined;
    }
  }
}

function output({ items, encrypted }: Answer) {
  if (!items.length) return part([], "noReply");
  return part(items, ...(encrypted ? ["encrypted" as const] : []));
}

/** 沿着 base 往回找，每次只取还需要的前几条消息。 */
function history(sent: Sent): Item[] {
  const pieces: Item[][][] = [];
  let count = Infinity;
  for (let at: Sent | undefined = sent; at && count > 0; at = at.base) {
    const { keep, tail } = at;
    if (count > keep) pieces.push(tail.slice(0, count - keep));
    count = Math.min(count, keep);
  }
  return pieces.reverse().flat(2);
}
