// agy：~/.gemini/antigravity-cli/brain/<会话>/.system_generated/logs/transcript_full.jsonl，每行是对话的一步。
import type { Kind, RequestRow } from "../messages.ts";
import { array, item, number, object, part, raw, string, time, turn, type Entry, type Fields, type Item, type Reader, type Where } from "./record.ts";

const KINDS: Record<string, Kind> = { USER_INPUT: "user", PLANNER_RESPONSE: "assistant", GENERIC: "result" };

export class AgyReader implements Reader {
  private readonly requests = new Map<number, Entry>();
  /** 并行的步骤完成时才写入，行的先后不等于步骤的先后。 */
  private readonly turns = new Map<number, RequestRow["turn"]>();
  private readonly steps = new Map<number, Item[]>();

  get entries() {
    let current: RequestRow["turn"];
    let compacted = false;
    const turns = [...this.turns.keys()].sort((a, b) => b - a);
    return [...this.requests].sort(([a], [b]) => a - b).map(([step, entry]) => {
      while (turns.length && turns.at(-1)! < step) current = this.turns.get(turns.pop()!);
      entry.row.turn = current;
      entry.compacted = compacted;
      compacted = !!entry.row.compact;
      return entry;
    });
  }

  line(row: Fields, where: Where) {
    const step = number(row.step_index);
    const type = string(row.type);
    if (step === undefined || !type) throw new Error("Not a step");
    const kind = KINDS[type] ?? "context";
    const name = kind === "context" ? type : undefined;
    const items: Item[] = [];
    if (string(row.thinking)) items.push(item("thinking", row.thinking, where("thinking")));
    if (string(row.content)) items.push(item(kind, row.content, where("content"), name));
    if (string(row.error)) items.push(item("context", row.error, where("error"), "error"));
    array(row.tool_calls).forEach((call, index) => {
      const fields = object(call);
      items.push(item("call", fields.args, where("tool_calls", index, "args"), string(fields.name)));
    });
    this.steps.set(step, items);
    if (type === "USER_INPUT") this.turns.set(step, turn(String(step), row.content));
    const input = number(row.input_tokens);
    if (type !== "PLANNER_RESPONSE" && input === undefined) return;

    const request: RequestRow = {
      key: String(step), harness: "agy", at: time(row.created_at), model: string(row.model), input,
      cacheRead: number(row.cache_read_tokens), output: number(row.output_tokens),
      ...(type === "CHECKPOINT" && { compact: true as const }),
      state: row.status === "DONE" ? "done" : row.status === "RUNNING" ? "open" : "failed",
    };
    const line = raw(row, where);
    const entry: Entry = { row: request, output: items, parts: () => ({
      params: part([], "absent"), system: part([], "absent"), tools: part([], "absent"),
      history: part([...this.steps].filter(([at]) => at < step).sort(([a], [b]) => a - b).flatMap(([, items]) => items), "inferred"),
      output: items.length ? part(items) : part([], "noReply"), raw: part([line]),
    }) };
    // 同一步可能先写进行中，再写完成。
    this.requests.set(step, entry);
  }
}
