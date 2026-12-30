import assert from "node:assert/strict";
import { test } from "node:test";
import type { Snapshot } from "@tenonade/protocol";
import { BasicFeed } from "../src/basic.ts";
import type { BasicMessage, RequestRow, ToPage, ToProcess } from "../src/messages.ts";
import { elapsed, groupsOf, summarize } from "../src/metrics.ts";
import { Panel } from "../src/panel.ts";
import type { Listed } from "../src/rows.ts";
import { linkTurns, TurnIndex } from "../src/turns.ts";

const make = (key: string, patch: Partial<RequestRow> = {}): RequestRow => ({
  harness: "codex", key, at: 100, turn: { key: "raw", title: "优化列表" }, input: 10, cacheRead: 90, output: 12,
  state: "done", firstTokenMs: 500, ms: 1500, ...patch,
});

test("一轮同时跑两条原生子线，消耗全算，主线独立测速，时间按父轮起止", () => {
  const index = new TurnIndex({
    entities: [{ type: "Turn", id: "t", text: "优化列表", startedAt: 100, endedAt: 40100, status: "completed" }],
    items: [
      ...["a", "b"].map(childSessionId => ({ type: "subagent", childSessionId, turnId: "t", task: "子任务" + childSessionId, startedAt: 500, endedAt: 35000 })),
      { type: "tool", turnId: "t", startedAt: 500, endedAt: 1200 }, { type: "question", turnId: "t", startedAt: 650, endedAt: 700 },
    ],
  } as unknown as Snapshot);
  const entries = [21, 12, 14].flatMap((count, n) => Array.from({ length: count }, (_, i) => {
    const child = ["", "a", "b"][n]!;
    const row = make(n + ":" + i, n ? { turn: { key: child }, subagent: true, ms: 2300, firstTokenMs: 300, output: 200 } : {});
    // 每个来源只有部分用量可精确配对。其余由同源的唯一父轮补齐。
    return { row, usage: i ? undefined : { turnId: child || "t", childSessionId: child || undefined } } as Listed;
  }));
  linkTurns(entries, index);
  const groups = groupsOf(entries.map(e => e.row));
  assert.equal(groups.length, 1);
  const summary = summarize(groups[0]!);
  assert.deepEqual([summary.count, summary.input, summary.output, summary.hit, summary.first, summary.speed, summary.ms],
    [47, 4700, 5452, .9, 500, 12, 40000]);
  assert.deepEqual(summary.lanes.map(lane => [lane.title, lane.count]), [[undefined, 21], ["子任务a", 12], ["子任务b", 14]]);
  assert.equal(summary.points.length, 21);
  assert.deepEqual(entries.flatMap(item => item.row.intervals ?? []).map(span => span.kind), ["tool", "approval"]);
});

test("可测首字单独取中位数，过短生成和缺首字不估算 TPS，自动继续与未关联的子任务分开", () => {
  const rows = [make("1"), make("2", { firstTokenMs: 1300 }), make("3", { firstTokenMs: undefined, ms: 14 }),
    make("4", { firstTokenMs: 800, ms: 800 }), make("5", { firstTokenMs: 100, ms: 2100 })];
  const summary = summarize({ key: "t", rows });
  assert.equal(summary.first, 500);
  assert.equal(summary.speed, 8);
  assert.equal(elapsed(rows), 2100);
  const entries = [make("main"), make("auto", { turn: { key: "notice", source: "approval" } }),
    make("orphan", { subagent: true, child: { key: "x" }, turn: undefined })].map(row => ({ row }) as Listed);
  linkTurns(entries);
  assert.deepEqual(groupsOf(entries.map(e => e.row)).map(summarize).map(s => [s.source, s.subagent]),
    [[undefined, false], ["approval", false], [undefined, true]]);
});

test("手机只收短编号和摘要，展开传白名单字段，重复刷新、追加、收起和重开均按变化推送", async () => {
  const feed = new BasicFeed();
  const messages: BasicMessage[] = [];
  const turn = { key: "/private/raw/secret", title: "看下项目" };
  const rows = [make("raw-id", { turn, action: { tools: ["Bash"], label: "secret command" } }),
    make("child", { turn, subagent: true, action: { reply: "secret reply" }, child: { key: "agent-id", title: "secret instructions" } })];
  const update = async () => {
    await feed.update(rows, async message => { messages.push(message); });
    assert.doesNotMatch(JSON.stringify(messages), /secret|raw-id|agent-id|private|intervals/);
  };
  await update();
  assert.equal(messages.length, 1);
  const first = messages.pop()!;
  assert.equal(first.type, "summary");
  assert.equal(first.updated[0]!.title, "看下项目");
  const key = first.keys![0]!;
  feed.expand(key, true);
  await update();
  const steps = messages.pop()!;
  assert.equal(steps.type, "steps");
  assert.equal(steps.rows[0]!.tool, "Bash");
  assert.equal(steps.rows[1]!.reply, true);
  assert.equal(steps.rows[1]!.child, 1);
  assert.equal(first.updated[0]!.lanes[1]!.child, 1);
  await update();
  assert.equal(messages.length, 0);
  rows.push(make("new", { turn }));
  await update();
  assert.deepEqual(messages.map(m => m.type === "steps" ? [m.start, m.rows.length] : m.keys), [undefined, [2, 1]]);
  messages.length = 0;
  feed.expand(key, false);
  rows.push(make("last", { turn }));
  await update();
  assert.deepEqual(messages.map(m => m.type), ["summary"]);
  feed.expand(key, true);
  await update();
  assert.equal(messages.at(-1)!.type, "steps");
  messages.length = 0;
  // 收起和再次展开之间不一定有一次推送，客户端已经清除了上一次的操作。
  feed.expand(key, false);
  feed.expand(key, true);
  await update();
  assert.equal(messages[0]?.type, "steps");
  if (messages[0]?.type === "steps") assert.equal(messages[0].start, 0);
});

test("即使直接给基础面板发消息，也不会返回桌面请求详情或原始行", async t => {
  const out: ToPage[] = [];
  const panel = new Panel({ request: async command => command.type === "GetSnapshot" ? { entities: [] } : { requests: [] },
    log: assert.fail, push: async message => { out.push(message); } }, { sessionId: "s", cwd: "/work" }, true);
  t.after(() => panel.close());
  await panel.receive({ type: "list", limit: 20 });
  for (const type of ["detail", "diff", "items", "text", "lines", "line", "search", "locate", "reveal"]) {
    await panel.receive({ type, id: 1, key: "1" } as ToProcess);
  }
  assert.deepEqual(out.map(m => m.type), ["reading", "summary"]);
});
