// Claude Code：~/.claude/projects/<目录>/<会话>.jsonl，子 agent 在 <会话>/subagents/ 下。
// 新版逐次记下请求清单：api-request 从上一次请求保留前 keep 条，再接上 tail 列出的消息。
// 消息用摘要指明，正文在 api-request-blob 里。能从对话行还原的不重复保存，需按同样的方法算摘要去对应。
import { createHash } from "node:crypto";
import type { Kind, RequestRow } from "../messages.ts";
import {
  array, image, item, missing, number, object, orAbsent, part, raw, string, time, turn,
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

/** 多行可以拼成一条消息。按规范化 JSON 的字段顺序增量算摘要，避免等下一次请求时留着正文。 */
class Message {
  readonly items: Item[] = [];
  private readonly hash = createHash("sha256").update('{"content":[');

  append(block: Json, item: Item) {
    if (this.items.length) this.hash.update(",");
    this.hash.update(JSON.stringify(sorted(block)));
    this.items.push(item);
  }

  digest(role: "assistant" | "user") {
    return this.hash.copy().update('],"role":"' + role + '"}').digest("hex");
  }
}

const blocks = (content: Json | undefined): Json[] => typeof content === "string" ? [{ type: "text", text: content }] : array(content);

export class ClaudeReader implements Reader {
  readonly entries: Entry[] = [];
  private readonly shapes = new Map<string, Shape>();
  private readonly messages = new Map<string, Item[]>();
  private readonly requests = new Map<string, Sent & { answer: Answer; row: RequestRow }>();
  private readonly answers = new Map<string, { answer: Answer; row: RequestRow }>();
  private readonly toolNames = new Map<string, string>();
  /** 上次请求之后的对话行，用来还原没有另存正文的消息。 */
  private readonly spoken = new Map<string, Message>();
  private readonly prefixes = new Map<string, { items: Item[]; end: number }>();
  private heard?: Message;
  /** 旧版没有请求清单，只能按对话先后列出。压缩后重新开始。 */
  private log: Item[] = [];
  private last?: RequestRow;
  private turn?: RequestRow["turn"];
  private compacted = false;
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
    for (const message of this.spoken.values()) {
      if (!wanted.size) break;
      const key = message.digest("assistant");
      if (wanted.delete(key)) this.messages.set(key, message.items);
    }
    for (const key of wanted) {
      const prefix = this.prefixes.get(key);
      if (prefix) this.messages.set(key, prefix.items.slice(0, prefix.end));
    }
    this.spoken.clear();
    this.prefixes.clear();
    this.heard = undefined;
    return tail.map(key => this.messages.get(key) ?? [{ ...missing }]);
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
        if (row.subtype === "compact_boundary") {
          this.log = [];
          this.compacted = true;
        } else if (row.subtype === "api_error" && this.last?.state === "open") this.last.state = "failed";
    }
  }

  private open(row: Partial<RequestRow> & { key: string }): RequestRow {
    // 后面又发了新的请求，前一次就不会再有回复。
    if (this.last?.state === "open") this.last.state = "failed";
    return this.last = { harness: "claude", state: "open", turn: this.turn, ...(this.subagent && { subagent: true as const }), ...row };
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
      tail.unshift(...Array.from({ length: keep }, () => [{ ...missing }]));
      keep = 0;
    }
    const sent = {
      shape, base, keep, tail, cut: !!number(object(row.cut).cuts),
      params: item("params", row.params, where("params")), answer: { items: [], lines: [line], encrypted: false } as Answer,
      row: this.open({ key: id, at: time(row.timestamp), model: string(params.model) }),
    };
    this.requests.set(id, sent);
    this.entries.push({ row: sent.row, output: sent.answer.items, compacted: this.compacted, parts: () => ({
      params: orAbsent(sent.params.size ? [sent.params] : []),
      system: orAbsent(shape?.system ?? []),
      tools: orAbsent(shape?.tools ?? []),
      history: part(history(sent), ...(sent.cut ? ["placeholders" as const] : [])),
      output: output(sent.answer),
      raw: part(sent.answer.lines),
    }) });
    this.compacted = false;
  }

  private assistant(row: Fields, where: Where) {
    const message = object(row.message);
    const id = string(message.id) ?? string(row.uuid)!;
    const content = array(message.content);
    const items = this.items("assistant", content, where, "message", "content");
    // Claude Code 自己写的提示，不是模型回复。
    if (message.model === "<synthetic>") return;
    this.heard = undefined;
    // 旧会话续聊时，首条请求清单也可能引用之前的对话行。
    const spoken = this.spoken.get(id) ?? new Message();
    this.spoken.set(id, spoken);
    content.forEach((block, index) => spoken.append(block, items[index]!));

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
        this.entries.push({ row: request, output: answer.items, compacted: this.compacted, parts: () => ({
          params: part([], "absent"), system: part([], "absent"), tools: part([], "absent"),
          history: part(before.slice(0, end), "inferred"), output: output(answer), raw: part(answer.lines),
        }) });
        this.compacted = false;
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
    if (!row.isMeta && !row.isCompactSummary && !row.isVisibleInTranscriptOnly && !row.sourceToolAssistantUUID &&
        !items.some(item => item.kind === "result") && items.some(item => item.kind === "user" || item.kind === "image")) {
      this.turn = turn(string(row.turnPromptId) ?? string(row.uuid) ?? String(where().offset), content);
    }
    const heard = this.heard ??= new Message();
    blocks(content).forEach((block, index) => {
      heard.append(block, items[index]!);
      // 连续的 user 行中可能只有前几段送进了下一次请求。
      const key = heard.digest("user");
      if (!this.prefixes.has(key)) this.prefixes.set(key, { items: heard.items, end: heard.items.length });
    });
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
      this.entries.push({ row: current.row, output: answer.items, parts: () => ({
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
