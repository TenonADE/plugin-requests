// 一次打开的面板：找到当前任务用过的原生会话，回答网页的请求，记录有新内容时推送。
import type { ListUsageRequests, PluginContext, PluginRequestLink, Run, UsageRecord, UsageRequestPage } from "@tenonade/protocol";
import type { HostRequest } from "@tenonade/protocol/plugin-rpc";
import { SECTIONS, type Harness, type ItemRow, type Match, type Section, type SectionPage, type ToPage, type ToProcess } from "./messages.ts";
import type { Entry, Item, Part } from "./records/record.ts";
import { compare } from "./compare.ts";
import { rowsFor, type Listed } from "./rows.ts";
import { contents, Source } from "./source.ts";

const POLL_MS = 3000;
/** 每隔几次轮询再问一次宿主，任务可能换了原生会话。 */
const RUNS_EVERY = 5;
const PAGE = 100;
/** 最坏情况下一个字符转义成 6 字节，仍不超过 1 MiB 的帧上限。 */
const TEXT = 150_000;
const LIST_CHUNK = 500;
const MATCHES = 200;
const HARNESSES: readonly string[] = ["claude", "codex", "pi", "agy", "grok"];

export interface Host {
  request(command: HostRequest["params"]["command"]): Promise<unknown>;
  push(message: ToPage): Promise<unknown>;
  log(message: string): void;
}

const identity = ({ runId, request }: UsageRecord) => JSON.stringify([runId, request]);

const rowOf = ({ kind, name, label, preview, size }: Item): ItemRow => ({ kind, name, label, preview, size });

export class Panel {
  private readonly host: Host;
  private readonly sessionId: string;
  private readonly sources = new Map<string, Source & { child?: boolean; records: UsageRecord[] }>();
  private head?: string;
  private updating?: Promise<void>;
  private readonly local: boolean;
  private listed: Listed[] = [];
  private limit = PAGE;
  private sent = "";
  private sending = Promise.resolve();
  private remoteRuns = 0;
  private timer?: NodeJS.Timeout;
  private closed = false;

  constructor(host: Host, context: PluginContext) {
    this.host = host;
    this.sessionId = context.sessionId!;
    // Agent 在别的电脑上运行的任务没有目录，记录也在那台电脑上。
    this.local = !!context.cwd;
    if (this.local) void this.poll(0);
    else void host.push({ type: "remote" }).catch(() => {});
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
  }

  private async poll(count: number) {
    try {
      await this.update(count);
    } catch {
      if (!this.closed) this.host.log("Request refresh failed");
    }
    if (!this.closed) this.timer = setTimeout(() => void this.poll(count + 1), POLL_MS);
  }

  private update(count: number) {
    return this.updating ??= this.refresh(count).finally(() => { this.updating = undefined; });
  }

  private async refresh(count: number) {
    if (!count) await this.host.push({ type: "reading" });
    if (count % RUNS_EVERY === 0) await this.find();
    let changed = await this.readUsage() || count === 0;
    for (const source of this.sources.values()) changed = await source.refresh() || changed;
    if (changed) await this.list();
  }

  private register({ runtimeId, nativeSessionId }: Pick<UsageRecord, "runtimeId" | "nativeSessionId">, child = false) {
    const harness = decodeURIComponent(runtimeId.split(":")[1] ?? "");
    if (!nativeSessionId || !HARNESSES.includes(harness)) return;
    const key = harness + ":" + nativeSessionId;
    if (!this.sources.has(key)) {
      this.sources.set(key, Object.assign(new Source(harness as Harness, nativeSessionId), { child, records: [] as UsageRecord[] }));
    }
    return this.sources.get(key);
  }

  private async find() {
    // 对话很长时快照会超过帧上限，这时只靠用量记录里的原生会话 ID。
    const snapshot = await this.host.request({ type: "GetSnapshot", sessionId: this.sessionId }).catch(() => undefined) as
      { entities: { type: string }[] } | undefined;
    const own = (snapshot?.entities ?? []).filter((entity): entity is Run => entity.type === "Run");
    this.remoteRuns = own.filter(run => run.peerId).length;
    for (const run of own) if (!run.peerId) this.register(run);
  }

  private async readUsage() {
    // 宿主按入库顺序倒排。并发请求可能较晚上报更早的 at，按时间截断会漏掉它。
    const fresh: UsageRecord[] = [];
    let cursor: string | undefined;
    do {
      const limit = this.head && !cursor ? 32 : 500;
      const command: ListUsageRequests = { type: "ListUsageRequests", sessionId: this.sessionId, limit, cursor };
      const page = await this.host.request(command) as UsageRequestPage;
      const stop = this.head ? page.requests.findIndex(record => identity(record) === this.head) : -1;
      fresh.push(...page.requests.slice(0, stop < 0 ? undefined : stop));
      if (stop >= 0) break;
      cursor = page.nextCursor;
    } while (cursor);
    if (!fresh.length) return false;
    const sources = fresh.map(record => this.register(record, !!record.childSessionId));
    this.head = identity(fresh[0]!);
    for (let i = fresh.length - 1; i >= 0; i--) sources[i]?.records.push(fresh[i]!);
    return true;
  }

  private async list() {
    const all: { at: number; listed: Listed }[] = [];
    [...this.sources.values()].forEach((source, index) => {
      let at = 0;
      for (const listed of rowsFor(source, index, source.records, source.child)) {
        at = listed.row.at ?? at;
        all.push({ at, listed });
      }
    });
    if (this.listed.length) {
      // 新请求只扩展列表末尾，不能挤掉已经显示的最早一条。
      const hidden = Math.max(0, this.listed.length - this.limit);
      this.limit = Math.max(this.limit, all.length - hidden);
    }
    this.listed = all.sort((a, b) => a.at - b.at).map(({ listed }) => listed);
    await this.sendList();
  }

  private sendList() {
    // 跳转和轮询可能同时扩充列表，分帧不能交错。
    const send = this.sending.then(() => this.pushList());
    this.sending = send.catch(() => {});
    return send;
  }

  private async pushList() {
    const message: ToPage = {
      type: "list", rows: this.listed.slice(-this.limit).map(({ row }) => row), total: this.listed.length,
      sources: [...this.sources.values()].map(source => source.row), remoteRuns: this.remoteRuns,
    };
    const content = JSON.stringify(message);
    if (content === this.sent) return;
    // 新增轮次和摘要后，长列表可能超过 1 MiB 的单帧上限。
    let start = 0;
    while (message.rows.length - start > LIST_CHUNK) {
      await this.host.push({ ...message, rows: message.rows.slice(start, start + LIST_CHUNK), more: true });
      start += LIST_CHUNK;
    }
    await this.host.push({ ...message, rows: message.rows.slice(start) });
    this.sent = content;
  }

  async receive(message: ToProcess) {
    if (message.type === "list") {
      this.limit = Math.max(this.limit, message.limit);
      await this.updating;
      return this.sendList();
    }
    try {
      await this.host.push(await this.answer(message));
    } catch {
      if (this.closed) return;
      this.host.log("Request lookup failed");
      await this.host.push({ type: "failed", id: message.id });
    }
  }

  private target({ sessionId, runId, at }: PluginRequestLink) {
    const records = [...this.sources.values()].flatMap(source => source.records)
      .filter(record => record.sessionId === sessionId && record.runId === runId && record.request.at === at);
    if (records.length === 1) return this.listed.find(item => item.usage === records[0]);
  }

  private async locate(target: PluginRequestLink) {
    if (!this.local || target.sessionId !== this.sessionId) return null;
    if (this.updating) await this.updating;
    else if (!this.target(target)) await this.update(1);
    const item = this.target(target);
    if (!item) return null;
    const needed = this.listed.length - this.listed.indexOf(item);
    if (needed > this.limit) {
      this.limit = needed;
      await this.sendList();
    } else await this.sending;
    return item.row.key;
  }

  private lookup(key: string) {
    const listed = this.listed.find(({ row }) => row.key === key);
    if (!listed) throw new Error("Unknown request");
    return listed;
  }

  private async answer(message: Exclude<ToProcess, { type: "list" }>): Promise<ToPage> {
    const { id } = message;
    switch (message.type) {
      case "locate": return { type: "located", id, key: await this.locate(message.target) };
      case "detail": {
        const { row, entry, previous } = this.lookup(message.key);
        const parts = entry.parts();
        const compared = await compare(entry, parts, previous);
        const { length } = parts.history.items;
        // 历史从最近的看起，其他段从头看起。
        const sections = message.brief
          ? [page("history", parts.history, compared.added.status === "added" ? compared.added.from : length), page("output", parts.output, 0)]
          : SECTIONS.map(name => page(name, parts[name], name === "history" ? length - PAGE : 0));
        return { type: "detail", id, row, sections, ...compared };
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
