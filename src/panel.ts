// 一次打开的面板：找到当前任务用过的原生会话，回答网页的请求，记录有新内容时推送。
import type { ListUsageRequests, PluginContext, Run, UsageRequestPage } from "@tenonade/protocol";
import type { HostRequest } from "@tenonade/protocol/plugin-rpc";
import { SECTIONS, type Harness, type ItemRow, type Match, type RequestRow, type Section, type SectionPage, type ToPage, type ToProcess } from "./messages.ts";
import type { Entry, Item, Part } from "./records/record.ts";
import { contents, Source } from "./source.ts";

const POLL_MS = 3000;
/** 每隔几次轮询再问一次宿主，任务可能换了原生会话。 */
const RUNS_EVERY = 5;
const PAGE = 100;
/** 最坏情况下一个字符转义成 6 字节，仍不超过 1 MiB 的帧上限。 */
const TEXT = 150_000;
const LIST_LIMIT = 3000;
const MATCHES = 200;
const HARNESSES: readonly string[] = ["claude", "codex", "pi", "agy", "grok"];

export interface Host {
  request(command: HostRequest["params"]["command"]): Promise<unknown>;
  push(message: ToPage): Promise<unknown>;
  log(message: string): void;
}

interface Listed { row: RequestRow; entry: Entry }

const rowOf = ({ kind, name, preview, size }: Item): ItemRow => ({ kind, name, preview, size });

export class Panel {
  private readonly host: Host;
  private readonly sessionId: string;
  private readonly sources = new Map<string, Source & { child?: boolean }>();
  private listed: Listed[] = [];
  private limit = PAGE;
  private sent = "";
  private remoteRuns = 0;
  private timer?: NodeJS.Timeout;
  private closed = false;

  constructor(host: Host, context: PluginContext) {
    this.host = host;
    this.sessionId = context.sessionId!;
    // Agent 在别的电脑上运行的任务没有目录，记录也在那台电脑上。
    if (context.cwd) void this.poll(0);
    else void host.push({ type: "remote" }).catch(() => {});
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
  }

  private async poll(count: number) {
    try {
      if (count === 0) await this.host.push({ type: "reading" });
      if (count % RUNS_EVERY === 0) await this.find();
      let changed = count === 0;
      for (const source of this.sources.values()) changed = await source.refresh() || changed;
      if (changed) await this.list();
    } catch (error) {
      if (!this.closed) this.host.log((error as Error).message);
    }
    if (!this.closed) this.timer = setTimeout(() => void this.poll(count + 1), POLL_MS);
  }

  /** 任务可能换过 Agent 或更换过上下文，用过的原生会话都要列出。 */
  private async find() {
    const runs: { runtimeId: string; nativeSessionId?: string; child?: boolean }[] = [];
    // 对话很长时快照会超过帧上限，这时只靠用量记录里的原生会话 ID。
    const snapshot = await this.host.request({ type: "GetSnapshot", sessionId: this.sessionId }).catch(() => undefined) as
      { entities: { type: string }[] } | undefined;
    const own = (snapshot?.entities ?? []).filter((entity): entity is Run => entity.type === "Run");
    this.remoteRuns = own.filter(run => run.peerId).length;
    runs.push(...own.filter(run => !run.peerId));
    let cursor: string | undefined;
    do {
      const command: ListUsageRequests = { type: "ListUsageRequests", sessionId: this.sessionId, limit: 500, cursor };
      const page = await this.host.request(command) as UsageRequestPage;
      runs.push(...page.requests.map(({ runtimeId, nativeSessionId, childSessionId }) => ({ runtimeId, nativeSessionId, child: !!childSessionId })));
      cursor = page.nextCursor;
    } while (cursor);
    for (const { runtimeId, nativeSessionId, child } of runs) {
      // Runtime ID 由设备、Agent 和账号三段组成。
      const harness = decodeURIComponent(runtimeId.split(":")[1] ?? "");
      if (!nativeSessionId || !HARNESSES.includes(harness)) continue;
      const key = harness + ":" + nativeSessionId;
      if (!this.sources.has(key)) this.sources.set(key, Object.assign(new Source(harness as Harness, nativeSessionId), { child }));
    }
  }

  private async list() {
    const all: { at: number; listed: Listed }[] = [];
    [...this.sources.values()].forEach((source, index) => {
      // 没有时间的请求跟在前一条后面。
      let at = 0;
      for (const entry of source.entries) {
        at = entry.row.at ?? at;
        const row = { ...entry.row, key: index + ":" + entry.row.key, ...(source.child && { subagent: true as const }) };
        all.push({ at, listed: { row, entry } });
      }
    });
    this.listed = all.sort((a, b) => a.at - b.at).map(({ listed }) => listed);
    const message: ToPage = {
      type: "list", rows: this.listed.slice(-this.limit).map(({ row }) => row), total: this.listed.length,
      sources: [...this.sources.values()].map(source => source.row), remoteRuns: this.remoteRuns,
    };
    const content = JSON.stringify(message);
    if (content === this.sent) return;
    this.sent = content;
    await this.host.push(message);
  }

  async receive(message: ToProcess) {
    if (message.type === "list") {
      this.limit = Math.min(LIST_LIMIT, message.limit);
      return this.list();
    }
    try {
      await this.host.push(await this.answer(message));
    } catch (error) {
      if (this.closed) return;
      this.host.log((error as Error).message);
      await this.host.push({ type: "failed", id: message.id });
    }
  }

  private lookup(key: string) {
    const listed = this.listed.find(({ row }) => row.key === key);
    if (!listed) throw new Error("Unknown request");
    return listed;
  }

  private async answer(message: Exclude<ToProcess, { type: "list" }>): Promise<ToPage> {
    const { id } = message;
    switch (message.type) {
      case "detail": {
        const { row, entry } = this.lookup(message.key);
        const parts = entry.parts();
        // 历史从最近的看起，其他段从头看起。
        const sections = SECTIONS.map(name => page(name, parts[name], name === "history" ? parts[name].items.length - PAGE : 0));
        return { type: "detail", id, row, sections };
      }
      case "items": {
        const part = this.lookup(message.key).entry.parts()[message.section];
        return { type: "items", id, page: page(message.section, part, message.from) };
      }
      case "text": {
        const item = this.lookup(message.key).entry.parts()[message.section].items[message.index];
        if (!item) throw new Error("Unknown item");
        for await (const { text } of contents([item])) return slice(id, text, message.from);
        return slice(id, "", 0);
      }
      case "search": return this.search(id, this.lookup(message.key).entry, message.query.toLowerCase());
      case "lines": {
        const { items, total } = await this.source(message.source).lines(message.file, message.from, PAGE);
        return { type: "lines", id, items, from: message.from, total };
      }
      case "line": return slice(id, await this.source(message.source).raw(message.file, message.line), message.from);
    }
  }

  private source(index: number) {
    return [...this.sources.values()][index]!;
  }

  private async search(id: number, entry: Entry, query: string): Promise<ToPage> {
    const matches: Match[] = [];
    const parts = entry.parts();
    for (const section of SECTIONS) {
      // 原始行和前面几段是同样的内容。
      if (section === "raw") continue;
      const { items } = parts[section];
      const found: Match[] = [];
      for await (const { index, text } of contents(items)) {
        const at = text.toLowerCase().indexOf(query);
        const item = items[index]!;
        if (at < 0 && !item.name?.toLowerCase().includes(query)) continue;
        const start = Math.max(0, at - 40);
        const snippet = at < 0 ? item.preview : text.slice(start, at + query.length + 100).replace(/\s+/g, " ");
        found.push({ section, index, item: rowOf(item), snippet });
      }
      matches.push(...found.sort((a, b) => a.index - b.index));
    }
    return { type: "found", id, matches: matches.slice(0, MATCHES), more: matches.length > MATCHES };
  }
}

const slice = (id: number, text: string, from: number): ToPage => ({ type: "text", id, text: text.slice(from, from + TEXT), total: text.length });

function page(name: Section, { items, notes }: Part, start: number): SectionPage {
  const from = Math.max(0, start);
  return { name, notes, total: items.length, from, items: items.slice(from, from + PAGE).map(rowOf) };
}
