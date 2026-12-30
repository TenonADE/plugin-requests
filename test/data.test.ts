import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { UsageRecord, UsageRequest } from "@tenonade/protocol";
import { compare, differences } from "../src/compare.ts";
import { speed, type RequestRow, type ToPage } from "../src/messages.ts";
import { summarize } from "../src/metrics.ts";
import { Panel } from "../src/panel.ts";
import { call, result, turn } from "../src/records/record.ts";
import { rowsFor, type Listed } from "../src/rows.ts";
import { Source } from "../src/source.ts";
import { splitsOf } from "../src/ui/list.ts";
import { CLAUDE, claude, CODEX, codex, GROK, grok, lines, PI, pi, put } from "./fixtures.ts";

const home = mkdtempSync(join(tmpdir(), "tn-requests-data-"));
process.env.HOME = home;
for (const name of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "PI_CODING_AGENT_DIR", "GROK_HOME"]) delete process.env[name];
process.on("exit", () => rmSync(home, { recursive: true, force: true }));
for (const write of [claude, codex, pi, grok]) write(home);

async function open(harness: RequestRow["harness"], id: string) {
  const source = new Source(harness, id);
  await source.refresh();
  return source;
}

const details = ({ entry, previous }: Listed) => compare(entry, entry.parts(), previous);
const usage = (at: number, extra: Partial<UsageRequest> = {}): UsageRecord => ({
  sessionId: "s", runtimeId: "d:pi:default", runId: "r", nativeSessionId: PI,
  request: { at, model: "pi-demo", inputTokens: 5, outputTokens: 6, cacheReadTokens: 7, durationMs: 1000 + at, firstTokenMs: at, ...extra },
});

test("相邻相同 token 按顺序补时，缺一条不猜，缺少用量时保留原耗时", async () => {
  const source = await open("pi", PI);
  const all = [usage(10), usage(20), usage(30)];
  const rows = rowsFor(source, 0, all).map(r => r.row);
  assert.deepEqual(rows.map(row => [row.ms, row.firstTokenMs, row.approximate]), [[1010, 10, undefined], [1020, 20, undefined], [1030, 30, undefined]]);
  assert.deepEqual(rowsFor(source, 0, all.slice(1)).map(r => [r.row.ms, r.row.firstTokenMs]), [[1500, undefined], [2000, undefined], [2000, undefined]]);
  assert.deepEqual(rowsFor(source, 0, []).map(r => r.row.approximate), [undefined, true, true]);
});

test("漏记、模型不同、次序冲突和多次合计不串行", async () => {
  const source = await open("codex", CODEX);
  const a = usage(1, { model: "gpt-demo", inputTokens: 40, cacheReadTokens: 60, outputTokens: 7 });
  const b = usage(2, { model: "gpt-demo", inputTokens: 50, cacheReadTokens: 100, outputTokens: 7 });
  const waits = (...records: UsageRecord[]) => rowsFor(source, 0, records).map(r => r.row.firstTokenMs);
  assert.deepEqual(waits(b), [undefined, 2]);
  assert.deepEqual(waits(b, a), [undefined, undefined]);
  assert.deepEqual(waits({ ...a, request: { ...a.request, model: "other" } }, b), [undefined, 2]);
  assert.deepEqual(waits({ ...a, request: { ...a.request, calls: 2 } }, b), [undefined, 2]);
  const grok = await open("grok", GROK);
  const aggregate = usage(8, { inputTokens: 20, cacheReadTokens: 80, outputTokens: 9, model: "grok-demo" });
  assert.equal(rowsFor(grok, 0, [aggregate])[1]!.row.firstTokenMs, undefined);
});

test("速度只计至少 500ms 的生成时间，整组按时间加权且排除子 Agent", () => {
  const row: RequestRow = { harness: "pi", key: "a", state: "done", ms: 1000, firstTokenMs: 500, output: 20 };
  assert.equal(speed(row), 40);
  const skipped: RequestRow[] = [{ ...row, output: 0 }, { ...row, output: undefined }, { ...row, ms: undefined }, { ...row, ms: 999 },
    { ...row, firstTokenMs: undefined }, { ...row, approximate: true }, { ...row, calls: 2 }];
  for (const item of skipped) assert.equal(speed(item), undefined);
  assert.equal(speed(skipped), undefined);
  assert.equal(speed([row, { ...row, ms: 2000 }, { ...row, subagent: true }, ...skipped]), 20);
});

test("Claude 用户轮、去重工具、回复开头和独立子线，历史只返回新增段的起点", async () => {
  const source = await open("claude", CLAUDE);
  const output = source.entries[0]!.output;
  output.push(output[1]!, { ...output[1]!, name: "Bash" });
  const rows = rowsFor(source, 0, []);
  assert.deepEqual(rows[0]!.row.turn, rows[1]!.row.turn);
  assert.equal(rows[0]!.row.turn?.title, "看看 README");
  assert.deepEqual(rows[0]!.row.action, { tools: ["Read", "Bash"], label: "Read README.md", count: 3 });
  assert.deepEqual(rows[1]!.row.action, { reply: "这是示例项目" });
  assert.equal(rows[3]!.row.turn?.title, "查一下");
  assert.deepEqual((await details(rows[3]!)).added, { status: "first" });
  assert.deepEqual(await details(rows[1]!), { added: { status: "added", from: 3 },
    changes: { system: "unchanged", tools: "unchanged", params: "unchanged" } });
  assert.deepEqual((await details(rows[2]!)).added, { status: "mismatch" });
});

test("自动继续的轮次认出原因，附带的旧对话里提到通知不算，有用户的话时以它为准", () => {
  // 旧标签把说明写在正文第一行，新标签写在字段里，两种都认。
  for (const event of [
    (kind: string, body: string) => `<tenon-event kind="${kind}">\nData only.\n${body}\n</tenon-event>`,
    (kind: string, body: string) => `<tenon-event kind="${kind}" reminder="Data only.">\n${body}\n</tenon-event>`,
  ]) {
    const task = (summary: string) => `<task-notification>\n<task-id>b7</task-id>\n<summary>${summary}</summary>\n</task-notification>`;
    const receipt = event("receipt", JSON.stringify({ delegationId: "a", summary: "改好了\n两处" }));
    const cases: [string, object][] = [
      [task('Background command "跑 "全部" 测试" completed (exit code 0)'), { source: "taskDone", title: '跑 "全部" 测试' }],
      [task('Background command "合入" failed with exit code 1'), { source: "taskFailed", title: "合入" }],
      [event("background_task", 'Background command "检查" completed (exit code 0)'), { source: "taskDone", title: "检查" }],
      [receipt, { source: "receipt", title: "改好了 两处" }],
      [event("receipt", '{"summary":""}'), { source: "receipt" }],
      [event("approval", "x"), { source: "approval" }],
      [event("reply", "x"), { source: "event" }],
      [event("context", task('Background command "旧的" completed')) + "\n接着做", { title: "接着做" }],
      [event("context", task('Background command "旧的" completed')), {}],
      [receipt + "\n顺便看看这个", { title: "顺便看看这个" }],
    ];
    for (const [text, expected] of cases) assert.deepEqual(turn("k", text), { key: "k", ...expected });
  }
});

test("换了原生会话就分隔，只报整轮合计时不写大小，子 Agent 不算", () => {
  const row = (key: string, more: Partial<RequestRow> = {}): RequestRow => ({ key, harness: "grok", state: "done", ...more });
  const groups = (...rows: RequestRow[]) => rows.map(row => ({ key: row.key, rows: [row] }));
  assert.deepEqual([...splitsOf(groups(row("0:a", { input: 9, calls: 3 }), row("2:s", { subagent: true }), row("0:b"), row("1:a", { input: 5, calls: 2 })))],
    [["1:a", { harness: "grok", same: true }]]);
  assert.deepEqual([...splitsOf(groups(row("0:a", { input: 9, cacheRead: 1 }), row("1:a", { input: 5 }), row("1:b", { input: 6 }), row("2:a", { harness: "pi", input: 2 })))],
    [["1:a", { harness: "grok", same: true, sizes: [10, 5] }], ["2:a", { harness: "pi", same: false, sizes: [6, 2] }]]);
});

test("调用的说明依次取 Agent 写的说明、命令和对象，结果沿用，认不出时留空", () => {
  const ref = { file: "", offset: 0, length: 0, path: [] };
  const label = (name: string, input: Parameters<typeof call>[0]) => call(input, ref, name).label;
  assert.equal(label("Bash", { command: "ls", description: "列目录" }), "列目录");
  assert.equal(label("shell", { command: ["git", "status"] }), "git status");
  assert.equal(label("exec_command", '{"cmd":"pnpm test"}'), "pnpm test");
  assert.equal(label("Edit", { file_path: "/a/b.ts" }), "Edit b.ts");
  assert.equal(label("Grep", { pattern: "x" }), "Grep x");
  assert.equal(label("exec", "const a = 1"), undefined);
  assert.equal(label("wait", {}), undefined);
  assert.deepEqual(result("好", ref, call({ path: "a.ts" }, ref, "read")).label, "read a.ts");
});

test("Pi 分支改写、压缩和推断提示，缺参数不可比较", async () => {
  const rows = rowsFor(await open("pi", PI), 1, []);
  assert.deepEqual(rows.map(r => r.row.turn?.title), ["第一问", "第二问", "第二问"]);
  assert.notEqual(rows[0]!.row.turn?.key, rows[1]!.row.turn?.key);
  assert.equal(rows[1]!.row.turn?.key, rows[2]!.row.turn?.key);
  assert.deepEqual(await details(rows[1]!), { added: { status: "mismatch" },
    changes: { system: "changed", tools: "unchanged", params: "unknown" } });
  assert.equal((await details(rows[2]!)).added.status, "compacted");
  assert.deepEqual(rows[2]!.entry.parts().history.notes, ["inferred"]);
});

test("大输入后命中不足两成才标，排除换模型、压缩、未上报和子 Agent", async () => {
  const id = "cache";
  const rows = [
    [8100, 0], [10000, 0], [10000, 2000], [10000, 1999], [10000, 0, "next"], [10000, undefined], [10000, 0],
  ].map(([input, cached, model], i) => ({ type: "token_usage_record", payload: { response_id: String(i), model: model ?? "m",
    usage: { input_tokens: input, cached_input_tokens: cached } } }));
  const user = (text: string, order?: number) => ({ type: "response_item", payload: { type: "message", role: "user", content: [{ text }] },
    metadata: { client_authored: false, user_input_order: order } });
  put(home, ".codex/sessions/rollout-cache.jsonl", lines(
    { type: "event_msg", payload: { type: "task_started", turn_id: "t" } }, user("环境说明"),
    user('<tenon-event kind="task">\n系统说明\n目标\n</tenon-event>', 0), rows[0], user("补充", 1),
    ...rows.slice(1), { type: "compacted", payload: {} }, rows[1],
  ));
  const source = await open("codex", id);
  const listed = rowsFor(source, 0, []);
  assert.deepEqual(listed.map(r => r.row.cacheMiss ?? false), [false, false, false, true, false, false, false, false]);
  assert.ok(listed.every(r => r.row.turn?.title === "目标"));
  assert.equal((await details(listed.at(-1)!)).added.status, "compacted");
  assert.ok(rowsFor(source, 0, [], true).every(r => !r.row.cacheMiss));
});

test("委派任务的标题只取正文，新旧标签都认", async () => {
  const { turn } = await import("../src/records/record.ts");
  for (const open of ['<tenon-event kind="task">\n系统说明', '<tenon-event kind="message" from="peer" fromTitle="a &gt; b" reminder="系统说明">']) {
    assert.equal(turn("t", open + "\n目标\n第二行\n</tenon-event>").title?.startsWith("目标"), true);
  }
  assert.deepEqual(turn("t", '<tenon-event kind="receipt" reminder="系统说明">\n回执\n</tenon-event>'), { key: "t" });
});

test("比较完整工具定义和参数，忽略键序与压缩范围，保留 effort 变化", async () => {
  const shape = (shapeHash: string, suffix: string) => ({ type: "api-request-shape", shapeHash,
    shape: { system: [{ text: "相同" }], tools: [{ name: "Read", description: "a".repeat(300) + suffix }] } });
  const req = (id: string, params: object) => ({ type: "api-request", shapeHash: id, id, params });
  put(home, ".claude/projects/-work/change.jsonl", lines(
    shape("a", "a"), req("a", { model: "m", output_config: { effort: "high" }, turns: [1], digest: "a" }),
    shape("b", "b"), req("b", { output_config: { effort: "high" }, model: "m", turns: [2], from: 2, cutDigest: "b" }),
    { type: "system", subtype: "compact_boundary" }, shape("c", "b"), req("c", { model: "m", output_config: { effort: "low" } }),
  ));
  const rows = rowsFor(await open("claude", "change"), 0, []);
  assert.deepEqual((await details(rows[1]!)).changes, { system: "unchanged", tools: "changed", params: "unchanged" });
  const tool = await differences(rows[1]!.entry, rows[0]!.entry);
  assert.equal(tool.items.length, 1);
  assert.equal(tool.items[0]!.path, "Read.description");
  assert.match(tool.items[0]!.after!, /^…a+b$/);
  assert.deepEqual(await differences(rows[2]!.entry, rows[1]!.entry), {
    items: [{ section: "params", path: "output_config.effort", before: "high", after: "low" }], more: false,
  });
  assert.deepEqual(await details(rows[2]!), { added: { status: "compacted" },
    changes: { system: "unchanged", tools: "unchanged", params: "changed" } });
});

test("跳转等待首读，加载范围外的请求，按入库顺序增量补时，找不到或跨会话返回 null", async t => {
  const id = "long";
  const size = 505;
  const records = Array.from({ length: size }, (_, i) => ({ ...usage(1000 + i, { inputTokens: i }), nativeSessionId: id }));
  put(home, ".pi/agent/sessions/--work--/date_long.jsonl", lines(...records.map((_, i) => ({
    type: "message", id: String(i), parentId: i ? String(i - 1) : null, timestamp: i, message: {
      role: "assistant", model: "pi-demo", content: [{ type: "text", text: "好" }], usage: { input: i, output: 6, cacheRead: 7 },
    },
  }))));
  // 最后一条用量晚于文件，且 at 比上一条更早。
  const latest = records.pop()!;
  latest.request.at = 50;
  const page = records.toReversed();
  const gate = Promise.withResolvers<void>();
  const messages: ToPage[] = [];
  const limits: number[] = [];
  const panel = new Panel({
    push: async message => { messages.push(message); },
    log: error => assert.fail(error),
    request: async command => {
      if (command.type === "GetSnapshot") return { entities: [] };
      assert.equal(command.type, "ListUsageRequests");
      await gate.promise;
      const limit = command.limit!;
      limits.push(limit);
      const start = Number(command.cursor ?? 0);
      return { requests: page.slice(start, start + limit), nextCursor: start + limit < page.length ? String(start + limit) : undefined };
    },
  }, { sessionId: "s", cwd: home });
  t.after(() => panel.close());
  async function locate(at: number, key: string | null, sessionId = "s") {
    await panel.receive({ type: "locate", id: 1, target: { type: "request", sessionId, runId: "r", at } });
    assert.deepEqual(messages.pop(), { type: "located", id: 1, key });
  }
  const first = locate(1503, "0:503");
  assert.deepEqual(messages.map(m => m.type), ["reading"]);
  gate.resolve();
  await first;
  const lists = () => messages.filter(m => m.type === "list");
  assert.equal(lists()[0]!.rows.length, 100);
  await locate(1502, "0:502");
  assert.equal(lists().length, 1);
  await locate(1000, "0:0");
  assert.deepEqual(lists().slice(1).map(m => [m.rows.length, m.more]), [[500, true], [5, undefined]]);
  assert.equal(lists()[1]!.rows[0]!.key, "0:0");
  await locate(1000, null, "other");
  assert.deepEqual(limits, [500, 500]);
  page.unshift(latest);
  await locate(50, "0:504");
  assert.equal(lists().at(-1)!.rows.at(-1)!.firstTokenMs, 1504);
  await locate(99999, null);
  assert.deepEqual(limits, [500, 500, 32, 32]);
});

test("加载更早的请求后新增两条仍保留原起点，Grok 重写变短时只显示剩余请求", async t => {
  const write = (count: number) => put(home, ".grok/sessions/work/window/chat_history.jsonl",
    lines(...Array.from({ length: count }, () => ({ type: "assistant", content: "好" }))));
  write(110);
  let rows: RequestRow[] = [];
  const panel = new Panel({
    push: async message => { if (message.type === "list") rows = message.rows; },
    log: error => assert.fail(error),
    request: async command => command.type === "GetSnapshot"
      ? { entities: [{ type: "Run", runtimeId: "d:grok:default", nativeSessionId: "window" }] } : { requests: [] },
  }, { sessionId: "s", cwd: home });
  t.after(() => panel.close());
  const refresh = () => panel.receive({ type: "locate", id: 1, target: { type: "request", sessionId: "s", runId: "r", at: 1 } });
  await refresh();
  assert.equal(rows.length, 100);
  await panel.receive({ type: "list", limit: 105 });
  assert.equal(rows[0]!.key, "0:5");
  write(112);
  await refresh();
  assert.equal(rows[0]!.key, "0:5");
  assert.equal(rows.at(-1)!.key, "0:111");
  write(3);
  await refresh();
  assert.deepEqual(rows.map(row => row.key), ["0:0", "0:1", "0:2"]);
});

test("主线与子 Agent 只匹配各自的用量，计时不全不推算速度", async () => {
  const source = await open("claude", CLAUDE);
  const record = (at: number, extra: Partial<UsageRequest>) => usage(at, { model: "claude-demo",
    inputTokens: 2, cacheReadTokens: 10, cacheWriteTokens: 5, ...extra });
  const rows = rowsFor(source, 0, [
    record(10, { outputTokens: 30, durationMs: undefined }),
    record(20, { outputTokens: 8, firstTokenMs: undefined }),
    record(30, { model: "claude-small", subagent: true, outputTokens: undefined }),
  ]);
  assert.deepEqual(rows.slice(0, 2).map(({ row }) => [row.ms, row.firstTokenMs, speed(row)]),
    [[2000, 10, undefined], [1020, undefined, undefined]]);
  assert.equal(rows[3]!.row.firstTokenMs, 30);
  const grok = rowsFor(await open("grok", GROK), 1, []);
  const { input, output, count, partial } = summarize({ key: "g", rows: grok.map(e => e.row) });
  assert.deepEqual([input, output, count, partial], [100, 9, 2, false]);
  // 跳过上一次的回复，从工具结果开始。
  assert.deepEqual((await details(grok[1]!)).added, { status: "added", from: 3 });
  assert.deepEqual(grok[1]!.entry.parts().history.notes, ["inferred"]);
});

test("大快照退回最近一页，沿用父轮次和用户标题，不用子线程的时间推断归属", async t => {
  const limits: (number | undefined)[] = [];
  const messages: ToPage[] = [];
  const panel = new Panel({
    log: assert.fail, push: async message => { messages.push(message); },
    request: async command => {
      if (command.type === "GetSnapshot") {
        limits.push(command.limit);
        if (!command.limit) throw new Error("Snapshot exceeds 1 MiB");
        return { entities: [{ type: "Turn", id: "t", text: "", startedAt: 100, endedAt: 3100 }],
          items: [{ type: "userMessage", turnId: "t", text: "用户标题" }],
          outsideItems: [{ type: "subagent", turnId: "t", childSessionId: "child", task: "核对" }] };
      }
      return { requests: [{ ...usage(10), runtimeId: "d:codex:default", childSessionId: "child", nativeSessionId: CODEX }] };
    },
  }, { sessionId: "s", cwd: home });
  t.after(() => panel.close());
  await panel.receive({ type: "list", limit: 100 });
  assert.deepEqual(limits, [undefined, 500]);
  const message = messages.find(m => m.type === "list")!;
  assert.equal(message.rows.length, 2);
  for (const row of message.rows) {
    assert.deepEqual([row.turn?.title, row.child?.title, row.turn?.key], ["用户标题", "核对", "t"]);
    assert.equal(row.firstTokenMs, undefined);
  }
});
