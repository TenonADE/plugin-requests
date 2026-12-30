import { isDeepStrictEqual } from "node:util";
import type { Added, Change, Changes, Difference, Section } from "./messages.ts";
import type { Entry, Item, Part } from "./records/record.ts";
import { values } from "./source.ts";

function added(entry: Entry, history: Part, before?: Part): Added {
  if (entry.compacted) return { status: "compacted" };
  if (!before) return { status: "first" };
  // 解析器复用同一条历史的 Item，前缀不一致说明有改写、回退或缺失。
  if (history.notes.includes("range") || before.notes.includes("range") ||
      before.items.some((item, index) => history.items[index] !== item)) return { status: "mismatch" };
  // 上一次的回复也会带上，它已经在那一次里显示过。
  let from = before.items.length;
  while (["assistant", "thinking", "call"].includes(history.items[from]?.kind ?? "")) from++;
  return { status: "added", from };
}

async function comparable(items: Item[]) {
  const result: unknown[] = [];
  for await (const { index, value } of values(items)) {
    // Claude 的压缩请求把选取的消息范围和摘要也放在 sent 里。
    if (items[index]!.kind === "params" && value && typeof value === "object" && !Array.isArray(value)) {
      const { turns: _turns, from: _from, cutDigest: _cut, digest: _digest, ...params } = value;
      result[index] = params;
    } else result[index] = value;
  }
  return result;
}

async function change(current: Part, before?: Part): Promise<Change> {
  if (!before || before.notes.includes("absent") || current.notes.includes("absent")) return "unknown";
  const a = current.items, b = before.items;
  if (a.length !== b.length || a.some((item, i) => item.name !== b[i]!.name)) return "changed";
  if (a.every((item, i) => item === b[i])) return "unchanged";
  return isDeepStrictEqual(await comparable(a), await comparable(b)) ? "unchanged" : "changed";
}

export async function compare(entry: Entry, parts: Record<Section, Part>, previous?: Entry) {
  const before = previous?.parts();
  const changes: Changes = {
    system: await change(parts.system, before?.system),
    tools: await change(parts.tools, before?.tools),
    params: await change(parts.params, before?.params),
  };
  return { added: added(entry, parts.history, before?.history), changes };
}

/** 片段以两边首次不同的位置为中心，保留长定义末尾的改动。 */
function snippets(a: unknown, b: unknown) {
  const text = (v: unknown) => typeof v === "string" ? v || '""' : JSON.stringify(v);
  const left = text(a), right = text(b);
  let offset = 0;
  while (left && right && offset < Math.min(left.length, right.length) && left[offset] === right[offset]) offset++;
  const start = Math.max(0, offset - 80);
  const clip = (value?: string) => value === undefined ? undefined :
    (start ? "…" : "") + value.slice(start, start + 300) + (value.length > start + 300 ? "…" : "");
  return { before: clip(left), after: clip(right) };
}

const LIMIT = 100;

/** 仅桌面展开对比时读取完整定义。名称唯一的工具按名称对齐，避免新增一项使整份清单错位。 */
export async function differences(entry: Entry, previous?: Entry) {
  const items: Difference[] = [];
  if (!previous) return { items, more: false };
  const before = previous.parts(), after = entry.parts();
  for (const section of ["params", "system", "tools"] as const) {
    const a = before[section], b = after[section];
    if (a.notes.includes("absent") || b.notes.includes("absent")) continue;
    if (a.items.length === b.items.length && a.items.every((it, i) => it === b.items[i])) continue;
    const visit = (left: unknown, right: unknown, path: string) => {
      if (items.length > LIMIT || left === right) return;
      if (left && right && typeof left === "object" && typeof right === "object" && Array.isArray(left) === Array.isArray(right)) {
        const x = left as Record<string, unknown>, y = right as Record<string, unknown>;
        for (const name of new Set([...Object.keys(x), ...Object.keys(y)])) {
          if (items.length > LIMIT) break;
          const sub = Array.isArray(left) ? path + "[" + name + "]" : [path, name].filter(Boolean).join(".");
          visit(Object.hasOwn(x, name) ? x[name] : undefined, Object.hasOwn(y, name) ? y[name] : undefined, sub);
        }
        return;
      }
      items.push({ section, path: path.slice(0, 180), ...snippets(left, right) });
    };
    const [old, now] = await Promise.all([comparable(a.items), comparable(b.items)]);
    const named = (list: Item[]) => list.every(it => it.name) && new Set(list.map(it => it.name)).size === list.length;
    if (section === "tools" && named(a.items) && named(b.items)) {
      const names = (list: Item[]) => list.map(it => it.name!);
      const from = names(a.items), to = names(b.items);
      if (from.length === to.length && from.every(name => to.includes(name)) && !isDeepStrictEqual(from, to)) visit(from.join(", "), to.join(", "), "");
      visit(Object.fromEntries(from.map((name, i) => [name, old[i]])), Object.fromEntries(to.map((name, i) => [name, now[i]])), "");
    } else if (old.length === 1 && now.length === 1) visit(old[0], now[0], "");
    else visit(old, now, "");
    if (items.length > LIMIT) break;
  }
  return { items: items.slice(0, LIMIT), more: items.length > LIMIT };
}
