// 自己编的五种记录，结构与真实记录一致，内容都是假的。
import { hash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { zstdCompressSync } from "node:zlib";

export const lines = (...rows: unknown[]) => rows.map(row => typeof row === "string" ? row : JSON.stringify(row)).join("\n") + "\n";

export function put(home: string, path: string, content: string | Buffer) {
  const file = join(home, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
}

const at = (second: number) => new Date(Date.UTC(2026, 11, 20, 8, 0, second)).toISOString();

const sort = (value: unknown): unknown => Array.isArray(value) ? value.map(sort)
  : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1).map(([key, entry]) => [key, sort(entry)])) : value;
export const digest = (message: object) => hash("sha256", JSON.stringify(sort(message)));

export const CLAUDE = "11111111-1111-4111-8111-111111111111";
export function claude(home: string) {
  const first = { role: "user", content: [{ type: "text", text: "看看 README" }] };
  const call = { type: "tool_use", id: "t1", name: "Read", input: { file_path: "README.md" } };
  const thinking = { type: "thinking", thinking: "先读文件", signature: "x" };
  const result = { type: "tool_result", tool_use_id: "t1", content: "# 示例" };
  const usage = (output: number) => ({ input_tokens: 2, cache_read_input_tokens: 10, cache_creation_input_tokens: 5, output_tokens: output });
  const assistant = (uuid: string, second: number, id: string, ref: string, block: object, output: number) =>
    ({ type: "assistant", uuid, requestRef: ref, timestamp: at(second), message: { id, role: "assistant", model: "claude-demo", content: [block], usage: usage(output) } });
  const request = (id: string, second: number, fields: object) =>
    ({ type: "api-request", id, timestamp: at(second), shapeHash: "shape", params: { model: "claude-demo", max_tokens: 100 }, ...fields });
  put(home, `.claude/projects/-work/${CLAUDE}.jsonl`, lines(
    { type: "user", uuid: "u1", message: { role: "user", content: "看看 README" } },
    { type: "api-request-shape", shapeHash: "shape", shape: { system: [{ type: "text", text: "你是 Agent" }], tools: [{ name: "Read", description: "读文件" }] } },
    { type: "api-request-blob", hash: digest(first), message: first },
    request("r1", 0, { keep: 0, tail: [digest(first)] }),
    assistant("a1", 1, "m1", "r1", thinking, 1),
    assistant("a2", 2, "m1", "r1", call, 30),
    { type: "user", uuid: "u2", message: { role: "user", content: [result] } },
    // 回复和工具结果没有另存正文，要从上面的对话行还原。最后一条谁也对不上。
    request("r2", 3, { base: "r1", keep: 1, cut: { cuts: 1 }, tail: [digest({ role: "assistant", content: [thinking, call] }), digest({ role: "user", content: [result] }), "nothing"] }),
    assistant("a3", 5, "m2", "r2", { type: "text", text: "这是示例项目" }, 8),
    request("r3", 6, { base: "r2", keep: 2, tail: [] }),
  ));
  put(home, `.claude/projects/-work/${CLAUDE}/subagents/agent-x.jsonl`, lines(
    { type: "user", uuid: "s1", message: { role: "user", content: "查一下" } },
    { type: "assistant", uuid: "s2", timestamp: at(4), message: { id: "m3", role: "assistant", model: "claude-small", content: [{ type: "text", text: "查到了" }], usage: usage(3) } },
  ));
  put(home, `.claude/projects/-work/${CLAUDE}/subagents/model-calls/calls.jsonl.record`, lines(
    { type: "attachment", uuid: "c1", timestamp: at(7), attachment: { type: "model_call", source: "compact", sent: { model: "claude-demo" } } },
    { type: "user", uuid: "c2", message: { role: "user", content: "请总结" } },
    { type: "attachment", uuid: "c3", timestamp: at(9), attachment: { type: "model_call", source: "compact", came: { isAnswered: true, usage: usage(20) } } },
  ));
}

export const CODEX = "22222222-2222-4222-8222-222222222222";
export const CODEX_FORK = "33333333-3333-4333-8333-333333333333";
export function codex(home: string) {
  let ordinal = 0;
  const row = (type: string, payload: object, extra: object = {}) => ({ timestamp: at(ordinal), ordinal: ordinal++, type, payload, ...extra });
  const say = (role: string, text: string, sequence: number, through = 0) =>
    row("response_item", { type: "message", role, content: [{ type: role === "assistant" ? "output_text" : "input_text", text }] },
      { metadata: { history_sequence: sequence, sampled_through_sequence: through } });
  const usage = (id: string, input: number, cached: number) =>
    row("token_usage_record", { response_id: id, model: "gpt-demo", usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: 7 } });
  const main = lines(
    row("session_meta", { id: CODEX, session_id: CODEX, base_instructions: { text: "基础说明", provenance: { model: "gpt-other" } } }),
    row("turn_context", { model: "gpt-demo" }),
    row("response_item", { type: "additional_tools", tools: [{ type: "namespace", name: "functions", tools: [{ name: "exec" }, { name: "wait" }] }] }),
    say("developer", "权限说明", 1), say("user", "跑测试", 2),
    row("response_item", { type: "reasoning", summary: [], encrypted_content: "xx" }, { metadata: { history_sequence: 3, sampled_through_sequence: 2 } }),
    row("response_item", { type: "custom_tool_call", name: "exec", call_id: "k", input: "pnpm test" }, { metadata: { history_sequence: 4, sampled_through_sequence: 2 } }),
    usage("resp1", 100, 60),
    row("response_item", { type: "custom_tool_call_output", call_id: "k", output: [{ type: "input_text", text: "全部通过" }] }, { metadata: { history_sequence: 5 } }),
    say("assistant", "通过了", 6, 5), usage("resp2", 150, 100),
  );
  // 旧会话压缩保存。
  put(home, `.codex/sessions/2026/12/20/rollout-2026-12-20T08-00-00-${CODEX}.jsonl.zst`, zstdCompressSync(main));
  const end = ordinal;
  put(home, `.codex/sessions/2026/12/20/rollout-2026-12-20T09-00-00-${CODEX_FORK}.jsonl`, lines(
    row("session_meta", { id: CODEX_FORK, session_id: CODEX_FORK, history_base: { thread_id: CODEX, end_ordinal_exclusive: end - 2 } }),
    row("compacted", { replacement_history: [{ type: "message", role: "user", content: [{ type: "input_text", text: "压缩后的历史" }] }] }),
    say("user", "继续", 7), say("assistant", "好", 8, 7), usage("resp3", 50, 0),
  ));
}

export const PI = "44444444-4444-4444-8444-444444444444";
export function pi(home: string) {
  const message = (id: string, parentId: string | null, second: number, body: object) => ({ type: "message", id, parentId, timestamp: at(second), message: body });
  const usage = { input: 5, output: 6, cacheRead: 7, cacheWrite: 0 };
  put(home, `.pi/agent/sessions/--work--/2026-12-20T08-00-00-000Z_${PI}.jsonl`, lines(
    { type: "session", id: PI, version: 3, cwd: "/work" },
    message("s", null, 0, { role: "system", content: "", sections: { rules: "旧规则", cwd: "/work" }, toolsAdded: [{ name: "bash" }] }),
    message("a", "s", 1, { role: "user", content: [{ type: "text", text: "第一问" }] }),
    message("b", "a", 3, { role: "assistant", model: "pi-demo", timestamp: Date.parse(at(1)), durationMs: 1500, usage, content: [{ type: "text", text: "第一答" }] }),
    // 从第一问之后重新问，前面的回答不在这条支线上。
    message("s2", "a", 4, { role: "system", content: "", sections: { rules: "新规则" } }),
    message("c", "s2", 5, { role: "user", content: [{ type: "text", text: "第二问" }] }),
    { type: "context_edit", id: "e", parentId: "c", timestamp: at(6), targetId: "a", replacement: null },
    message("d", "e", 8, { role: "assistant", model: "pi-demo", timestamp: Date.parse(at(6)), usage, stopReason: "aborted", content: [{ type: "toolCall", name: "bash", arguments: { command: "ls" } }] }),
    { type: "compaction", id: "f", parentId: "d", timestamp: at(9), summary: "前情摘要", firstKeptEntryId: "c" },
    message("g", "f", 11, { role: "assistant", model: "pi-demo", timestamp: Date.parse(at(9)), usage, content: [{ type: "text", text: "完" }] }),
  ));
}

export const AGY = "55555555-5555-4555-8555-555555555555";
export function agy(home: string) {
  const step = (index: number, type: string, fields: object) => ({ step_index: index, type, status: "DONE", created_at: at(index), ...fields });
  put(home, `.gemini/antigravity-cli/brain/${AGY}/.system_generated/logs/transcript_full.jsonl`, lines(
    step(0, "USER_INPUT", { content: "列目录" }),
    step(1, "PLANNER_RESPONSE", { model: "gemini-demo-high", input_tokens: 20, cache_read_tokens: 3, output_tokens: 4, thinking: "想一想", tool_calls: [{ name: "list_dir", args: { path: "." } }] }),
    // 步骤完成的先后和编号不同。
    step(3, "PLANNER_RESPONSE", { content: "没有 token 的旧版本" }),
    step(2, "GENERIC", { content: "a.txt" }),
  ));
}

export const GROK = "66666666-6666-4666-8666-666666666666";
export function grok(home: string) {
  const base = `.grok/sessions/%2Fwork/${GROK}/`;
  put(home, base + "chat_history.jsonl", lines(
    { type: "system", content: "Grok 的系统提示" }, { type: "user", content: [{ type: "text", text: "你好" }] },
    { type: "reasoning", summary: [{ type: "summary_text", text: "打个招呼" }], encrypted_content: "x" },
    { type: "assistant", content: "", model_id: "grok-demo", tool_calls: [{ id: "c", name: "read_file", arguments: "{\"a\":1}" }] },
    { type: "tool_result", tool_call_id: "c", content: "文件内容" }, { type: "assistant", content: "你好！", model_id: "grok-demo" },
  ));
  put(home, base + "tool_definitions.json", JSON.stringify([{ type: "function", function: { name: "read_file", description: "读文件" } }]));
  put(home, base + "events.jsonl", lines({ type: "loop_started", ts: at(1) }, { type: "tool_started", ts: at(3) }, { type: "loop_started", ts: at(4) }, { type: "turn_ended", ts: at(5) }));
  put(home, base + "usage.json", JSON.stringify({ turns: [{ modelCalls: 2, inputTokens: 100, cachedReadTokens: 80, outputTokens: 9 }] }));
}
