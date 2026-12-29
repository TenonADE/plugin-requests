// 一个原生会话的索引：第一次整份扫描，之后只读新增的行。
import { readFile, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { read, scan, type Span } from "./lines.ts";
import { locate } from "./locate.ts";
import type { Harness, ItemRow, SourceRow } from "./messages.ts";
import { AgyReader } from "./records/agy.ts";
import { ClaudeReader } from "./records/claude.ts";
import { CodexReader } from "./records/codex.ts";
import { GrokReader } from "./records/grok.ts";
import { PiReader } from "./records/pi.ts";
import { brief, object, string, textOf, type Entry, type Fields, type Item, type Json, type Path, type Reader } from "./records/record.ts";

interface RecordFile {
  path: string;
  reader: Reader;
  stamp?: string;
  size: number;
  offset: number;
  lines: Span[];
  bad: number;
}

function reader(harness: Harness, path: string): Reader {
  switch (harness) {
    case "claude": return new ClaudeReader(path.includes("/subagents/") && !path.includes("/subagents/model-calls/"));
    case "codex": return new CodexReader();
    case "pi": return new PiReader();
    case "agy": return new AgyReader();
    case "grok": return new GrokReader();
  }
}

/** 读一行交给解析器。格式不认识时只计数，用户仍可看原始行。 */
function feed(file: RecordFile, line: Buffer, span: Span, before?: (row: Fields) => boolean) {
  file.lines.push(span);
  try {
    const row = object(JSON.parse(line.toString()) as Json);
    if (before?.(row) === false) return;
    file.reader.line(row, (...path) => ({ file: file.path, ...span, path }));
  } catch {
    file.bad++;
  }
}

const create = (harness: Harness, path: string): RecordFile => ({ path, reader: reader(harness, path), size: 0, offset: 0, lines: [], bad: 0 });

export class Source {
  readonly harness: Harness;
  readonly id: string;
  files: RecordFile[] = [];

  constructor(harness: Harness, id: string) {
    this.harness = harness;
    this.id = id;
  }

  /** 读取新增内容，返回是否有变化。 */
  async refresh() {
    let changed = false;
    // Claude 的子 agent 随时会多出文件，其他的找到后不再变。
    if (!this.files.length || this.harness === "claude") {
      for (const path of await locate(this.harness, this.id)) {
        if (!this.files.some(file => file.path === path)) this.files.push(create(this.harness, path));
      }
    }
    for (let index = 0; index < this.files.length; index++) {
      let file = this.files[index]!;
      const info = await stat(file.path).catch(() => undefined);
      if (!info) {
        // 归档时文件会移走，下次重新找。
        this.files.splice(index--, 1);
        changed = true;
        continue;
      }
      const stamp = `${info.ino} ${info.size} ${info.mtimeMs}`;
      if (file.stamp === stamp) continue;
      // 只会追加的文件变小或换了，说明整个重写过。Grok 每次都可能重写。
      if (file.stamp && (this.harness === "grok" || info.size < file.size || !file.stamp.startsWith(info.ino + " "))) {
        file = this.files[index] = create(this.harness, file.path);
      }
      await this.load(file);
      file.stamp = stamp;
      file.size = info.size;
      changed = true;
    }
    return changed;
  }

  private async load(file: RecordFile) {
    const { reader } = file;
    if (reader instanceof GrokReader) return this.grok(file, reader);
    if (!(reader instanceof CodexReader)) {
      file.offset = await scan(file.path, file.offset, (line, span) => feed(file, line, span));
      return;
    }
    if (!file.offset) {
      // 先看第一行是不是分叉，是的话要接上原会话在分叉点之前的内容。
      const first = await firstLine(file.path);
      const probe = new CodexReader();
      if (first) probe.line(first, (...path) => ({ file: file.path, offset: 0, length: 0, path }));
      if (probe.base) await inherit(reader, probe.base.thread, probe.base.end, new Set([this.id]));
    }
    file.offset = await scan(file.path, file.offset, (line, span) => feed(file, line, span));
  }

  private async grok(file: RecordFile, reader: GrokReader) {
    const directory = dirname(file.path);
    const load = (name: string) => readFile(join(directory, name)).catch(() => undefined);
    const tools = await load("tool_definitions.json");
    if (tools) {
      reader.definitions(JSON.parse(tools.toString()) as Json, (...path) =>
        ({ file: join(directory, "tool_definitions.json"), offset: 0, length: tools.length, path }));
    }
    file.offset = await scan(file.path, 0, (line, span) => feed(file, line, span));
    await scan(join(directory, "events.jsonl"), 0, line => {
      // 事件只用来补时间，坏行不影响内容。
      if (line.includes('"loop_started"') || line.includes('"tool_started"') || line.includes('"turn_ended"')) {
        reader.event(object(JSON.parse(line.toString()) as Json));
      }
    }).catch(() => {});
    const usage = await load("usage.json");
    reader.finish(usage && JSON.parse(usage.toString()) as Json);
  }

  get entries(): Entry[] {
    return this.files.flatMap(({ reader }) => reader.entries);
  }

  get row(): SourceRow {
    return { harness: this.harness, files: this.files.map(({ path, size, lines, bad, reader: { entries } }) => ({
      name: basename(path), size, lines: lines.length, bad, from: entries[0]?.row.at, to: entries.at(-1)?.row.at,
      ...(entries[0]?.row.subagent && { subagent: true as const }),
    })) };
  }

  /** 原始行，不经过解析器。 */
  async lines(index: number, from: number, count: number): Promise<{ items: ItemRow[]; total: number }> {
    const file = this.files[index]!;
    const items: ItemRow[] = [];
    for await (const line of read(file.path, file.lines.slice(from, from + count))) {
      const text = line.toString();
      let name: string | undefined;
      try { name = string(object(JSON.parse(text) as Json).type); } catch { /* 不是 JSON，照样显示。 */ }
      items.push({ kind: "raw", name, preview: brief(text), size: text.length });
    }
    return { items, total: file.lines.length };
  }

  async raw(index: number, line: number) {
    const file = this.files[index]!;
    for await (const buffer of read(file.path, [file.lines[line]!])) return buffer.toString();
    return "";
  }
}

const DONE = Symbol();

async function firstLine(path: string): Promise<Fields | undefined> {
  let first: Fields | undefined;
  try {
    await scan(path, 0, line => {
      first = object(JSON.parse(line.toString()) as Json);
      throw DONE;
    });
  } catch (error) {
    if (error !== DONE && !(error instanceof SyntaxError)) throw error;
  }
  return first;
}

/** 原会话自己也可能是分叉出来的。 */
async function inherit(target: CodexReader, thread: string, end: number, seen: Set<string>) {
  if (seen.has(thread)) return;
  seen.add(thread);
  const [path] = await locate("codex", thread);
  if (!path) return;
  const source = create("codex", path);
  const reader = source.reader as CodexReader;
  const first = await firstLine(path);
  const base = object(object(first?.payload).history_base);
  if (string(base.thread_id)) await inherit(reader, string(base.thread_id)!, Number(base.end_ordinal_exclusive), seen);
  await scan(path, 0, (line, span) => feed(source, line, span, row => typeof row.ordinal !== "number" || row.ordinal < end));
  target.inherit(reader);
}

function at(value: Json, path: Path): Json | undefined {
  let current: Json | undefined = value;
  for (const key of path) current = Array.isArray(current) ? current[key as number] : object(current)[key];
  return current;
}

/** 逐个读出条目的正文。同一行里的几条只读一次。 */
export async function* values(items: Item[]) {
  const files = new Map<string, { index: number; item: Item }[]>();
  items.forEach((item, index) => {
    if (!item.ref) return;
    const list = files.get(item.ref.file) ?? [];
    files.set(item.ref.file, list);
    list.push({ index, item });
  });
  for (const [path, list] of files) {
    const spans = [...new Map(list.map(({ item }) => [item.ref!.offset, item.ref!])).values()].sort((a, b) => a.offset - b.offset);
    const groups = Map.groupBy(list, ({ item }) => item.ref!.offset);
    let next = 0;
    for await (const line of read(path, spans)) {
      const row = JSON.parse(line.toString()) as Json;
      for (const { index, item } of groups.get(spans[next]!.offset)!) yield { index, value: at(row, item.ref!.path) };
      next++;
    }
  }
}

export async function* contents(items: Item[]) {
  for await (const { index, value } of values(items)) yield { index, text: textOf(value) };
}
