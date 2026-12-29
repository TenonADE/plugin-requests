// Codex：~/.codex/sessions/年/月/日/rollout-*-<会话>.jsonl，旧的压缩成 .zst。
// response_item 就是发给模型的输入和收到的输出，token_usage_record 标出一次请求的结束。
import type { RequestRow } from "../messages.ts";
import {
  array, image, item, number, object, orAbsent, part, raw, string, time, turn,
  type Entry, type Fields, type Item, type Json, type Path, type Reader, type Where,
} from "./record.ts";

interface Sequenced { item: Item; sequence?: number }

/** 分叉出来的会话只记新内容，之前的历史在原会话的文件里。 */
export interface Base { thread: string; end: number }

export class CodexReader implements Reader {
  readonly entries: Entry[] = [];
  base?: Base;
  private history: Sequenced[] = [];
  private system: Item[] = [];
  private tools: Item[] = [];
  private systemModel?: string;
  private model?: string;
  private started = false;
  private inheritedUntil = 0;
  private subagent = false;
  private readonly names = new Map<string, string>();
  /** 旧版本没有 token_usage_record，用 token_count 代替。 */
  private records = false;
  private total = 0;
  private output: Item[] = [];
  private lines: Item[] = [];
  private encrypted = false;
  private horizon?: number;
  private inputAt?: number;
  private startAt?: number;
  private count = 0;
  private turn?: RequestRow["turn"];
  private compacted = false;

  /** 接上原会话的历史。 */
  inherit(source: CodexReader) {
    const { history, tools, names } = source;
    this.history = [...history];
    this.tools = [...tools];
    for (const [id, name] of names) this.names.set(id, name);
  }

  line(row: Fields, where: Where) {
    const payload = object(row.payload);
    const inherited = (number(row.ordinal) ?? Infinity) < this.inheritedUntil;
    switch (row.type) {
      case "session_meta": {
        // 子 agent 的文件里可能还有父会话的一行。
        if (this.started) break;
        this.started = true;
        this.inheritedUntil = number(payload.subagent_history_start_ordinal) ?? 0;
        this.subagent = !!payload.parent_thread_id;
        const base = object(payload.history_base);
        if (string(base.thread_id)) this.base = { thread: string(base.thread_id)!, end: number(base.end_ordinal_exclusive) ?? 0 };
        const { text, provenance } = object(payload.base_instructions);
        this.systemModel = string(object(provenance).model);
        if (string(text)) this.system = [item("system", text, where("payload", "base_instructions", "text"))];
        break;
      }
      case "turn_context": {
        this.model = string(payload.model) ?? this.model;
        const key = string(payload.turn_id);
        if (key && key !== this.turn?.key) this.turn = { key };
        break;
      }
      case "response_item": this.response(row, payload, where, inherited); break;
      case "compacted":
        this.compacted = true;
        this.history = array(payload.replacement_history).flatMap((entry, index) =>
          this.items(object(entry), where, ["payload", "replacement_history", index]).map(item => ({ item })));
        break;
      case "token_usage_record":
        this.records = true;
        if (!inherited) this.close(row, object(payload.usage), where, string(payload.model), string(payload.response_id));
        break;
      case "event_msg": {
        if (payload.type === "task_started") this.turn = { key: string(payload.turn_id) ?? String(where().offset) };
        if (payload.type === "turn_aborted" && this.output.length && !inherited) this.close(row, {}, where);
        if (payload.type !== "token_count" || this.records) break;
        const info = object(payload.info);
        const total = number(object(info.total_token_usage).total_tokens) ?? 0;
        // 只更新额度时会重复上一次的数字。
        if (total === this.total) break;
        this.total = total;
        if (!inherited) this.close(row, object(info.last_token_usage), where);
      }
    }
  }

  private items(payload: Fields, where: Where, path: Path): Item[] {
    const at = (...rest: Path) => where(...path, ...rest);
    const named = (value: Json | undefined, ...rest: Path) => {
      const name = string(payload.name) ?? string(payload.type)!;
      const id = string(payload.call_id);
      if (id) this.names.set(id, name);
      return [item("call", value, at(...rest), name)];
    };
    const type = string(payload.type) ?? "";
    switch (type) {
      case "message": {
        const kind = payload.role === "assistant" ? "assistant" : payload.role === "user" ? "user" : "context";
        return array(payload.content).map((block, index) => object(block).type === "input_image" ? image(at("content", index))
          : item(kind, block, at("content", index)));
      }
      case "reasoning": return array(payload.summary).map((block, index) => item("thinking", block, at("summary", index)));
      case "function_call": return named(payload.arguments, "arguments");
      case "custom_tool_call": return named(payload.input, "input");
      case "function_call_output": case "custom_tool_call_output":
        return [item("result", payload.output, at("output"), this.names.get(string(payload.call_id) ?? ""))];
      default: return type.endsWith("_call") ? named(payload) : [item("context", payload, at(), type)];
    }
  }

  private response(row: Fields, payload: Fields, where: Where, inherited: boolean) {
    const at = time(row.timestamp);
    if (payload.type === "additional_tools") {
      this.tools = this.tools.concat(array(payload.tools).flatMap((tool, index) => this.tool(tool, where, ["payload", "tools", index])));
      return;
    }
    const metadata = object(row.metadata);
    const sequence = number(metadata.history_sequence);
    const type = string(payload.type) ?? "";
    const items = this.items(payload, where, ["payload"]);
    if (!inherited && payload.role === "user") {
      // 新版把环境说明也写成 user，只有实际输入有顺序号。中途补充输入仍属同一轮。
      if (metadata.user_input_order !== undefined && !this.turn?.title) this.turn = turn(this.turn?.key ?? String(where().offset), payload.content);
      else if (metadata.user_input_order === undefined && metadata.client_authored === undefined) {
        this.turn = turn(String(where().offset), payload.content);
      }
    }
    const generated = type === "reasoning" || type.endsWith("_call") || type === "message" && payload.role === "assistant";
    if (generated && !inherited) {
      if (!this.lines.length) {
        this.count = this.history.length;
        this.horizon = number(metadata.sampled_through_sequence);
        this.startAt = this.inputAt;
      }
      this.output.push(...items);
      this.lines.push(raw(row, where));
      if (type === "reasoning" && payload.encrypted_content) this.encrypted = true;
    } else this.inputAt = at;
    this.history.push(...items.map(item => ({ item, sequence })));
  }

  /** 工具按命名空间成组保存，展开后逐个列出。 */
  private tool(tool: Json, where: Where, path: Path, group = ""): Item[] {
    const fields = object(tool);
    const name = group + (string(fields.name) ?? string(fields.type) ?? "");
    const nested = array(fields.tools);
    if (nested.length) return nested.flatMap((child, index) => this.tool(child, where, [...path, "tools", index], name + "."));
    return [item("tool", tool, where(...path), name)];
  }

  private close(row: Fields, usage: Fields, where: Where, model = this.model, id?: string) {
    const { history, system, tools, output, lines, horizon, encrypted, systemModel } = this;
    const count = lines.length ? this.count : history.length;
    const input = number(usage.input_tokens);
    const read = number(usage.cached_input_tokens);
    const write = number(usage.cache_write_input_tokens);
    const end = time(row.timestamp);
    const start = this.startAt ?? this.inputAt;
    const request: RequestRow = {
      key: id ?? `${end}-${this.entries.length}`, harness: "codex", turn: this.turn, at: start ?? end, model,
      ...(start && end && { ms: end - start, approximate: true as const }),
      ...(input !== undefined && { input: Math.max(0, input - (read ?? 0) - (write ?? 0)) }),
      cacheRead: read, cacheWrite: write, output: number(usage.output_tokens),
      ...(this.subagent && { subagent: true as const }), state: input === undefined ? "failed" : "done",
    };
    const all = [...lines, raw(row, where)];
    this.entries.push({ row: request, output, compacted: this.compacted, parts: () => ({
      params: part([], "absent"),
      system: orAbsent(system, ...(systemModel && model && systemModel !== model ? ["otherModel" as const] : [])),
      tools: orAbsent(tools),
      // 边输出边执行工具时，结果会插在输出中间，以记录标明的位置为准。
      history: part(history.slice(0, count).filter(({ sequence }) => sequence === undefined || horizon === undefined || sequence <= horizon).map(({ item }) => item)),
      output: output.length || lines.length ? part(output, ...(encrypted ? ["encrypted" as const] : [])) : part([], "noReply"),
      raw: part(all),
    }) });
    this.compacted = false;
    this.output = [];
    this.lines = [];
    this.encrypted = false;
    this.horizon = this.startAt = undefined;
  }
}
