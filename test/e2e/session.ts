// 自编的 Claude 对话：逐次写请求清单，可以在面板打开时接着写。
import { appendFileSync } from "node:fs";
import { digest, lines, put } from "../fixtures";

type Block = { type: string; [key: string]: unknown };
export interface Step {
  at: number;
  /** 每次请求前新增的用户消息，字符串开始新的一轮，数组是工具结果。 */
  user?: string | Block[];
  reply?: Block[];
  model?: string;
  /** 新输入、缓存命中、写入缓存、输出。 */
  usage?: [number, number, number, number];
  ms?: number;
  compacted?: boolean;
}

export const text = (text: string): Block => ({ type: "text", text });
export const call = (id: string, name: string, input: object): Block => ({ type: "tool_use", id, name, input });
export const result = (id: string, content: string): Block => ({ type: "tool_result", tool_use_id: id, content });

export class Conversation {
  private readonly file: string;
  private count = 0;
  private kept = 0;
  private tail: string[] = [];

  constructor(home: string, id: string) {
    this.file = put(home, `.claude/projects/-work/${id}.jsonl`, "");
    this.shape("你是 Agent", ["Read", "Bash", "Edit"]);
  }

  private write(...rows: object[]) {
    appendFileSync(this.file, lines(...rows));
  }

  shape(system: string, tools: string[]) {
    this.write({ type: "api-request-shape", shapeHash: "shape", shape: { system: [text(system)], tools: tools.map(name => ({ name, description: name })) } });
  }

  private say(role: "user" | "assistant", content: Block[]) {
    this.tail.push(digest({ role, content }));
  }

  /** 发出请求，还没有回复。 */
  ask({ at, user, model = "claude-demo", compacted }: Step) {
    const n = ++this.count;
    if (compacted) {
      this.write({ type: "system", subtype: "compact_boundary" });
      this.kept = 0;
      this.tail = [];
    }
    if (user) {
      const content = typeof user === "string" ? [text(user)] : user;
      this.write({ type: "user", uuid: "u" + n, message: { role: "user", content } });
      this.say("user", content);
    }
    this.write({ type: "api-request", id: "r" + n, timestamp: new Date(at).toISOString(), shapeHash: "shape", params: { model, max_tokens: 100 },
      ...(this.kept && { base: "r" + (n - 1) }), keep: this.kept, tail: this.tail });
    this.kept += this.tail.length;
    this.tail = [];
  }

  answer({ at, reply = [], model = "claude-demo", usage = [2, 0, 0, 10], ms = 1000 }: Step) {
    const [input_tokens, cache_read_input_tokens, cache_creation_input_tokens, output_tokens] = usage;
    this.write({ type: "assistant", uuid: "a" + this.count, requestRef: "r" + this.count, timestamp: new Date(at + ms).toISOString(), message: {
      id: "m" + this.count, role: "assistant", model, content: reply, usage: { input_tokens, cache_read_input_tokens, cache_creation_input_tokens, output_tokens } } });
    this.say("assistant", reply);
  }

  step(step: Step) {
    this.ask(step);
    this.answer(step);
  }
}
