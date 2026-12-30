import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { after, test } from "node:test";
import { decodePluginManifest } from "@tenonade/protocol/plugin-manifest";
import { decodePluginRpc } from "@tenonade/protocol/plugin-rpc";
import type { Harness, Reply, Section, ToPage, ToProcess } from "../src/messages.ts";
import { contents, Source } from "../src/source.ts";
import { AGY, agy, CLAUDE, claude, CODEX, CODEX_FORK, codex, digest, GROK, grok, lines, PI, pi, put } from "./fixtures.ts";

const home = mkdtempSync(join(tmpdir(), "tn-requests-"));
process.env.HOME = home;
for (const name of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "PI_CODING_AGENT_DIR", "ANTIGRAVITY_HOME", "GROK_HOME"]) delete process.env[name];
process.on("exit", () => rmSync(home, { recursive: true, force: true }));
for (const write of [claude, codex, pi, agy, grok]) write(home);

async function open(harness: Harness, id: string) {
  const source = new Source(harness, id);
  await source.refresh();
  const rows = source.entries.map(({ row }) => row);
  const read = async (index: number, section: Section) => {
    const { items } = source.entries[index]!.parts()[section];
    const texts: string[] = items.map(() => "");
    for await (const { index, text } of contents(items)) texts[index] = text;
    return texts;
  };
  const notes = (index: number, section: Section) => source.entries[index]!.parts()[section].notes;
  return { source, rows, read, notes };
}

test("清单只贡献按需启动的面板和用量查询，不注入内容", () => {
  const manifest = decodePluginManifest(JSON.parse(readFileSync("tenon-plugin.json", "utf8")));
  assert.equal(manifest.activation, "onDemand");
  assert.deepEqual(Object.keys(manifest.contributes), ["usageHistory", "panels"]);
});

test("Claude：按请求清单还原，没有另存的消息用摘要对上，对不上的标明没有原文", async () => {
  const { source, rows, read, notes } = await open("claude", CLAUDE);
  assert.deepEqual(rows.map(({ key, state, output, ms, subagent, compact }) => ({ key, state, output, ms, subagent, compact })), [
    { key: "r1", state: "done", output: 30, ms: 2000, subagent: undefined, compact: undefined },
    { key: "r2", state: "done", output: 8, ms: 2000, subagent: undefined, compact: undefined },
    { key: "r3", state: "open", output: undefined, ms: undefined, subagent: undefined, compact: undefined },
    { key: "m3", state: "done", output: 3, ms: undefined, subagent: true, compact: undefined },
    { key: "c1", state: "done", output: 20, ms: 2000, subagent: undefined, compact: true },
  ]);
  assert.deepEqual([rows[0]!.input, rows[0]!.cacheRead, rows[0]!.cacheWrite], [2, 10, 5]);
  assert.deepEqual(await read(0, "system"), ["你是 Agent"]);
  assert.equal(source.entries[0]!.parts().tools.items[0]!.name, "Read");
  assert.deepEqual(await read(0, "history"), ["看看 README"]);
  assert.deepEqual(await read(0, "output"), ["先读文件", JSON.stringify({ file_path: "README.md" }, null, 2)]);
  assert.deepEqual(await read(1, "history"), ["看看 README", "先读文件", JSON.stringify({ file_path: "README.md" }, null, 2), "# 示例", ""]);
  assert.deepEqual(source.entries[1]!.parts().history.items.map(({ kind, name }) => name ?? kind), ["user", "thinking", "Read", "Read", "missing"]);
  assert.deepEqual(notes(1, "history"), ["placeholders"]);
  assert.deepEqual(await read(2, "history"), ["看看 README", "先读文件", JSON.stringify({ file_path: "README.md" }, null, 2)]);
  assert.deepEqual(notes(2, "output"), ["noReply"]);
  // 旧格式没有清单，不能当成确切发送的内容。
  assert.deepEqual([notes(3, "system"), notes(3, "history")], [["absent"], ["inferred"]]);
  assert.deepEqual([await read(4, "history"), notes(4, "history")], [["请总结"], ["range"]]);
});

test("Claude：从旧记录续聊时，首条请求清单可以引用之前的用户和助手消息", async () => {
  const id = "resumed";
  const user = { role: "user", content: [{ type: "text", text: "原来的问题" }] };
  const assistant = { role: "assistant", content: [{ type: "text", text: "第一段" }, { type: "text", text: "第二段" }] };
  const file = put(home, `.claude/projects/-work/${id}.jsonl`, lines(
    { type: "user", message: user },
    ...assistant.content.map(block => ({ type: "assistant", message: { id: "m", role: "assistant", content: [block] } })),
  ));
  const { source, read } = await open("claude", id);
  appendFileSync(file, lines({ type: "api-request", id: "r", params: {}, tail: [digest(user), digest(assistant)] }));
  await source.refresh();
  assert.deepEqual(await read(1, "history"), ["原来的问题", "第一段", "第二段"]);
});

test("Claude：清单引用的前一次请求不在文件里时，沿用的几条标为没有原文", async () => {
  const id = "77777777-7777-4777-8777-777777777777";
  put(home, `.claude/projects/-work/${id}.jsonl`, lines({ type: "api-request", id: "r", base: "gone", keep: 2, tail: ["x"], params: {} }));
  const { source } = await open("claude", id);
  assert.deepEqual(source.entries[0]!.parts().history.items.map(({ kind }) => kind), ["missing", "missing", "missing"]);
});

test("Codex：读压缩过的旧会话，工具结果不算进它之前的请求", async () => {
  const { source, rows, read, notes } = await open("codex", CODEX);
  assert.deepEqual(rows.map(({ key, input, cacheRead, output, model, approximate }) => ({ key, input, cacheRead, output, model, approximate })), [
    { key: "resp1", input: 40, cacheRead: 60, output: 7, model: "gpt-demo", approximate: true },
    { key: "resp2", input: 50, cacheRead: 100, output: 7, model: "gpt-demo", approximate: true },
  ]);
  assert.deepEqual([await read(0, "system"), notes(0, "system")], [["基础说明"], ["otherModel"]]);
  assert.deepEqual(source.entries[0]!.parts().tools.items.map(({ name }) => name), ["functions.exec", "functions.wait"]);
  assert.deepEqual(await read(0, "history"), ["权限说明", "跑测试"]);
  assert.deepEqual([await read(0, "output"), notes(0, "output")], [["pnpm test"], ["encrypted"]]);
  assert.deepEqual(await read(1, "history"), ["权限说明", "跑测试", "pnpm test", "全部通过"]);
  assert.deepEqual(await read(1, "output"), ["通过了"]);
});

test("Codex：分叉接上原会话的内容，压缩后换成新的历史", async () => {
  const { rows, read } = await open("codex", CODEX_FORK);
  assert.deepEqual(rows.map(({ key }) => key), ["resp3"]);
  assert.deepEqual(await read(0, "history"), ["压缩后的历史", "继续"]);
  assert.equal((await read(0, "tools")).length, 2);
});

test("Pi：沿支线取历史，应用系统提示更新、事后修改和压缩", async () => {
  const { rows, read, notes } = await open("pi", PI);
  assert.deepEqual(rows.map(({ ms, state, input, cacheRead }) => ({ ms, state, input, cacheRead })), [
    { ms: 1500, state: "done", input: 5, cacheRead: 7 }, { ms: 2000, state: "failed", input: 5, cacheRead: 7 }, { ms: 2000, state: "done", input: 5, cacheRead: 7 },
  ]);
  assert.deepEqual([await read(0, "system"), await read(0, "history"), notes(0, "history")], [["旧规则", "/work"], ["第一问"], ["inferred"]]);
  assert.deepEqual([await read(1, "system"), await read(1, "history")], [["新规则", "/work"], ["第二问"]]);
  assert.deepEqual(await read(2, "history"), ["前情摘要", "第二问", JSON.stringify({ command: "ls" }, null, 2)]);
});

test("agy：按步骤编号排列，没有系统提示和工具清单就写明没有", async () => {
  const { rows, read, notes } = await open("agy", AGY);
  assert.deepEqual(rows.map(({ key, input, model }) => ({ key, input, model })), [{ key: "1", input: 20, model: "gemini-demo-high" }, { key: "3", input: undefined, model: undefined }]);
  assert.deepEqual([notes(0, "system"), notes(0, "tools"), notes(0, "params")], [["absent"], ["absent"], ["absent"]]);
  assert.deepEqual(await read(1, "history"), ["列目录", "想一想", JSON.stringify({ path: "." }, null, 2), "a.txt"]);
});

test("Grok：token 记在每轮最后一次请求上，次数对不上时不填", async () => {
  const { rows, read, notes, source } = await open("grok", GROK);
  assert.deepEqual(rows.map(({ ms, input, cacheRead, calls }) => ({ ms, input, cacheRead, calls })), [
    { ms: 2000, input: undefined, cacheRead: undefined, calls: undefined }, { ms: 1000, input: 20, cacheRead: 80, calls: 2 },
  ]);
  assert.deepEqual([await read(0, "system"), await read(0, "history"), await read(0, "output")], [["Grok 的系统提示"], ["你好"], ["打个招呼", "{\"a\":1}"]]);
  assert.deepEqual(notes(1, "output"), ["turnTotal"]);
  assert.equal(source.entries[0]!.parts().tools.items[0]!.name, "read_file");
  assert.match((await read(0, "tools"))[0]!, /读文件/);

  put(home, `.grok/sessions/%2Fwork/${GROK}/usage.json`, JSON.stringify({ turns: [{ modelCalls: 5, inputTokens: 100 }] }));
  const other = await open("grok", GROK);
  assert.deepEqual(other.rows.map(({ input }) => input), [undefined, undefined]);
  grok(home);
});

test("认不出的行计数并保留原文，追加的内容接着读，写了一半的行等写完", async () => {
  const id = "88888888-8888-4888-8888-888888888888";
  const file = put(home, `.gemini/antigravity-cli/brain/${id}/.system_generated/logs/transcript.jsonl`, lines("不是 JSON", { surprise: true }));
  const { source } = await open("agy", id);
  assert.deepEqual(source.row.files.map(({ lines, bad }) => ({ lines, bad })), [{ lines: 2, bad: 2 }]);
  assert.equal(await source.raw(0, 0), "不是 JSON");
  assert.deepEqual((await source.lines(0, 0, 10)).items.map(({ preview }) => preview), ["不是 JSON", "{\"surprise\":true}"]);
  const row = JSON.stringify({ step_index: 0, type: "PLANNER_RESPONSE", status: "DONE", content: "好" });
  appendFileSync(file, row.slice(0, 20));
  await source.refresh();
  assert.equal(source.entries.length, 0);
  appendFileSync(file, row.slice(20) + "\n");
  assert.equal(await source.refresh(), true);
  assert.equal(source.entries.length, 1);
  assert.equal(await source.refresh(), false);
  // 整个重写后从头读。
  writeFileSync(file, row + "\n");
  await source.refresh();
  assert.deepEqual([source.entries.length, source.row.files[0]!.bad], [1, 0]);
});

test("会话 ID 不能用来拼出别处的路径", async () => {
  assert.deepEqual((await open("agy", "../../x")).source.row.files, []);
});

// 用例失败时没走到 stop，留下的进程会让测试一直不退出。
const children: ChildProcess[] = [];
after(() => children.forEach(child => child.kill()));

interface Options { context?: object; request?: (command: { type: string; cursor?: string | number }) => object }

function start({ context = { cwd: "/work" }, request = () => ({ type: "UsageRequestPage", requests: [] }) }: Options = {}) {
  const child = spawn(process.execPath, [resolve("src/main.ts")], { cwd: home, env: { PATH: process.env.PATH, HOME: home }, stdio: ["pipe", "pipe", "inherit"] });
  children.push(child);
  const write = (frame: object) => child.stdin.write(JSON.stringify(decodePluginRpc({ jsonrpc: "2.0", ...frame })) + "\n");
  const received: ToPage[] = [];
  let wake = () => {};
  createInterface({ input: child.stdout }).on("line", line => {
    const message = decodePluginRpc(JSON.parse(line));
    if (!("method" in message)) return;
    if (message.method === "host.panelMessage") {
      received.push(message.params.payload as object as ToPage);
      write({ id: message.id, result: null });
      wake();
    } else if (message.method === "host.request") {
      const { command } = message.params;
      try {
        write({ id: message.id, result: request(command) });
      } catch (error) {
        write({ id: message.id, error: { code: -32001, message: (error as Error).message } });
      }
    }
  });
  write({ id: 1, method: "initialize", params: { api: 1, dataDir: home } });
  write({ id: 2, method: "panel.open", params: { streamId: "p", viewId: "requests", context: { sessionId: "s", locale: "zh", ...context } } });
  async function next<T extends ToPage["type"]>(type: T): Promise<Extract<ToPage, { type: T }>> {
    for (;;) {
      const at = received.findIndex(message => message.type === type);
      if (at >= 0) return received.splice(at, 1)[0] as Extract<ToPage, { type: T }>;
      await new Promise<void>(done => { wake = done; });
    }
  }
  let id = 0;
  type Ask = Exclude<ToProcess, { type: "list" }>;
  const ask = async <T extends Reply["type"]>(message: Ask extends infer A ? A extends Ask ? Omit<A, "id"> : never : never, reply: T) => {
    write({ method: "panel.message", params: { streamId: "p", payload: { ...message, id: ++id } } });
    return next(reply);
  };
  const stop = async () => {
    const exited = new Promise(done => child.once("exit", done));
    child.stdin.end();
    await exited;
  };
  return { next, ask, stop };
}

test("面板：合并快照和用量记录里的会话，按时间列出，能看、能搜、能翻原始行", async () => {
  const record = (harness: string, nativeSessionId: string, childSessionId?: string) =>
    ({ sessionId: "s", childSessionId, runtimeId: `d:${harness}:default`, runId: "x", nativeSessionId, request: { at: 1, inputTokens: 1 } });
  const { next, ask, stop } = start({ request: ({ type, cursor }) => {
    // 长对话的快照会超过帧上限。
    if (type === "GetSnapshot") throw new Error("Snapshot exceeds 1 MiB");
    return cursor ? { type: "UsageRequestPage", requests: [record("codex", CODEX, "child")] }
      : { type: "UsageRequestPage", requests: [record("claude", CLAUDE), record("claude", CLAUDE), record("fake", "n")], nextCursor: "1" };
  } });
  const { rows, total, sources } = await next("list");
  assert.equal(total, 7);
  assert.deepEqual(sources.map(({ harness }) => harness), ["claude", "codex"]);
  assert.ok(rows.every((row, index) => !index || (rows[index - 1]!.at ?? 0) <= (row.at ?? 0)));
  assert.equal(rows.find(({ key }) => key === "1:resp1")!.subagent, true);

  const detail = await ask({ type: "detail", key: "0:r2" }, "detail");
  assert.deepEqual(detail.sections.map(({ name, total }) => [name, total]), [["params", 1], ["system", 1], ["tools", 1], ["history", 5], ["output", 1], ["raw", 2]]);
  assert.deepEqual(await ask({ type: "text", key: "0:r2", section: "history", index: 0, from: 3 }, "text"), { type: "text", id: 2, text: "README", total: 9 });
  // 兼容旧版只要回复和新增历史的入口。
  const brief = await ask({ type: "detail", key: "0:r2", brief: true }, "detail");
  assert.deepEqual(brief.added, detail.added);
  assert.deepEqual(brief.sections.map(({ name, from, total, items }) => [name, from, total, items.length]), [["history", 3, 5, 2], ["output", 0, 1, 1]]);
  // 第一次请求发出的都算新增。
  const first = await ask({ type: "detail", key: "0:r1", brief: true }, "detail");
  assert.equal(first.added.status, "first");
  assert.deepEqual([first.sections[0]!.from, first.sections[0]!.items.length], [0, first.sections[0]!.total]);
  assert.ok(first.sections[0]!.items.length);
  const { matches } = await ask({ type: "search", key: "0:r2", query: "示例" }, "found");
  assert.deepEqual(matches.map(({ section, index }) => [section, index]), [["history", 3], ["output", 0]]);
  const across = await ask({ type: "search", key: "0:r2", query: "pnpm test", all: true }, "found");
  assert.deepEqual(across.matches.map(m => [m.key, m.section]), [["1:resp1", "output"]]);
  assert.equal((await ask({ type: "reveal", key: "1:resp1" }, "located")).key, "1:resp1");
  assert.deepEqual((await ask({ type: "diff", key: "0:r2" }, "diff")).items, []);
  assert.equal((await ask({ type: "lines", source: 0, file: 0, from: 1 }, "lines")).items[0]!.name, "api-request-shape");
  assert.equal((await ask({ type: "detail", key: "0:none" }, "failed")).type, "failed");
  await stop();
});

test("面板：Agent 在另一台电脑上时只提示，不去找本机记录", async () => {
  const { next, stop } = start({ context: {}, request: () => assert.fail("不应查询") });
  await next("remote");
  await stop();
});
