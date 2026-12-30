// 一次打开的面板：找到当前任务用过的原生会话，回答网页的请求，记录有新内容时推送。
import type { ListUsageRequests, PluginContext, PluginRequestLink, Run, Snapshot, UsageRecord, UsageRequestPage } from "@tenonade/protocol";
import type { HostRequest } from "@tenonade/protocol/plugin-rpc";
import { addedFrom, SECTIONS, type Harness, type ItemRow, type Match, type RequestRow, type Section, type SectionPage, type ToPage, type ToProcess } from "./messages.ts";
import type { Item, Part } from "./records/record.ts";
import { BasicFeed } from "./basic.ts";
import { linkTurns, TurnIndex } from "./turns.ts";
import { compare, differences } from "./compare.ts";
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

  private searchId?: number;
  private index?: TurnIndex;
  private paged = false;
  private basic?: BasicFeed;

  constructor(host: Host, context: PluginContext, basic = false) {
    if (basic) this.basic = new BasicFeed();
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
    const refresh = count % RUNS_EVERY === 0;
    if (refresh) await this.find();
    let changed = await this.readUsage() || refresh;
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
    const source = this.sources.get(key)!;
    if (!child) source.child = false;
    return source;
  }

  private async find() {
    // 整份快照超过 1 MiB 时改取最近一页，旧轮次仍按原生记录和用量归属。
    const read = (limit?: number) => this.host.request({ type: "GetSnapshot", sessionId: this.sessionId, limit }) as Promise<Snapshot>;
    const snapshot = await (this.paged ? read(500) : read().catch(() => {
      this.paged = true;
      return read(500);
    })).catch(() => undefined);
    if (snapshot) this.index = new TurnIndex(snapshot);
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
    linkTurns(this.listed, this.index);
    await this.sendList();
  }

  private sendList() {
    // 跳转和轮询可能同时扩充列表，分帧不能交错。
    const send = this.sending.then(() => this.pushList());
    this.sending = send.catch(() => {});
    return send;
  }

  private async pushList() {
    if (this.basic) return this.basic.update(this.listed.map(r => r.row), message => this.host.push(message));
    const rows = this.listed.slice(-this.limit).map(({ row }) => row);
    // 并发子任务可能让多轮跨过同一个分页边界，按实际归属逐一标明。
    if (rows.length < this.listed.length) {
      const hidden = new Set(this.listed.slice(0, -this.limit).map(item => item.row.turn?.key));
      rows.forEach((row, i) => {
        if (row.turn && hidden.has(row.turn.key)) rows[i] = { ...row, partialTurn: true };
      });
    }
    const message: ToPage = {
      type: "list", rows, total: this.listed.length,
      sources: [...this.sources.values()].map(source => source.row), remoteRuns: this.remoteRuns,
    };
    const content = JSON.stringify(message);
    if (content === this.sent) return;
    // 新增轮次和摘要后，长列表可能超过 1 MiB 的单帧上限。
    let start = 0;
    const base = Buffer.byteLength(JSON.stringify({ ...message, rows: [] }));
    let bytes = base;
    for (const [i, row] of rows.entries()) {
      const size = Buffer.byteLength(JSON.stringify(row)) + 1;
      if (i > start && (i - start >= LIST_CHUNK || bytes + size > 950_000)) {
        await this.host.push({ ...message, rows: rows.slice(start, i), more: true });
        start = i;
        bytes = base;
      }
      bytes += size;
    }
    await this.host.push({ ...message, rows: rows.slice(start) });
    this.sent = content;
  }

  async receive(message: ToProcess) {
    if (this.basic) {
      if (message.type === "list") this.basic.limit = Math.max(this.basic.limit, Math.min(2000, message.limit));
      else if (message.type === "expand") {
        if (message.open) this.basic.open.add(message.key);
        else this.basic.open.delete(message.key);
      } else return;
      await this.updating;
      return this.sendList();
    }
    if (message.type === "expand") return;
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
    return this.reveal(item);
  }

  private async reveal(item: Listed) {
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

  private async answer(message: Exclude<ToProcess, { type: "list" | "expand" }>): Promise<ToPage> {
    const { id } = message;
    switch (message.type) {
      case "locate": return { type: "located", id, key: await this.locate(message.target) };
      case "reveal": return { type: "located", id, key: await this.reveal(this.lookup(message.key)) };
      case "diff": {
        const { entry, previous } = this.lookup(message.key);
        return { type: "diff", id, ...await differences(entry, previous) };
      }
      case "detail": {
        const { row, entry, previous } = this.lookup(message.key);
        const parts = entry.parts();
        const compared = await compare(entry, parts, previous);
        const { length } = parts.history.items;
        // 历史从最近的看起，其他段从头看起。
        const sections = message.brief
          ? [page("history", parts.history, addedFrom(compared.added) ?? length), page("output", parts.output, 0)]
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
      case "search": return this.search(id, message.all ? this.listed : [this.lookup(message.key)], message.query.toLowerCase(), message.all);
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

  private async search(id: number, entries: Listed[], query: string, all = false): Promise<ToPage> {
    this.searchId = id;
    const matches: Match[] = [];
    // 历史会反复带上前面的回复。同一个条目只读一次，搜索结果归首次出现的请求。
    const seen = new Set<Item>();
    const locations: { section: Section; index: number; row: RequestRow; number: number }[] = [];
    const items: Item[] = [];
    const scan = async () => {
      const found: { order: number; match: Match }[] = [];
      for await (const { index: order, text } of contents(items)) {
        if (this.closed || this.searchId !== id) break;
        const at = text.toLowerCase().indexOf(query);
        const item = items[order]!;
        if (at < 0 && !item.name?.toLowerCase().includes(query)) continue;
        const start = Math.max(0, at - 40);
        const snippet = at < 0 ? item.preview : text.slice(start, at + Math.min(200, query.length) + 100).replace(/\s+/g, " ");
        const { section, index, row, number } = locations[order]!;
        found.push({ order, match: { section, index, item: rowOf(item), snippet, ...(all && { key: row.key, at: row.at, number }) } });
      }
      matches.push(...found.sort((a, b) => a.order - b.order).map(result => result.match));
      items.length = locations.length = 0;
    };
    requests: for (const [number, { row, entry }] of entries.entries()) {
      if (this.closed || this.searchId !== id) break;
      const parts = entry.parts();
      for (const section of SECTIONS) {
        if (section === "raw") continue;
        for (const [index, item] of parts[section].items.entries()) {
          if (!item.ref || all && seen.has(item)) continue;
          seen.add(item);
          locations.push({ section, index, row, number: number + 1 });
          items.push(item);
          if (items.length === MATCHES) {
            await scan();
            if (matches.length > MATCHES || this.searchId !== id || this.closed) break requests;
          }
        }
      }
    }
    if (items.length && this.searchId === id && !this.closed) await scan();
    return { type: "found", id, matches: matches.slice(0, MATCHES), more: matches.length > MATCHES };
  }
}

const slice = (id: number, text: string, from: number): ToPage => ({ type: "text", id, text: text.slice(from, from + TEXT), total: text.length });

function page(name: Section, { items, notes }: Part, start: number): SectionPage {
  const from = Math.max(0, start);
  return { name, notes, total: items.length, from, items: items.slice(from, from + PAGE).map(rowOf) };
}
