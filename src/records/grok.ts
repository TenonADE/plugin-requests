// Grok：~/.grok/sessions/<目录>/<会话>/。对话在 chat_history.jsonl，时间、token 和工具清单各在另一个文件。
// 压缩或回退后 chat_history 会整个重写，之前的请求不再保留。
import type { RequestRow } from "../messages.ts";
import {
  array, item, number, object, orAbsent, part, raw, string, time, turn,
  type Entry, type Fields, type Item, type Json, type Reader, type Where,
} from "./record.ts";

export class GrokReader implements Reader {
  readonly entries: Entry[] = [];
  private turn?: RequestRow["turn"];
  private system: Item[] = [];
  private tools: Item[] = [];
  private readonly history: Item[] = [];
  private readonly names = new Map<string, string>();
  private readonly loops: { at?: number; end?: number }[] = [];
  private thinking: { items: Item[]; lines: Item[]; encrypted: boolean; start: number } | undefined;

  /** tool_definitions.json 整个是一行。 */
  definitions(value: Json, where: Where) {
    this.tools = array(value).map((tool, index) => {
      const fields = object(tool);
      return item("tool", tool, where(index), string(object(fields.function).name) ?? string(fields.name));
    });
  }

  event(row: Fields) {
    const at = time(row.ts);
    if (row.type === "loop_started") this.loops.push({ at });
    const loop = this.loops.at(-1);
    // 工具开始执行或下一阶段开始，说明这次回复已经结束。
    if (loop && !loop.end && (row.type === "tool_started" || row.type === "turn_ended")) loop.end = at;
  }

  line(row: Fields, where: Where) {
    switch (row.type) {
      case "system": this.system = [item("system", row.content, where("content"))]; break;
      case "user": {
        const user = item("user", row.content, where("content"));
        this.turn = turn(String(where().offset), row.content);
        this.history.push(user);
        break;
      }
      case "tool_result":
        this.history.push(item("result", row.content, where("content"), this.names.get(string(row.tool_call_id) ?? "")));
        break;
      case "reasoning": {
        const items = array(row.summary).map((block, index) => item("thinking", block, where("summary", index)));
        const pending = this.thinking ??= { items: [], lines: [], encrypted: false, start: this.history.length };
        pending.items.push(...items);
        pending.lines.push(raw(row, where));
        pending.encrypted ||= !!row.encrypted_content;
        this.history.push(...items);
        break;
      }
      case "assistant": this.assistant(row, where); break;
      default: this.history.push(item("context", row, where(), string(row.type)));
    }
  }

  private assistant(row: Fields, where: Where) {
    const { items, lines, encrypted, start } = this.thinking ?? { items: [], lines: [], encrypted: false, start: this.history.length };
    this.thinking = undefined;
    const own: Item[] = [];
    if (string(row.content)) own.push(item("assistant", row.content, where("content")));
    array(row.tool_calls).forEach((call, index) => {
      const { id, name, arguments: args } = object(call);
      if (string(id) && string(name)) this.names.set(string(id)!, string(name)!);
      own.push(item("call", args, where("tool_calls", index, "arguments"), string(name)));
    });
    this.history.push(...own);
    const output = [...items, ...own];
    const request: RequestRow = { key: String(this.entries.length), harness: "grok", turn: this.turn, model: string(row.model_id), state: "done" };
    const all = [...lines, raw(row, where)];
    const { system, tools } = this;
    this.entries.push({ row: request, output, parts: () => ({
      params: part([], "absent"), system: orAbsent(system), tools: orAbsent(tools),
      history: part(this.history.slice(0, start), "inferred"),
      output: output.length ? part(output, ...(encrypted ? ["encrypted" as const] : []), ...(request.calls ? ["turnTotal" as const] : [])) : part([], "noReply"),
      raw: part(all),
    }) });
  }

  /** token 只有每轮合计，记在这一轮的最后一次请求上。次数对不上时不猜。 */
  finish(usage: Json | undefined) {
    if (this.loops.length === this.entries.length) {
      this.entries.forEach(({ row }, index) => {
        const { at, end } = this.loops[index]!;
        Object.assign(row, { at, ...(at && end && { ms: end - at, approximate: true }) });
      });
    }
    const turns = array(object(usage).turns).map(object);
    if (turns.reduce((sum, turn) => sum + (number(turn.modelCalls) ?? 0), 0) !== this.entries.length) return;
    let count = 0;
    for (const turn of turns) {
      const calls = number(turn.modelCalls) ?? 0;
      count += calls;
      if (!calls) continue;
      const read = number(turn.cachedReadTokens);
      const write = number(turn.cacheCreationTokens) ?? 0;
      Object.assign(this.entries[count - 1]!.row, {
        input: Math.max(0, (number(turn.inputTokens) ?? 0) - (read ?? 0) - write), cacheRead: read, cacheWrite: write,
        output: number(turn.outputTokens), ...(calls > 1 && { calls }),
      });
    }
  }
}
